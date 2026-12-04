import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ALLOWED_REACTION_EMOJIS, BUILTIN_GIFS, store } from '../store.js';
import {
  createUploader,
  getUserAvatarUrl,
  removeUploadedFile,
  serializeMessageForViewer,
  storageUrl,
} from '../helpers.js';
import { createTranslator } from '../i18n.js';
import { realtime } from '../realtime.js';
import { checkRateLimit, isValidTmPhone, normalizePhone } from '../security.js';
import type { Conversation, Message, User } from '../types.js';

export const apiRouter = Router();

const apiAttachmentUpload = createUploader('attachments', 250);
const apiStoryUpload = createUploader('stories', 60, [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);
const apiVideoUpload = createUploader('videos', 250, ['video/mp4', 'video/webm', 'video/quicktime']);
const apiAvatarUpload = createUploader('avatars', 8, ['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

interface ApiRequest extends Request {
  apiUser?: User;
  apiToken?: string;
}

// Flutter Mobile CORS (Token-based, no cookies)
apiRouter.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

function requireApiAuth(req: ApiRequest, res: Response, next: NextFunction): void {
  const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }
  const user = store.getUserByApiToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired API token.' });
    return;
  }
  req.apiUser = user;
  req.apiToken = token;
  user.lastSeenAt = new Date();
  next();
}

function serializeUserPublic(viewerId: number, u: User) {
  const plan = store.getUserPlan(u.id);
  const priv = store.getPrivacy(u.id);
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    phone: viewerId === u.id || !priv.hidePhoneNumber ? u.phone : null,
    bio: u.bio || null,
    verified: Boolean(u.verified),
    avatar: getUserAvatarUrl(viewerId, u),
    role: u.role,
    plan: plan.slug,
    maxUploadMb: store.getEffectiveMaxFileMb(u.id),
    online: realtime.isOnline(u.id),
    lastSeenAt: priv.hideLastSeen && viewerId !== u.id ? null : u.lastSeenAt.toISOString(),
    profileMusic: priv.showProfileMusic && priv.profileMusicUrl
      ? {
          url: storageUrl(priv.profileMusicUrl),
          title: priv.profileMusicTitle || 'Profile Track',
          artist: priv.profileMusicArtist || u.name,
        }
      : null,
  };
}

// API index / discovery for Flutter clients
apiRouter.get('/', (_req, res) => {
  res.json({
    name: 'Family Messenger Flutter API',
    version: 'v1',
    wsUrl: '/ws?token=<bearer_token>',
    endpoints: [
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/register',
      'POST /api/v1/auth/logout',
      'GET  /api/v1/me',
      'PATCH /api/v1/me',
      'POST /api/v1/me/avatar',
      'GET  /api/v1/conversations',
      'POST /api/v1/conversations',
      'PATCH /api/v1/conversations/:id',
      'POST /api/v1/conversations/:id/fire',
      'GET  /api/v1/conversations/:id/messages',
      'POST /api/v1/conversations/:id/messages',
      'PATCH /api/v1/messages/:id',
      'DELETE /api/v1/messages/:id',
      'POST /api/v1/messages/:id/react',
      'GET  /api/v1/stories',
      'POST /api/v1/stories',
      'PATCH /api/v1/stories/:id',
      'POST /api/v1/stories/:id/like',
      'DELETE /api/v1/stories/:id',
      'GET  /api/v1/videos',
      'POST /api/v1/videos',
      'POST /api/v1/videos/:id/like',
      'POST /api/v1/videos/:id/comment',
      'GET  /api/v1/contacts',
      'POST /api/v1/contacts',
      'DELETE /api/v1/contacts/:id',
      'POST /api/v1/users/:id/block',
      'GET  /api/v1/notifications',
      'GET  /api/v1/plans',
      'GET  /api/v1/gifs',
    ],
  });
});

