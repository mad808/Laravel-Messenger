import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { closeDatabase, isDbEnabled, PgSessionStore } from './db.js';
import { attachLocals } from './middleware.js';
import { realtime } from './realtime.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { frontRouter } from './routes/front.js';
import { isAppDevMode, securityHeaders } from './security.js';
import { store } from './store.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const SESSION_SECRET =
  process.env.SESSION_SECRET || process.env.APP_KEY || crypto.randomBytes(32).toString('hex');

async function startServer(): Promise<void> {
  await store.init();

  const app = express();
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(process.cwd(), 'frontend', 'views'));

  const sessionMiddleware = session({
    name: 'fm_sid',
    secret: SESSION_SECRET,
    store: isDbEnabled() ? new PgSessionStore() : undefined,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: false, // iFrame / Nginx HTTP reverse proxy safe
      maxAge: 7 * 24 * 3600_000,
    },
  });

  app.use(securityHeaders);
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(express.json({ limit: '2mb' }));

  // Static assets from frontend/public/
  app.use(express.static(path.join(process.cwd(), 'frontend', 'public')));
  app.use('/storage', express.static(path.join(process.cwd(), 'frontend', 'public', 'uploads')));

  app.use(sessionMiddleware);
  app.use(attachLocals);

  // Persist store state to PostgreSQL after any mutating request
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      res.on('finish', () => {
        store.scheduleFlush();
      });
    }
    next();
  });

  // Dynamic PWA Web App Manifest & Service Worker headers
  app.get('/manifest.webmanifest', (req, res) => {
    const locale = (req.session?.locale || req.cookies?.locale || 'en') as 'en' | 'ru' | 'tk';
    const fullName = store.getSiteName(locale) || 'Family Messenger';
    const shortName = fullName.length <= 12 ? fullName : fullName.slice(0, 12).trim();

    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      id: '/',
      name: fullName,
      short_name: shortName || 'Messenger',
      description: 'Private real-time family messenger with stories, encrypted OTP login, and group chats.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      orientation: 'portrait-primary',
      theme_color: '#0d6efd',
      background_color: '#ffffff',
      categories: ['social', 'communication'],
      icons: [
        {
          src: '/pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-maskable-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
        {
          src: '/icon.svg',
          sizes: 'any',
          type: 'image/svg+xml',
          purpose: 'any',
        },
      ],
    });
  });

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(path.join(process.cwd(), 'frontend', 'public', 'sw.js'));
  });

  app.use(authRouter);
  app.use(frontRouter);
  app.use('/admin', adminRouter);

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: isAppDevMode() ? 'development' : 'production',
      db: isDbEnabled() ? 'pgsql' : 'memory',
    });
  });

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).render('errors/404', { title: '404 Not Found' });
  });

  // Global error handler
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    console.error('[Server Error]', err);
    if (req.headers.accept?.includes('application/json') || req.xhr) {
      res.status(500).json({ error: 'Internal server error' });
      return;
    }
    res.status(500).render('errors/500', { title: 'Server Error' });
  });

  const server = http.createServer(app);

  // Real-time WebSocket Server multiplexed on port 3000 (/ws)
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }

    // Authenticate upgrade request using the Express session cookie
    const fakeRes = {
      getHeader: () => undefined,
      setHeader: () => undefined,
    } as unknown as Response;

    sessionMiddleware(req as Request, fakeRes, () => {
      const expressReq = req as Request;
      const userId = expressReq.session?.userId;
      const user = userId ? store.getUserById(userId) : undefined;
      if (!user || user.isBlocked) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, expressReq, user.id);
      });
    });
  });

  wss.on('connection', (ws: WebSocket, _req: Request, userId: number) => {
    realtime.register(userId, ws);

    ws.on('message', (raw: RawData) => {
      try {
        const payload = JSON.parse(String(raw)) as { event?: string; data?: Record<string, unknown> };
        if (!payload || typeof payload.event !== 'string') return;
        const data = payload.data || {};

        if (payload.event === 'typing') {
          const convId = Number(data.conversationId);
          const isTyping = Boolean(data.isTyping);
          if (!store.isParticipant(convId, userId)) return;
          const sender = store.getUserById(userId);
          const priv = store.getPrivacy(userId);
          const plan = store.getUserPlan(userId);
          const anon = priv.anonymousMode && plan.hasAnonymousMode;

          realtime.broadcastToConversation(
            convId,
            'typing',
            () => ({
              conversationId: convId,
              userId,
              userName: anon ? 'Anonymous' : (sender?.name || 'User'),
              isTyping,
            }),
            userId
          );
        } else if (payload.event === 'read') {
          const convId = Number(data.conversationId);
          const msgId = Number(data.messageId);
          if (!store.isParticipant(convId, userId)) return;
          const part = store.participants.find((p) => p.conversationId === convId && p.userId === userId);
          if (part && msgId > part.lastReadMessageId) {
            part.lastReadMessageId = msgId;
            store.scheduleFlush();
            const priv = store.getPrivacy(userId);
            if (!priv.hideReadReceipts) {
              realtime.broadcastToConversation(
                convId,
                'read',
                () => ({ conversationId: convId, userId, lastReadMessageId: msgId }),
                userId
              );
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      realtime.unregister(userId, ws);
    });
  });

  const shutdown = async () => {
    await store.flush();
    await closeDatabase();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  server.listen(PORT, HOST, () => {
    console.log(
      `Family Messenger listening on http://${HOST}:${PORT} (db: ${isDbEnabled() ? 'pgsql' : 'memory'})`
    );
  });
}

void startServer();
