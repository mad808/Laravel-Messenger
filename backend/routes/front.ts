import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ALLOWED_REACTION_EMOJIS, store } from '../store.js';
import {
  createUploader,
  getUserAvatarUrl,
  isSafeRedirectTarget,
  isUserAnonymousInChat,
  removeUploadedFile,
  serializeMessageForViewer,
  setFlash,
  storageUrl,
} from '../helpers.js';
import {
  escapeHtml,
  isValidTmPhone,
  normalizePhone,
  verifyCsrfToken,
} from '../security.js';
import { normalizeLocale } from '../i18n.js';
import { realtime } from '../realtime.js';
import { requireAuth, requireCsrf } from '../middleware.js';
import type { Conversation, Message } from '../types.js';

export const frontRouter = Router();

const avatarUpload = createUploader('avatars', 5, ['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const storyUpload = createUploader('stories', 25, [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);
const attachmentUpload = createUploader('attachments', 100);

function handleUpload(mw: ReturnType<typeof avatarUpload.single>) {
  return (req: Request, res: Response, next: NextFunction) => {
    mw(req, res, (err: unknown) => {
      if (err) {
        const msg = err instanceof Error ? err.message : 'File upload failed.';
        if (req.headers.accept?.includes('application/json') || req.xhr) {
          res.status(400).json({ error: msg });
          return;
        }
        setFlash(req, 'error', msg);
        res.redirect(req.get('referer') || '/');
        return;
      }
      if (!verifyCsrfToken(req)) {
        if (req.file) removeUploadedFile(req.file.path);
        if (req.headers.accept?.includes('application/json') || req.xhr) {
          res.status(419).json({ error: 'Invalid CSRF token.' });
          return;
        }
        setFlash(req, 'error', 'Security token expired. Please try again.');
        res.redirect(req.get('referer') || '/');
        return;
      }
      next();
    });
  };
}

// Language switcher
frontRouter.get('/language/:locale', (req, res) => {
  const loc = normalizeLocale(req.params.locale);
  req.session.locale = loc;
  res.cookie('locale', loc, { maxAge: 365 * 24 * 3600_000, httpOnly: true, sameSite: 'lax' });
  const ref = req.get('referer');
  if (ref) {
    try {
      const parsed = new URL(ref);
      const target = parsed.pathname + parsed.search;
      if (isSafeRedirectTarget(target)) {
        return res.redirect(target);
      }
    } catch {
      // ignore invalid referer
    }
  }
  res.redirect('/');
});

// Local SVG initials avatar generator (no external CDN dependency)
frontRouter.get('/avatar/:id', (req, res) => {
  const id = Number(req.params.id) || 0;
  const target = id > 0 ? store.getUserById(id) : undefined;
  const label = target?.name || 'M';
  const initial = escapeHtml(label.trim().slice(0, 1).toUpperCase() || '?');
  const palettes = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#dc2626', '#db2777'];
  const bg = palettes[Math.abs(id) % palettes.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="64" fill="${bg}"/>
  <text x="64" y="68" dominant-baseline="central" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="54" font-weight="700">${initial}</text>
</svg>`;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(svg);
});

function buildConversationSummaries(meId: number, __: (k: string) => string) {
  const myConvIds = store.participants
    .filter((p) => p.userId === meId)
    .map((p) => p.conversationId);

  return myConvIds
    .map((convId) => store.conversations.find((c) => c.id === convId))
    .filter((c): c is Conversation => Boolean(c))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    .map((c) => {
      const isGroup = c.type !== 'private';
      const participants = store.getConversationParticipants(c.id);
      const otherUser = !isGroup ? participants.find((u) => u.id !== meId) ?? null : null;
      const title = isGroup ? (c.title || __('Group Chat')) : (otherUser?.name || __('Unknown User'));
      const avatarUrl = isGroup
        ? (c.avatar ? storageUrl(c.avatar) : `/avatar/${c.id + 100}`)
        : getUserAvatarUrl(meId, otherUser);
      const messages = store.messages
        .filter((m) => m.conversationId === c.id)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
      const lastMessage = messages[0] || null;
      const myPart = store.participants.find((p) => p.conversationId === c.id && p.userId === meId);
      const lastReadId = myPart?.lastReadMessageId ?? 0;
      const unreadCount = messages.filter((m) => m.id > lastReadId && m.userId !== meId && !m.isDeleted).length;

      return {
        id: c.id,
        type: c.type,
        isGroup,
        title,
        avatarUrl,
        otherUser,
        otherOnline: otherUser ? realtime.isOnline(otherUser.id) : false,
        lastMessage,
        unreadCount,
        updatedAt: c.updatedAt,
      };
    });
}

// Home / Chats
frontRouter.get('/', (req, res) => {
  if (!req.session?.userId || !store.getUserById(req.session.userId)) {
    return res.redirect('/login');
  }
  const meId = req.session.userId;
  const __ = res.locals.__;
  const conversations = buildConversationSummaries(meId, __);
  const contactUsers = store.contacts
    .filter((c) => c.userId === meId)
    .map((c) => store.getUserById(c.contactUserId))
    .filter((u): u is NonNullable<typeof u> => Boolean(u && !u.isBlocked));

  const existingPrivate: Record<number, string> = {};
  for (const c of conversations) {
    if (!c.isGroup && c.otherUser) {
      existingPrivate[c.otherUser.id] = `/conversations/${c.id}`;
    }
  }

  res.render('front/home/index', {
    title: __('Chats'),
    conversations,
    contactUsers,
    existingPrivate,
  });
});

frontRouter.get('/conversations', requireAuth, (req, res) => {
  res.redirect('/');
});

// Create private or group conversation
frontRouter.post('/conversations/create', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const chatType = req.body?.type === 'group' ? 'group' : 'private';

  if (chatType === 'group') {
    const title = String(req.body?.title || '').trim().slice(0, 80);
    const rawMembers = Array.isArray(req.body?.member_ids)
      ? req.body.member_ids
      : req.body?.member_ids
        ? [req.body.member_ids]
        : [];
    const memberIds = Array.from(
      new Set(
        rawMembers
          .map((x: unknown) => Number(x))
          .filter((id: number) => Number.isInteger(id) && id > 0 && id !== meId && Boolean(store.getUserById(id)))
      )
    ) as number[];

    if (!title || memberIds.length === 0) {
      setFlash(req, 'error', __('Please enter a group name and select at least one member.'));
      return res.redirect('/');
    }

    const now = new Date();
    const conv: Conversation = {
      id: store.nextId('conversations'),
      type: 'group',
      title,
      avatar: null,
      ownerId: meId,
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.push(conv);
    store.participants.push({ conversationId: conv.id, userId: meId, role: 'owner', joinedAt: now, lastReadMessageId: 0 });
    for (const uid of memberIds) {
      if (!store.isBlockedBetween(meId, uid)) {
        store.participants.push({ conversationId: conv.id, userId: uid, role: 'member', joinedAt: now, lastReadMessageId: 0 });
      }
    }
    return res.redirect(`/conversations/${conv.id}`);
  }

  const otherId = Number(req.body?.user_id);
  const otherUser = store.getUserById(otherId);
  if (!otherUser || otherId === meId) {
    setFlash(req, 'error', __('Invalid user selected.'));
    return res.redirect('/');
  }

  if (store.isBlockedBetween(meId, otherId)) {
    setFlash(req, 'error', __('You cannot start a chat with this user.'));
    return res.redirect('/');
  }

  const existing = store.conversations.find((c) => {
    if (c.type !== 'private') return false;
    return store.isParticipant(c.id, meId) && store.isParticipant(c.id, otherId);
  });

  if (existing) {
    return res.redirect(`/conversations/${existing.id}`);
  }

  const now = new Date();
  const conv: Conversation = {
    id: store.nextId('conversations'),
    type: 'private',
    title: null,
    avatar: null,
    ownerId: meId,
    createdAt: now,
    updatedAt: now,
  };
  store.conversations.push(conv);
  store.participants.push(
    { conversationId: conv.id, userId: meId, role: 'owner', joinedAt: now, lastReadMessageId: 0 },
    { conversationId: conv.id, userId: otherId, role: 'member', joinedAt: now, lastReadMessageId: 0 }
  );
  res.redirect(`/conversations/${conv.id}`);
});

// Show single conversation
frontRouter.get('/conversations/:id', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const convId = Number(req.params.id);
  const conversation = store.conversations.find((c) => c.id === convId);

  if (!conversation || !store.isParticipant(convId, meId)) {
    return res.status(403).render('errors/403', { title: '403 Forbidden' });
  }

  const participants = store.getConversationParticipants(convId);
  const isGroup = conversation.type !== 'private';
  const otherUser = !isGroup ? participants.find((u) => u.id !== meId) ?? null : null;

  const rawMessages = store.messages
    .filter((m) => m.conversationId === convId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);

  // Mark messages read unless user hides read receipts
  const myPrivacy = store.getPrivacy(meId);
  const latestMsg = rawMessages[rawMessages.length - 1];
  if (latestMsg) {
    const myPart = store.participants.find((p) => p.conversationId === convId && p.userId === meId);
    if (myPart && latestMsg.id > myPart.lastReadMessageId) {
      myPart.lastReadMessageId = latestMsg.id;
      if (!myPrivacy.hideReadReceipts) {
        realtime.broadcastToConversation(convId, 'read', () => ({
          conversationId: convId,
          userId: meId,
          lastReadMessageId: latestMsg.id,
        }), meId);
      }
    }
  }

  const messages = rawMessages.map((m) => serializeMessageForViewer(m, meId, __));
  const otherPart = otherUser
    ? store.participants.find((p) => p.conversationId === convId && p.userId === otherUser.id)
    : null;
  const otherReadUpTo = otherPart?.lastReadMessageId ?? 0;

  // Screenshot protection if any participant with Pro has blockScreenshots enabled
  const blockScreenshots = participants.some((u) => {
    const priv = store.getPrivacy(u.id);
    const plan = store.getUserPlan(u.id);
    return priv.blockScreenshots && plan.canBlockScreenshots;
  });

  let subtitle = '';
  let otherOnline = false;
  if (isGroup) {
    subtitle = `${participants.length} ${__('members')}`;
  } else if (otherUser) {
    const otherPrivacy = store.getPrivacy(otherUser.id);
    otherOnline = realtime.isOnline(otherUser.id);
    if (otherOnline) {
      subtitle = __('Online');
    } else if (!otherPrivacy.hideLastSeen) {
      subtitle = `${__('Last seen')} ${res.locals.helpers.diffForHumans(otherUser.lastSeenAt)}`;
    }
  }

  const myPlan = store.getUserPlan(meId);
  const gifts = store.gifts.filter((g) => g.isActive).sort((a, b) => a.starCost - b.starCost || a.id - b.id);
  const conversations = buildConversationSummaries(meId, __);
  const isBlockedByMe = otherUser ? store.isBlockedBy(meId, otherUser.id) : false;
  const isBlockedBetween = otherUser ? store.isBlockedBetween(meId, otherUser.id) : false;

  res.render('front/conversations/show', {
    title: isGroup ? (conversation.title || __('Group Chat')) : (otherUser?.name || __('Unknown User')),
    conversation,
    conversations,
    participants,
    isGroup,
    otherUser,
    otherOnline,
    subtitle,
    messages,
    otherReadUpTo,
    gifts,
    allowedEmojis: ALLOWED_REACTION_EMOJIS,
    maxUploadMb: myPlan.maxFileSizeMb,
    blockScreenshots,
    isBlockedByMe,
    isBlockedBetween,
    myStars: store.getStarBalance(meId),
  });
});

// Send message (supports instant JSON AJAX + standard POST)
frontRouter.post(
  '/conversations/:id/messages',
  requireAuth,
  handleUpload(attachmentUpload.single('file')),
  (req, res) => {
    const meId = req.session.userId!;
    const __ = res.locals.__;
    const convId = Number(req.params.id);
    const wantsJson = Boolean(req.headers.accept?.includes('application/json') || req.xhr);

    const conversation = store.conversations.find((c) => c.id === convId);
    if (!conversation || !store.isParticipant(convId, meId)) {
      if (req.file) removeUploadedFile(req.file.path);
      return wantsJson ? res.status(403).json({ error: 'Forbidden' }) : res.status(403).render('errors/403', { title: '403' });
    }

    if (conversation.type === 'private') {
      const other = store.getConversationParticipants(convId).find((u) => u.id !== meId);
      if (other && store.isBlockedBetween(meId, other.id)) {
        if (req.file) removeUploadedFile(req.file.path);
        if (wantsJson) return res.status(403).json({ error: __('You cannot send messages to this user.') });
        setFlash(req, 'error', __('You cannot send messages to this user.'));
        return res.redirect(`/conversations/${convId}`);
      }
    }

    const myPlan = store.getUserPlan(meId);
    if (req.file && req.file.size > myPlan.maxFileSizeMb * 1024 * 1024) {
      removeUploadedFile(req.file.path);
      const errMsg = `File exceeds your plan limit (${myPlan.maxFileSizeMb} MB).`;
      if (wantsJson) return res.status(413).json({ error: errMsg });
      setFlash(req, 'error', errMsg);
      return res.redirect(`/conversations/${convId}`);
    }

    const body = String(req.body?.body || '').trim().slice(0, 5000);
    if (!body && !req.file) {
      if (wantsJson) return res.status(422).json({ error: __('Please write a message or attach a file.') });
      setFlash(req, 'error', __('Please write a message or attach a file.'));
      return res.redirect(`/conversations/${convId}`);
    }

    const replyToRaw = Number(req.body?.reply_to_id);
    const replyToId =
      Number.isInteger(replyToRaw) &&
      store.messages.some((m) => m.id === replyToRaw && m.conversationId === convId)
        ? replyToRaw
        : null;

    let type: Message['type'] = 'text';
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
      userId: meId,
      body: body || null,
      type,
      replyToId,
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
    }

    conversation.updatedAt = now;
    const myPart = store.participants.find((p) => p.conversationId === convId && p.userId === meId);
    if (myPart) myPart.lastReadMessageId = message.id;

    // Broadcast real-time message to every participant
    realtime.broadcastToConversation(convId, 'message:new', (recipientId) => ({
      message: serializeMessageForViewer(message, recipientId, __),
      preview: body ? body.slice(0, 40) : __('Attachment'),
    }));

    if (wantsJson) {
      return res.json({ message: serializeMessageForViewer(message, meId, __) });
    }
    res.redirect(`/conversations/${convId}`);
  }
);

// React to a message
frontRouter.post('/messages/:id/react', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const msgId = Number(req.params.id);
  const message = store.messages.find((m) => m.id === msgId);

  if (!message || !store.isParticipant(message.conversationId, meId)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (message.isDeleted) {
    return res.status(422).json({ error: 'Cannot react to deleted message.' });
  }

  const emoji = String(req.body?.emoji || '');
  if (!ALLOWED_REACTION_EMOJIS.includes(emoji)) {
    return res.status(422).json({ error: 'Unsupported emoji.' });
  }

  const existingIdx = store.reactions.findIndex(
    (r) => r.messageId === msgId && r.userId === meId && r.emoji === emoji
  );
  if (existingIdx >= 0) {
    store.reactions.splice(existingIdx, 1);
  } else {
    store.reactions.push({
      id: store.nextId('reactions'),
      messageId: msgId,
      userId: meId,
      emoji,
      createdAt: new Date(),
    });
  }

  const buildReactionsFor = (viewerId: number) => {
    const map = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const r of store.reactions.filter((x) => x.messageId === msgId)) {
      const cur = map.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
      cur.count++;
      if (r.userId === viewerId) cur.mine = true;
      map.set(r.emoji, cur);
    }
    return Array.from(map.values());
  };

  realtime.broadcastToConversation(message.conversationId, 'message:reactions', (recipientId) => ({
    messageId: msgId,
    conversationId: message.conversationId,
    reactions: buildReactionsFor(recipientId),
  }));

  res.json({ reactions: buildReactionsFor(meId) });
});

// Send Gift
frontRouter.post('/conversations/:id/gift', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const convId = Number(req.params.id);
  const wantsJson = Boolean(req.headers.accept?.includes('application/json') || req.xhr);

  const conversation = store.conversations.find((c) => c.id === convId);
  if (!conversation || !store.isParticipant(convId, meId)) {
    return wantsJson ? res.status(403).json({ error: 'Forbidden' }) : res.status(403).render('errors/403', { title: '403' });
  }

  const giftId = Number(req.body?.gift_id);
  const gift = store.gifts.find((g) => g.id === giftId && g.isActive);
  if (!gift) {
    if (wantsJson) return res.status(404).json({ error: 'Gift not found.' });
    setFlash(req, 'error', 'Gift not found.');
    return res.redirect(`/conversations/${convId}`);
  }

  const receiver =
    conversation.type === 'private'
      ? store.getConversationParticipants(convId).find((u) => u.id !== meId) ?? null
      : null;

  if (receiver && store.isBlockedBetween(meId, receiver.id)) {
    if (wantsJson) return res.status(403).json({ error: __('You cannot send gifts to this user.') });
    setFlash(req, 'error', __('You cannot send gifts to this user.'));
    return res.redirect(`/conversations/${convId}`);
  }

  const balance = store.getStarBalance(meId);
  if (gift.starCost > 0 && balance < gift.starCost) {
    const err = __('Not enough stars.');
    if (wantsJson) return res.status(422).json({ error: err });
    setFlash(req, 'error', err);
    return res.redirect(`/conversations/${convId}`);
  }

  const now = new Date();
  if (gift.starCost > 0) {
    store.starBalances.set(meId, balance - gift.starCost);
    store.starTransactions.push({
      id: store.nextId('starTransactions'),
      userId: meId,
      amount: -gift.starCost,
      reason: `Gift: ${gift.name}`,
      createdAt: now,
    });
    if (receiver) {
      store.starBalances.set(receiver.id, store.getStarBalance(receiver.id) + gift.starCost);
      store.starTransactions.push({
        id: store.nextId('starTransactions'),
        userId: receiver.id,
        amount: gift.starCost,
        reason: `Received Gift: ${gift.name}`,
        createdAt: now,
      });
    }
  }

  const message: Message = {
    id: store.nextId('messages'),
    conversationId: convId,
    userId: meId,
    body: `${gift.emoji} ${gift.name}`,
    type: 'text',
    replyToId: null,
    isDeleted: false,
    createdAt: now,
    updatedAt: now,
  };
  store.messages.push(message);
  store.giftTransactions.push({
    id: store.nextId('giftTransactions'),
    senderId: meId,
    receiverId: receiver?.id ?? null,
    conversationId: convId,
    messageId: message.id,
    giftId: gift.id,
    starsSpent: gift.starCost,
    createdAt: now,
  });
  conversation.updatedAt = now;

  realtime.broadcastToConversation(convId, 'message:new', (recipientId) => ({
    message: serializeMessageForViewer(message, recipientId, __),
    preview: `${gift.emoji} ${gift.name}`,
  }));

  if (wantsJson) {
    return res.json({
      message: serializeMessageForViewer(message, meId, __),
      stars: store.getStarBalance(meId),
    });
  }
  res.redirect(`/conversations/${convId}`);
});

// Delete message (owner only)
frontRouter.post('/messages/:id/delete', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const msgId = Number(req.params.id);
  const message = store.messages.find((m) => m.id === msgId);
  const wantsJson = Boolean(req.headers.accept?.includes('application/json') || req.xhr);

  if (!message || message.userId !== meId) {
    return wantsJson ? res.status(403).json({ error: 'Forbidden' }) : res.status(403).render('errors/403', { title: '403' });
  }

  const atts = store.attachments.filter((a) => a.messageId === msgId);
  for (const a of atts) removeUploadedFile(a.filePath);
  store.attachments = store.attachments.filter((a) => a.messageId !== msgId);
  store.reactions = store.reactions.filter((r) => r.messageId !== msgId);
  message.isDeleted = true;
  message.body = null;
  message.updatedAt = new Date();

  realtime.broadcastToConversation(message.conversationId, 'message:deleted', () => ({
    messageId: msgId,
    conversationId: message.conversationId,
  }));

  if (wantsJson) return res.json({ ok: true });
  res.redirect(`/conversations/${message.conversationId}`);
});

// Toggle block user
frontRouter.post('/users/:id/block', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const targetId = Number(req.params.id);
  if (targetId === meId || !store.getUserById(targetId)) {
    setFlash(req, 'error', 'Invalid user.');
    return res.redirect(req.get('referer') || '/');
  }
  const idx = store.blockedUsers.findIndex((b) => b.blockerId === meId && b.blockedId === targetId);
  if (idx >= 0) {
    store.blockedUsers.splice(idx, 1);
    setFlash(req, 'success', res.locals.__('Unblock User'));
  } else {
    store.blockedUsers.push({ id: store.nextId('blockedUsers'), blockerId: meId, blockedId: targetId, createdAt: new Date() });
    setFlash(req, 'status', res.locals.__('Block User'));
  }
  res.redirect(req.get('referer') || '/');
});

// Stories
frontRouter.get('/stories', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const now = Date.now();

  const activeStories = store.stories
    .filter((s) => s.expiresAt.getTime() > now)
    .filter((s) => {
      if (s.userId === meId) return true;
      const ownerPrivacy = store.getPrivacy(s.userId);
      if (ownerPrivacy.hideStoriesFromNonContacts) {
        return store.areContacts(meId, s.userId);
      }
      return true;
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  // Group by user, my stories first, oldest -> newest inside group
  const groupedMap = new Map<number, typeof activeStories>();
  for (const s of activeStories) {
    const arr = groupedMap.get(s.userId) || [];
    arr.push(s);
    groupedMap.set(s.userId, arr);
  }

  const groups = Array.from(groupedMap.entries())
    .map(([uid, items]) => {
      const owner = store.getUserById(uid);
      const sortedItems = [...items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return {
        userId: uid,
        mine: uid === meId,
        name: uid === meId ? __('You') : (owner?.name || __('Unknown User')),
        avatar: getUserAvatarUrl(meId, owner),
        items: sortedItems.map((s) => {
          const views = store.storyViews.filter((v) => v.storyId === s.id);
          const viewers =
            uid === meId
              ? views.map((v) => {
                  const vu = store.getUserById(v.viewerId);
                  return {
                    name: vu?.name || __('Unknown User'),
                    avatar: getUserAvatarUrl(meId, vu),
                    time: res.locals.helpers.diffForHumans(v.viewedAt),
                  };
                })
              : [];
          return {
            id: s.id,
            type: s.type,
            src: storageUrl(s.mediaPath),
            caption: s.caption || '',
            time: res.locals.helpers.diffForHumans(s.createdAt),
            left: res.locals.helpers.timeRemaining(s.expiresAt),
            viewCount: views.length,
            viewedByMe: views.some((v) => v.viewerId === meId),
            viewers,
          };
        }),
      };
    })
    .sort((a, b) => (a.mine === b.mine ? 0 : a.mine ? -1 : 1));

  const myGroup = groups.find((g) => g.mine);
  const myStories = myGroup ? myGroup.items : [];
  const myGroupIndex = groups.findIndex((g) => g.mine);
  const myPlan = store.getUserPlan(meId);

  res.render('front/stories/index', {
    title: __('Stories'),
    groups,
    myStories,
    myGroupIndex,
    totalCount: activeStories.length,
    maxStorySec: myPlan.maxStoryDurationSec,
  });
});

frontRouter.post('/stories', requireAuth, handleUpload(storyUpload.single('media')), (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  if (!req.file) {
    setFlash(req, 'error', __('Please select an image, GIF, or video.'));
    return res.redirect('/stories');
  }

  const mime = (req.file.mimetype || '').toLowerCase();
  let type: 'image' | 'video' | 'gif' = 'image';
  if (mime === 'image/gif') type = 'gif';
  else if (mime.startsWith('video/')) type = 'video';

  const caption = String(req.body?.caption || '').trim().slice(0, 220) || null;
  const now = new Date();

  store.stories.push({
    id: store.nextId('stories'),
    userId: meId,
    mediaPath: `stories/${req.file.filename}`,
    type,
    caption,
    expiresAt: new Date(now.getTime() + 24 * 3600_000),
    createdAt: now,
  });

  setFlash(req, 'success', __('Story uploaded successfully.'));
  res.redirect('/stories');
});

frontRouter.post('/stories/:id/view', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const storyId = Number(req.params.id);
  const story = store.stories.find((s) => s.id === storyId);
  if (!story) return res.status(404).json({ error: 'Not found' });
  if (story.userId !== meId) {
    const already = store.storyViews.some((v) => v.storyId === storyId && v.viewerId === meId);
    if (!already) {
      store.storyViews.push({
        id: store.nextId('storyViews'),
        storyId,
        viewerId: meId,
        viewedAt: new Date(),
      });
    }
  }
  res.json({ ok: true });
});

frontRouter.post('/stories/:id/reply', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const storyId = Number(req.params.id);
  const story = store.stories.find((s) => s.id === storyId);
  const text = String(req.body?.body || '').trim().slice(0, 1000);
  if (!story || !text || story.userId === meId) {
    return res.status(400).json({ error: 'Invalid reply' });
  }
  if (store.isBlockedBetween(meId, story.userId)) {
    return res.status(403).json({ error: 'Blocked' });
  }

  let conv = store.conversations.find(
    (c) => c.type === 'private' && store.isParticipant(c.id, meId) && store.isParticipant(c.id, story.userId)
  );
  const now = new Date();
  if (!conv) {
    conv = {
      id: store.nextId('conversations'),
      type: 'private',
      title: null,
      avatar: null,
      ownerId: meId,
      createdAt: now,
      updatedAt: now,
    };
    store.conversations.push(conv);
    store.participants.push(
      { conversationId: conv.id, userId: meId, role: 'owner', joinedAt: now, lastReadMessageId: 0 },
      { conversationId: conv.id, userId: story.userId, role: 'member', joinedAt: now, lastReadMessageId: 0 }
    );
  }

  const msg: Message = {
    id: store.nextId('messages'),
    conversationId: conv.id,
    userId: meId,
    body: `📸 ${__('Stories')}: ${text}`,
    type: 'text',
    replyToId: null,
    isDeleted: false,
    createdAt: now,
    updatedAt: now,
  };
  store.messages.push(msg);
  conv.updatedAt = now;

  realtime.broadcastToConversation(conv.id, 'message:new', (recipientId) => ({
    message: serializeMessageForViewer(msg, recipientId, __),
    preview: msg.body,
  }));

  res.json({ ok: true, conversationId: conv.id });
});

frontRouter.post('/stories/:id/delete', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const storyId = Number(req.params.id);
  const idx = store.stories.findIndex((s) => s.id === storyId);
  if (idx === -1 || store.stories[idx].userId !== meId) {
    return res.status(403).render('errors/403', { title: '403' });
  }
  removeUploadedFile(store.stories[idx].mediaPath);
  store.stories.splice(idx, 1);
  store.storyViews = store.storyViews.filter((v) => v.storyId !== storyId);
  setFlash(req, 'success', 'Story deleted.');
  res.redirect('/stories');
});

// Contacts
frontRouter.get('/contacts', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const contacts = store.contacts
    .filter((c) => c.userId === meId)
    .map((c) => {
      const contactUser = store.getUserById(c.contactUserId);
      return contactUser ? { ...c, contactUser } : null;
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  res.render('front/contacts/index', {
    title: res.locals.__('Contacts'),
    contacts,
  });
});

frontRouter.post('/contacts', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const me = store.getUserById(meId)!;
  const phone = normalizePhone(String(req.body?.phone || ''));
  const nickname = String(req.body?.nickname || '').trim().slice(0, 50) || null;

  if (!isValidTmPhone(phone)) {
    setFlash(req, 'error', 'Invalid phone number format (+993 XX XXXXXX).');
    return res.redirect('/contacts');
  }
  if (phone === me.phone) {
    setFlash(req, 'error', 'You cannot add yourself to contacts.');
    return res.redirect('/contacts');
  }
  const target = store.getUserByPhone(phone);
  if (!target) {
    setFlash(req, 'error', 'No registered user found with this phone number.');
    return res.redirect('/contacts');
  }
  if (store.contacts.some((c) => c.userId === meId && c.contactUserId === target.id)) {
    setFlash(req, 'error', 'This user is already in your contacts.');
    return res.redirect('/contacts');
  }

  store.contacts.push({
    id: store.nextId('contacts'),
    userId: meId,
    contactUserId: target.id,
    nickname,
    createdAt: new Date(),
  });
  setFlash(req, 'success', 'Contact added successfully.');
  res.redirect('/contacts');
});

frontRouter.post('/contacts/:id/delete', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const id = Number(req.params.id);
  const idx = store.contacts.findIndex((c) => c.id === id);
  if (idx === -1 || store.contacts[idx].userId !== meId) {
    return res.status(403).render('errors/403', { title: '403' });
  }
  store.contacts.splice(idx, 1);
  setFlash(req, 'success', 'Contact removed.');
  res.redirect('/contacts');
});

// Profile
frontRouter.get('/profile', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const privacy = store.getPrivacy(meId);
  const plan = store.getUserPlan(meId);
  const sub = store.getActiveSubscription(meId);
  const starHistory = store.starTransactions
    .filter((t) => t.userId === meId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 20);

  res.render('front/profile/index', {
    title: res.locals.__('My Profile'),
    privacy,
    plan,
    sub,
    starBalance: store.getStarBalance(meId),
    starHistory,
  });
});

frontRouter.post('/profile/update', requireAuth, handleUpload(avatarUpload.single('avatar')), (req, res) => {
  const meId = req.session.userId!;
  const user = store.getUserById(meId)!;
  const __ = res.locals.__;

  const name = String(req.body?.name || '').trim().slice(0, 80);
  const rawUsername = String(req.body?.username || '').replace(/^@+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
  const username = rawUsername || null;
  const password = String(req.body?.password || '');
  const confirm = String(req.body?.password_confirmation || '');

  if (!name) {
    if (req.file) removeUploadedFile(req.file.path);
    setFlash(req, 'error', 'Name is required.');
    return res.redirect('/profile');
  }

  if (username && store.users.some((u) => u.id !== meId && u.username === username)) {
    if (req.file) removeUploadedFile(req.file.path);
    setFlash(req, 'error', 'Username is already taken.');
    return res.redirect('/profile');
  }

  if (password) {
    if (password.length < 6 || password !== confirm) {
      if (req.file) removeUploadedFile(req.file.path);
      setFlash(req, 'error', 'Password must be at least 6 characters and match confirmation.');
      return res.redirect('/profile#security');
    }
    user.passwordHash = bcrypt.hashSync(password, 10);
    user.hasCustomPassword = true;
  }

  if (req.file) {
    if (user.avatar) removeUploadedFile(user.avatar);
    user.avatar = `avatars/${req.file.filename}`;
  }

  user.name = name;
  user.username = username;
  user.updatedAt = new Date();

  setFlash(req, 'success', __('Profile updated successfully.'));
  res.redirect(password ? '/profile#security' : '/profile');
});

frontRouter.post('/profile/privacy', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const __ = res.locals.__;
  const plan = store.getUserPlan(meId);
  const privacy = store.getPrivacy(meId);

  const boolField = (name: string) => req.body?.[name] === '1' || req.body?.[name] === 'true' || req.body?.[name] === 'on';

  privacy.hideProfilePhoto = plan.canHideProfile ? boolField('hide_profile_photo') : false;
  privacy.hideLastSeen = boolField('hide_last_seen');
  privacy.hideOnlineStatus = boolField('hide_online_status');
  privacy.hideReadReceipts = boolField('hide_read_receipts');
  privacy.hidePhoneNumber = boolField('hide_phone_number');
  privacy.hideStoriesFromNonContacts = boolField('hide_stories_from_non_contacts');
  privacy.blockScreenshots = plan.canBlockScreenshots ? boolField('block_screenshots') : false;
  privacy.anonymousMode = plan.hasAnonymousMode ? boolField('anonymous_mode') : false;
  privacy.showProfileMusic = plan.canSetProfileMusic ? boolField('show_profile_music') : false;

  setFlash(req, 'success', __('Privacy settings updated.'));
  res.redirect('/profile#privacy');
});

// Subscriptions
frontRouter.get('/subscriptions', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const sub = store.getActiveSubscription(meId);
  const myPayments = store.cryptoPayments
    .filter((p) => p.userId === meId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  res.render('front/subscriptions/index', {
    title: res.locals.__('Subscriptions'),
    plans: store.plans,
    sub,
    myPayments,
  });
});

frontRouter.post('/subscriptions/:id/pay', requireAuth, requireCsrf, (req, res) => {
  const meId = req.session.userId!;
  const planId = Number(req.params.id);
  const plan = store.plans.find((p) => p.id === planId);
  const txHash = String(req.body?.tx_hash || '').trim();

  if (!plan || !plan.acceptsCrypto) {
    setFlash(req, 'error', 'This plan does not accept crypto payments.');
    return res.redirect('/subscriptions');
  }
  if (!txHash || txHash.length < 10) {
    setFlash(req, 'error', 'Please enter a valid transaction hash.');
    return res.redirect('/subscriptions');
  }
  if (store.cryptoPayments.some((p) => p.txHash === txHash)) {
    setFlash(req, 'error', 'This transaction hash has already been submitted.');
    return res.redirect('/subscriptions');
  }

  store.cryptoPayments.push({
    id: store.nextId('cryptoPayments'),
    userId: meId,
    planId: plan.id,
    txHash,
    network: 'BEP-20',
    currency: 'USDT',
    amount: plan.price,
    walletAddress: plan.bep20WalletAddress || '',
    status: 'pending',
    paidAt: null,
    createdAt: new Date(),
  });

  setFlash(req, 'success', 'Payment submitted. Waiting for admin approval.');
  res.redirect('/subscriptions');
});

// Notifications
frontRouter.get('/notifications', requireAuth, (req, res) => {
  const meId = req.session.userId!;
  const list = store.notifications
    .filter((n) => n.userId === meId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const now = new Date();
  for (const n of list) {
    if (!n.readAt) n.readAt = now;
  }

  res.render('front/notifications/index', {
    title: res.locals.__('Notifications'),
    notifications: list,
  });
});

// FAQs
frontRouter.get('/faqs', requireAuth, (req, res) => {
  const activeFaqs = store.faqs.filter((f) => f.isActive);
  res.render('front/faqs/index', {
    title: res.locals.__('FAQs'),
    faqs: activeFaqs,
  });
});