// Auth
apiRouter.post('/auth/login', (req, res) => {
  const ip = req.ip || '0.0.0.0';
  if (!checkRateLimit(`api_login:${ip}`, 20, 60_000)) {
    res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
    return;
  }
  const phone = normalizePhone(String(req.body?.phone || ''));
  const password = String(req.body?.password || '');
  const deviceName = String(req.body?.device_name || 'Flutter App');

  const user = store.getUserByPhone(phone);
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid phone number or password.' });
    return;
  }
  if (user.isBlocked) {
    res.status(403).json({ error: 'Account is blocked.' });
    return;
  }

  const token = store.createApiToken(user.id, deviceName);
  res.json({
    token,
    user: serializeUserPublic(user.id, user),
    stars: store.getStarBalance(user.id),
    plan: store.getUserPlan(user.id),
    privacy: store.getPrivacy(user.id),
  });
});

apiRouter.post('/auth/register', (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const phone = normalizePhone(String(req.body?.phone || ''));
  const password = String(req.body?.password || '');
  const deviceName = String(req.body?.device_name || 'Flutter App');

  if (!name || !isValidTmPhone(phone) || password.length < 6) {
    res.status(422).json({ error: 'Valid name, +993 phone number, and 6+ char password required.' });
    return;
  }
  if (store.getUserByPhone(phone)) {
    res.status(409).json({ error: 'Phone number already registered.' });
    return;
  }

  const now = new Date();
  const user: User = {
    id: store.nextId('users'),
    name,
    username: null,
    phone,
    email: null,
    bio: null,
    verified: false,
    customMaxFileMb: null,
    passwordHash: bcrypt.hashSync(password, 10),
    hasCustomPassword: true,
    avatar: null,
    role: 'user',
    plan: 'free',
    isBlocked: false,
    blockReason: null,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(user);
  store.getPrivacy(user.id);
  store.starBalances.set(user.id, 50);

  const token = store.createApiToken(user.id, deviceName);
  store.scheduleFlush();
  res.status(201).json({ token, user: serializeUserPublic(user.id, user) });
});

apiRouter.post('/auth/logout', requireApiAuth, (req: ApiRequest, res) => {
  if (req.apiToken) store.revokeApiToken(req.apiToken);
  res.json({ ok: true });
});

// Me
apiRouter.get('/me', requireApiAuth, (req: ApiRequest, res) => {
  const user = req.apiUser!;
  res.json({
    user: serializeUserPublic(user.id, user),
    stars: store.getStarBalance(user.id),
    plan: store.getUserPlan(user.id),
    privacy: store.getPrivacy(user.id),
    maxUploadMb: store.getEffectiveMaxFileMb(user.id),
  });
});

apiRouter.patch('/me', requireApiAuth, (req: ApiRequest, res) => {
  const user = req.apiUser!;
  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    user.name = req.body.name.trim().slice(0, 80);
  }
  if (typeof req.body?.bio === 'string') {
    user.bio = req.body.bio.trim().slice(0, 220) || null;
  }
  if (typeof req.body?.username === 'string') {
    const clean = req.body.username.replace(/^@+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
    if (clean && store.users.some((u) => u.id !== user.id && u.username === clean)) {
      res.status(409).json({ error: 'Username already taken.' });
      return;
    }
    user.username = clean || null;
  }
  user.updatedAt = new Date();
  store.scheduleFlush();
  res.json({ user: serializeUserPublic(user.id, user) });
});

apiRouter.post('/me/avatar', requireApiAuth, (req: ApiRequest, res) => {
  apiAvatarUpload.single('avatar')(req, res, (err: unknown) => {
    if (err || !req.file) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Avatar upload failed.' });
      return;
    }
    const user = req.apiUser!;
    if (user.avatar) removeUploadedFile(user.avatar);
    user.avatar = `avatars/${req.file.filename}`;
    user.updatedAt = new Date();
    store.scheduleFlush();
    res.json({ avatar: getUserAvatarUrl(user.id, user) });
  });
});

