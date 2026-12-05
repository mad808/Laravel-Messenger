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
import { apiRouter } from './routes/api.js';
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
  app.use(express.urlencoded({ extended: true, limit: '4mb' }));
  app.use(express.json({ limit: '4mb' }));

  // Adjust session cookie flags dynamically: works in HTTPS third-party iframes (SameSite=None; Secure; Partitioned)
  // AND over plain HTTP on localhost / Ubuntu IP reverse proxy (SameSite=Lax).
  app.use((req, res, next) => {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (isHttps) {
      const origSetHeader = res.setHeader.bind(res);
      res.setHeader = ((name: string, value: number | string | readonly string[]) => {
        if (name.toLowerCase() === 'set-cookie') {
          const patch = (c: string) => {
            if (!c.startsWith('fm_sid=')) return c;
            let out = c.replace(/;\s*SameSite=Lax/gi, '; SameSite=None');
            if (!/;\s*Secure/i.test(out)) out += '; Secure';
            if (!/;\s*Partitioned/i.test(out)) out += '; Partitioned';
            return out;
          };
          const patched = Array.isArray(value) ? value.map(patch) : patch(String(value));
          return origSetHeader(name, patched);
        }
        return origSetHeader(name, value);
      }) as typeof res.setHeader;
    }
    next();
  });

  // Safe static serving for user uploads: passive media renders inline, while HTML/SVG/XML/JS/DOCX/XLSX/PDF/etc.
  // are forced to download as attachments inside a sandboxed CSP to prevent inline script execution.
  const INLINE_SAFE_EXTS = new Set([
    '.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico', '.avif',
    '.mp4', '.webm', '.mov', '.m4v',
    '.mp3', '.wav', '.ogg', '.m4a', '.aac',
  ]);
  const BUILTIN_SAFE_SVG_RE = /^\/(?:gifs\/[a-z0-9_-]+\.svg|stories\/(?:winter-family-story|welcome-gift-story)\.svg)$/i;

  const uploadSafetyMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const reqPath = (req.path || '').split('?')[0];
    const ext = path.extname(reqPath).toLowerCase();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Download-Options', 'noopen');
    if (INLINE_SAFE_EXTS.has(ext) || BUILTIN_SAFE_SVG_RE.test(reqPath)) {
      if (ext === '.svg') {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
      return next();
    }
    const baseName = path.basename(reqPath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'download';
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    next();
  };

  app.use('/uploads', uploadSafetyMiddleware);
  app.use('/storage', uploadSafetyMiddleware);

  // Static assets from frontend/public/
  app.use(express.static(path.join(process.cwd(), 'frontend', 'public')));
  app.use('/storage', express.static(path.join(process.cwd(), 'frontend', 'public', 'uploads')));

  // Flutter / Mobile REST API v1 (Bearer token authenticated)
  app.use('/api/v1', apiRouter);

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
      description: 'Private real-time family messenger with stories, video calls, cinema, and group chats.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      orientation: 'portrait-primary',
      theme_color: '#0d6efd',
      background_color: '#ffffff',
      categories: ['social', 'communication'],
      icons: [
        { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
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
    const rawUrl = req.url || '';
    const [urlPath, queryStr] = rawUrl.split('?');
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }

    // Support Bearer token in query or Authorization header for Flutter mobile clients
    const params = new URLSearchParams(queryStr || '');
    const queryToken = params.get('token');
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const apiToken = queryToken || bearerToken;

    if (apiToken) {
      const tokenUser = store.getUserByApiToken(apiToken);
      if (tokenUser && !tokenUser.isBlocked) {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req as Request, tokenUser.id);
        });
        return;
      }
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    // Fallback to Express session cookie authentication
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
        const me = store.getUserById(userId);

        if (payload.event === 'typing') {
          const convId = Number(data.conversationId);
          const isTyping = Boolean(data.isTyping);
          if (!store.isParticipant(convId, userId)) return;
          const priv = store.getPrivacy(userId);
          const plan = store.getUserPlan(userId);
          const anon = priv.anonymousMode && plan.hasAnonymousMode;

          realtime.broadcastToConversation(
            convId,
            'typing',
            () => ({
              conversationId: convId,
              userId,
              userName: anon ? 'Anonymous' : (me?.name || 'User'),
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
        } else if (payload.event === 'call:offer') {
          const convId = Number(data.conversationId);
          if (!store.isParticipant(convId, userId)) return;
          const callType = data.callType === 'video' ? 'video' : 'audio';
          const targetUserId = Number(data.targetUserId) || 0;
          const out = {
            conversationId: convId,
            fromUserId: userId,
            fromName: me?.name || 'User',
            fromAvatar: me?.avatar ? '/uploads/' + me.avatar : `/avatar/${userId}`,
            callType,
            sdp: data.sdp,
          };
          if (targetUserId > 0 && store.isParticipant(convId, targetUserId)) {
            if (!store.isBlockedBetween(userId, targetUserId)) {
              realtime.sendToUser(targetUserId, 'call:offer', out);
            }
          } else {
            realtime.broadcastToConversation(convId, 'call:offer', () => out, userId);
          }
        } else if (payload.event === 'call:answer') {
          const convId = Number(data.conversationId);
          const targetUserId = Number(data.targetUserId);
          if (!store.isParticipant(convId, userId) || !targetUserId) return;
          realtime.sendToUser(targetUserId, 'call:answer', {
            conversationId: convId,
            fromUserId: userId,
            sdp: data.sdp,
          });
        } else if (payload.event === 'call:ice') {
          const convId = Number(data.conversationId);
          const targetUserId = Number(data.targetUserId);
          if (!store.isParticipant(convId, userId)) return;
          const out = { conversationId: convId, fromUserId: userId, candidate: data.candidate };
          if (targetUserId > 0) {
            realtime.sendToUser(targetUserId, 'call:ice', out);
          } else {
            realtime.broadcastToConversation(convId, 'call:ice', () => out, userId);
          }
        } else if (payload.event === 'call:reject' || payload.event === 'call:hangup') {
          const convId = Number(data.conversationId);
          const targetUserId = Number(data.targetUserId);
          if (!store.isParticipant(convId, userId)) return;
          const out = {
            conversationId: convId,
            fromUserId: userId,
            reason: typeof data.reason === 'string' ? data.reason : 'ended',
          };
          if (targetUserId > 0) {
            realtime.sendToUser(targetUserId, payload.event, out);
          } else {
            realtime.broadcastToConversation(convId, payload.event, () => out, userId);
          }
        } else if (payload.event === 'watch:sync') {
          const convId = Number(data.conversationId);
          const videoId = Number(data.videoId);
          if (!convId || !store.isParticipant(convId, userId)) return;
          const timeVal = Number(data.time ?? data.currentTime ?? 0);
          const isPaused = typeof data.paused === 'boolean' ? data.paused : data.action === 'pause';
          realtime.broadcastToConversation(
            convId,
            'watch:sync',
            () => ({
              conversationId: convId,
              videoId,
              userId,
              userName: me?.name || 'User',
              byName: me?.name || 'User',
              paused: isPaused,
              action: isPaused ? 'pause' : 'play',
              time: timeVal,
              currentTime: timeVal,
            }),
            userId
          );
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