// Conversations & Fire Streaks
apiRouter.get('/conversations', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const __ = createTranslator('en');
  const myConvIds = store.participants.filter((p) => p.userId === me.id).map((p) => p.conversationId);
  const items = myConvIds
    .map((id) => store.conversations.find((c) => c.id === id))
    .filter((c): c is Conversation => Boolean(c))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    .map((c) => {
      const isGroup = c.type !== 'private';
      const participants = store.getConversationParticipants(c.id);
      const other = !isGroup ? participants.find((u) => u.id !== me.id) ?? null : null;
      const msgs = store.messages.filter((m) => m.conversationId === c.id).sort((a, b) => b.id - a.id);
      const last = msgs[0] ? serializeMessageForViewer(msgs[0], me.id, __) : null;
      const myPart = store.participants.find((p) => p.conversationId === c.id && p.userId === me.id);
      const unreadCount = msgs.filter((m) => m.id > (myPart?.lastReadMessageId ?? 0) && m.userId !== me.id && !m.isDeleted).length;
      return {
        id: c.id,
        type: c.type,
        title: isGroup ? (c.title || 'Group Chat') : (other?.name || 'Unknown User'),
        description: c.description || null,
        avatar: isGroup ? (c.avatar ? storageUrl(c.avatar) : `/avatar/${c.id + 100}`) : getUserAvatarUrl(me.id, other),
        otherUser: other ? serializeUserPublic(me.id, other) : null,
        streakCount: c.streakCount || 0,
        streakBest: c.streakBest || 0,
        unreadCount,
        lastMessage: last,
        updatedAt: c.updatedAt.toISOString(),
      };
    });
  res.json({ conversations: items });
});

apiRouter.post('/conversations', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const type = req.body?.type === 'group' ? 'group' : 'private';
  const now = new Date();

  if (type === 'group') {
    const title = String(req.body?.title || '').trim().slice(0, 80);
    const rawIds = Array.isArray(req.body?.member_ids) ? req.body.member_ids : [];
    const memberIds = Array.from(new Set(rawIds.map(Number).filter((id: number) => id > 0 && id !== me.id && store.getUserById(id)))) as number[];
    if (!title || memberIds.length === 0) {
      res.status(422).json({ error: 'Group title and member_ids required.' });
      return;
    }
    const conv: Conversation = {
      id: store.nextId('conversations'),
      type: 'group',
      title,
      description: String(req.body?.description || '').trim().slice(0, 200) || null,
      avatar: null,
      ownerId: me.id,
      streakCount: 1,
      streakBest: 1,
      streakLastDate: now.toISOString().slice(0, 10),
      streakOpenedBy: [me.id],
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.push(conv);
    store.participants.push({ conversationId: conv.id, userId: me.id, role: 'owner', joinedAt: now, lastReadMessageId: 0 });
    for (const uid of memberIds) {
      store.participants.push({ conversationId: conv.id, userId: uid, role: 'member', joinedAt: now, lastReadMessageId: 0 });
    }
    store.scheduleFlush();
    res.status(201).json({ conversation: conv });
    return;
  }

  const otherId = Number(req.body?.user_id);
  const other = store.getUserById(otherId);
  if (!other || otherId === me.id || store.isBlockedBetween(me.id, otherId)) {
    res.status(422).json({ error: 'Invalid or blocked user.' });
    return;
  }
  const existing = store.conversations.find((c) => c.type === 'private' && store.isParticipant(c.id, me.id) && store.isParticipant(c.id, otherId));
  if (existing) {
    res.json({ conversation: existing });
    return;
  }
  const conv: Conversation = {
    id: store.nextId('conversations'),
    type: 'private',
    title: null,
    description: null,
    avatar: null,
    ownerId: me.id,
    streakCount: 1,
    streakBest: 1,
    streakLastDate: now.toISOString().slice(0, 10),
    streakOpenedBy: [me.id],
    createdAt: now,
    updatedAt: now,
  };
  store.conversations.push(conv);
  store.participants.push(
    { conversationId: conv.id, userId: me.id, role: 'owner', joinedAt: now, lastReadMessageId: 0 },
    { conversationId: conv.id, userId: otherId, role: 'member', joinedAt: now, lastReadMessageId: 0 }
  );
  store.scheduleFlush();
  res.status(201).json({ conversation: conv });
});

apiRouter.patch('/conversations/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const convId = Number(req.params.id);
  const conv = store.conversations.find((c) => c.id === convId);
  if (!conv || !store.isParticipant(convId, me.id) || conv.type === 'private') {
    res.status(403).json({ error: 'Cannot edit this conversation.' });
    return;
  }
  const myPart = store.participants.find((p) => p.conversationId === convId && p.userId === me.id);
  if (!myPart || (myPart.role !== 'owner' && myPart.role !== 'admin')) {
    res.status(403).json({ error: 'Group admin rights required.' });
    return;
  }
  if (typeof req.body?.title === 'string' && req.body.title.trim()) {
    conv.title = req.body.title.trim().slice(0, 80);
  }
  if (typeof req.body?.description === 'string') {
    conv.description = req.body.description.trim().slice(0, 200) || null;
  }
  conv.updatedAt = new Date();
  realtime.broadcastToConversation(convId, 'conversation:updated', () => ({
    conversationId: convId,
    title: conv.title,
    description: conv.description,
  }));
  store.scheduleFlush();
  res.json({ conversation: conv });
});

apiRouter.post('/conversations/:id/fire', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const __ = createTranslator('en');
  const convId = Number(req.params.id);
  const conv = store.conversations.find((c) => c.id === convId);
  if (!conv || !store.isParticipant(convId, me.id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const streak = store.touchConversationStreak(convId, me.id);
  const now = new Date();
  const msg: Message = {
    id: store.nextId('messages'),
    conversationId: convId,
    userId: me.id,
    body: `🔥 ${me.name} lit the Fire Streak! (${streak.streakCount}d)`,
    type: 'text',
    replyToId: null,
    isDeleted: false,
    createdAt: now,
    updatedAt: now,
  };
  store.messages.push(msg);
  conv.updatedAt = now;
  realtime.broadcastToConversation(convId, 'conversation:fire', () => ({
    conversationId: convId,
    streakCount: streak.streakCount,
    streakBest: streak.streakBest,
    byName: me.name,
  }));
  realtime.broadcastToConversation(convId, 'message:new', (rid) => ({
    message: serializeMessageForViewer(msg, rid, __),
    preview: msg.body,
  }));
  store.scheduleFlush();
  res.json({ ok: true, streakCount: streak.streakCount, streakBest: streak.streakBest, message: serializeMessageForViewer(msg, me.id, __) });
});

// Messages
apiRouter.get('/conversations/:id/messages', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const __ = createTranslator('en');
  const convId = Number(req.params.id);
  if (!store.isParticipant(convId, me.id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const messages = store.messages
    .filter((m) => m.conversationId === convId)
    .sort((a, b) => a.id - b.id)
    .map((m) => serializeMessageForViewer(m, me.id, __));
  res.json({ messages });
});

apiRouter.post('/conversations/:id/messages', requireApiAuth, (req: ApiRequest, res) => {
  apiAttachmentUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload error' });
      return;
    }
    const me = req.apiUser!;
    const __ = createTranslator('en');
    const convId = Number(req.params.id);
    const conv = store.conversations.find((c) => c.id === convId);
    if (!conv || !store.isParticipant(convId, me.id)) {
      if (req.file) removeUploadedFile(req.file.path);
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const maxMb = store.getEffectiveMaxFileMb(me.id);
    if (req.file && req.file.size > maxMb * 1024 * 1024) {
      removeUploadedFile(req.file.path);
      res.status(413).json({ error: `File exceeds your limit (${maxMb} MB).` });
      return;
    }

    const body = String(req.body?.body || '').trim().slice(0, 5000);
    const gifUrl = typeof req.body?.gif_url === 'string' ? req.body.gif_url.trim() : '';
    const validGif = BUILTIN_GIFS.find((g) => g.url === gifUrl);
    if (!body && !req.file && !validGif) {
      res.status(422).json({ error: 'Message body, gif_url, or file is required.' });
      return;
    }

    let type: Message['type'] = validGif ? 'gif' : 'text';
    if (req.file) {
      const mime = (req.file.mimetype || '').toLowerCase();
      if (mime === 'image/gif') type = 'gif';
      else if (mime.startsWith('image/')) type = 'photo';
      else if (mime.startsWith('video/')) type = 'video';
      else if (mime.startsWith('audio/')) type = 'audio';
      else type = 'file';
    }

    const now = new Date();
    const message: Message = {
      id: store.nextId('messages'),
      conversationId: convId,
      userId: me.id,
      body: body || (validGif ? validGif.label : null),
      type,
      replyToId: Number(req.body?.reply_to_id) || null,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    };
    store.messages.push(message);

    if (req.file) {
      store.attachments.push({
        id: store.nextId('attachments'),
        messageId: message.id,
        filePath: `attachments/${req.file.filename}`,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
      });
    } else if (validGif) {
      store.attachments.push({
        id: store.nextId('attachments'),
        messageId: message.id,
        filePath: validGif.url.replace(/^\//, ''),
        fileName: `${validGif.id}.svg`,
        mimeType: 'image/svg+xml',
        fileSize: 2048,
      });
    }

    conv.updatedAt = now;
    store.touchConversationStreak(convId, me.id);
    realtime.broadcastToConversation(convId, 'message:new', (rid) => ({
      message: serializeMessageForViewer(message, rid, __),
      preview: message.body ? message.body.slice(0, 40) : 'Attachment',
    }));
    store.scheduleFlush();
    res.status(201).json({ message: serializeMessageForViewer(message, me.id, __) });
  });
});

apiRouter.patch('/messages/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const __ = createTranslator('en');
  const msg = store.messages.find((m) => m.id === Number(req.params.id));
  if (!msg || msg.userId !== me.id || msg.isDeleted) {
    res.status(403).json({ error: 'Cannot edit message.' });
    return;
  }
  const newBody = String(req.body?.body || '').trim().slice(0, 5000);
  if (!newBody) {
    res.status(422).json({ error: 'Message text cannot be empty.' });
    return;
  }
  msg.body = newBody;
  msg.editedAt = new Date();
  msg.updatedAt = new Date();
  realtime.broadcastToConversation(msg.conversationId, 'message:edited', (rid) => ({
    message: serializeMessageForViewer(msg, rid, __),
  }));
  store.scheduleFlush();
  res.json({ message: serializeMessageForViewer(msg, me.id, __) });
});

apiRouter.delete('/messages/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const msg = store.messages.find((m) => m.id === Number(req.params.id));
  if (!msg || msg.userId !== me.id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  for (const a of store.attachments.filter((x) => x.messageId === msg.id)) {
    if (a.filePath.startsWith('attachments/')) removeUploadedFile(a.filePath);
  }
  store.attachments = store.attachments.filter((a) => a.messageId !== msg.id);
  store.reactions = store.reactions.filter((r) => r.messageId !== msg.id);
  msg.isDeleted = true;
  msg.body = null;
  msg.updatedAt = new Date();
  realtime.broadcastToConversation(msg.conversationId, 'message:deleted', () => ({
    messageId: msg.id,
    conversationId: msg.conversationId,
  }));
  store.scheduleFlush();
  res.json({ ok: true });
});

apiRouter.post('/messages/:id/react', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const msg = store.messages.find((m) => m.id === Number(req.params.id));
  if (!msg || !store.isParticipant(msg.conversationId, me.id) || msg.isDeleted) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const emoji = String(req.body?.emoji || '');
  if (!ALLOWED_REACTION_EMOJIS.includes(emoji)) {
    res.status(422).json({ error: 'Unsupported emoji.' });
    return;
  }
  const idx = store.reactions.findIndex((r) => r.messageId === msg.id && r.userId === me.id && r.emoji === emoji);
  if (idx >= 0) store.reactions.splice(idx, 1);
  else store.reactions.push({ id: store.nextId('reactions'), messageId: msg.id, userId: me.id, emoji, createdAt: new Date() });

  store.scheduleFlush();
  res.json({ ok: true });
});

// Stories (Active + Archive + Edit + Like)
apiRouter.get('/stories', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const now = Date.now();
  const active = store.stories
    .filter((s) => !s.isArchived && s.expiresAt.getTime() > now)
    .map((s) => ({
      ...s,
      src: storageUrl(s.mediaPath),
      likeCount: (s.likesUserIds || []).length,
      likedByMe: (s.likesUserIds || []).includes(me.id),
      viewCount: store.storyViews.filter((v) => v.storyId === s.id).length,
    }));
  const archived = store.stories
    .filter((s) => s.userId === me.id && (s.isArchived || s.expiresAt.getTime() <= now))
    .map((s) => ({ ...s, src: storageUrl(s.mediaPath) }));
  res.json({ active, archived });
});

apiRouter.post('/stories', requireApiAuth, (req: ApiRequest, res) => {
  apiStoryUpload.single('media')(req, res, (err: unknown) => {
    if (err || !req.file) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Story media required.' });
      return;
    }
    const me = req.apiUser!;
    const maxMb = store.getEffectiveMaxFileMb(me.id);
    if (req.file.size > maxMb * 1024 * 1024) {
      removeUploadedFile(req.file.path);
      res.status(413).json({ error: `Exceeds limit (${maxMb} MB).` });
      return;
    }
    const mime = (req.file.mimetype || '').toLowerCase();
    const type: 'image' | 'video' | 'gif' = mime === 'image/gif' ? 'gif' : mime.startsWith('video/') ? 'video' : 'image';
    const now = new Date();
    const story = {
      id: store.nextId('stories'),
      userId: me.id,
      mediaPath: `stories/${req.file.filename}`,
      type,
      caption: String(req.body?.caption || '').trim().slice(0, 220) || null,
      isArchived: false,
      likesUserIds: [],
      expiresAt: new Date(now.getTime() + 24 * 3600_000),
      createdAt: now,
    };
    store.stories.push(story);
    store.scheduleFlush();
    res.status(201).json({ story: { ...story, src: storageUrl(story.mediaPath) } });
  });
});

apiRouter.patch('/stories/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const story = store.stories.find((s) => s.id === Number(req.params.id));
  if (!story || story.userId !== me.id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (typeof req.body?.caption === 'string') {
    story.caption = req.body.caption.trim().slice(0, 220) || null;
  }
  if (typeof req.body?.is_archived === 'boolean') {
    story.isArchived = req.body.is_archived;
  }
  if (req.body?.restore === true) {
    story.isArchived = false;
    story.expiresAt = new Date(Date.now() + 24 * 3600_000);
  }
  store.scheduleFlush();
  res.json({ story });
});

apiRouter.post('/stories/:id/like', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const story = store.stories.find((s) => s.id === Number(req.params.id));
  if (!story) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (!story.likesUserIds) story.likesUserIds = [];
  const idx = story.likesUserIds.indexOf(me.id);
  if (idx >= 0) story.likesUserIds.splice(idx, 1);
  else story.likesUserIds.push(me.id);
  store.scheduleFlush();
  res.json({ liked: idx < 0, likeCount: story.likesUserIds.length });
});

apiRouter.delete('/stories/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const idx = store.stories.findIndex((s) => s.id === Number(req.params.id) && s.userId === me.id);
  if (idx === -1) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  removeUploadedFile(store.stories[idx].mediaPath);
  store.stories.splice(idx, 1);
  store.scheduleFlush();
  res.json({ ok: true });
});

// Watch Cinema / Films
apiRouter.get('/videos', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const videos = [...store.videos]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((v) => {
      const author = store.getUserById(v.userId);
      return {
        ...v,
        mediaUrl: v.mediaPath ? storageUrl(v.mediaPath) : null,
        author: author ? serializeUserPublic(me.id, author) : null,
        likeCount: v.likesUserIds.length,
        likedByMe: v.likesUserIds.includes(me.id),
        comments: store.videoComments.filter((c) => c.videoId === v.id).map((c) => ({
          id: c.id,
          body: c.body,
          authorName: store.getUserById(c.userId)?.name || 'User',
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  res.json({ videos });
});

apiRouter.post('/videos', requireApiAuth, (req: ApiRequest, res) => {
  apiVideoUpload.single('video')(req, res, (err: unknown) => {
    if (err || !req.file) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MP4/WebM file required.' });
      return;
    }
    const me = req.apiUser!;
    const maxMb = store.getEffectiveMaxFileMb(me.id);
    if (req.file.size > maxMb * 1024 * 1024) {
      removeUploadedFile(req.file.path);
      res.status(413).json({ error: `Video exceeds your limit (${maxMb} MB).` });
      return;
    }
    const title = String(req.body?.title || 'Untitled Video').trim().slice(0, 120);
    const allowedCats = ['Film', 'Reels', 'Family', 'Music', 'Travel'] as const;
    const catRaw = String(req.body?.category || 'Reels');
    const category = (allowedCats as readonly string[]).includes(catRaw) ? (catRaw as typeof allowedCats[number]) : 'Reels';
    const post = {
      id: store.nextId('videos'),
      userId: me.id,
      title,
      description: String(req.body?.description || '').trim().slice(0, 400) || null,
      category,
      mediaPath: `videos/${req.file.filename}`,
      mimeType: req.file.mimetype,
      durationSec: 60,
      viewsCount: 0,
      likesUserIds: [],
      createdAt: new Date(),
    };
    store.videos.push(post);
    store.scheduleFlush();
    res.status(201).json({ video: { ...post, mediaUrl: storageUrl(post.mediaPath) } });
  });
});

apiRouter.post('/videos/:id/like', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const v = store.videos.find((x) => x.id === Number(req.params.id));
  if (!v) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const idx = v.likesUserIds.indexOf(me.id);
  if (idx >= 0) v.likesUserIds.splice(idx, 1);
  else v.likesUserIds.push(me.id);
  store.scheduleFlush();
  res.json({ liked: idx < 0, likeCount: v.likesUserIds.length });
});

apiRouter.post('/videos/:id/comment', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const v = store.videos.find((x) => x.id === Number(req.params.id));
  const body = String(req.body?.body || '').trim().slice(0, 500);
  if (!v || !body) {
    res.status(422).json({ error: 'Comment text required.' });
    return;
  }
  const comment = {
    id: store.nextId('videoComments'),
    videoId: v.id,
    userId: me.id,
    body,
    createdAt: new Date(),
  };
  store.videoComments.push(comment);
  store.scheduleFlush();
  res.status(201).json({ comment: { ...comment, authorName: me.name } });
});

// Contacts, Blocks, Notifications, Plans, GIFs
apiRouter.get('/contacts', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const list = store.contacts
    .filter((c) => c.userId === me.id)
    .map((c) => {
      const u = store.getUserById(c.contactUserId);
      return u ? { id: c.id, nickname: c.nickname, user: serializeUserPublic(me.id, u) } : null;
    })
    .filter(Boolean);
  res.json({ contacts: list });
});

apiRouter.post('/contacts', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const phone = normalizePhone(String(req.body?.phone || ''));
  const target = store.getUserByPhone(phone);
  if (!target || target.id === me.id) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (store.contacts.some((c) => c.userId === me.id && c.contactUserId === target.id)) {
    res.status(409).json({ error: 'Already in contacts.' });
    return;
  }
  const item = {
    id: store.nextId('contacts'),
    userId: me.id,
    contactUserId: target.id,
    nickname: String(req.body?.nickname || '').trim().slice(0, 50) || null,
    createdAt: new Date(),
  };
  store.contacts.push(item);
  store.scheduleFlush();
  res.status(201).json({ contact: item });
});

apiRouter.delete('/contacts/:id', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const idx = store.contacts.findIndex((c) => c.id === Number(req.params.id) && c.userId === me.id);
  if (idx === -1) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  store.contacts.splice(idx, 1);
  store.scheduleFlush();
  res.json({ ok: true });
});

apiRouter.post('/users/:id/block', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  const targetId = Number(req.params.id);
  if (targetId === me.id || !store.getUserById(targetId)) {
    res.status(400).json({ error: 'Invalid user.' });
    return;
  }
  const idx = store.blockedUsers.findIndex((b) => b.blockerId === me.id && b.blockedId === targetId);
  if (idx >= 0) store.blockedUsers.splice(idx, 1);
  else store.blockedUsers.push({ id: store.nextId('blockedUsers'), blockerId: me.id, blockedId: targetId, createdAt: new Date() });
  store.scheduleFlush();
  res.json({ blocked: idx < 0 });
});

apiRouter.get('/notifications', requireApiAuth, (req: ApiRequest, res) => {
  const me = req.apiUser!;
  res.json({
    notifications: store.notifications.filter((n) => n.userId === me.id).sort((a, b) => b.id - a.id),
  });
});

apiRouter.get('/plans', (_req, res) => {
  res.json({ plans: store.plans });
});

apiRouter.get('/gifs', (_req, res) => {
  res.json({ gifs: BUILTIN_GIFS, reactions: ALLOWED_REACTION_EMOJIS });
});
