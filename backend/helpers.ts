import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { Request, Response } from 'express';
import { store } from './store.js';
import { createTranslator, normalizeLocale } from './i18n.js';
import {
  diffForHumans,
  ensureCsrfToken,
  escapeHtml,
  formatDayLabel,
  formatListTime,
  formatShortTime,
  isAppDevMode,
  isSnowSeasonNow,
  linkifySafe,
  maskPhone,
  timeRemaining,
} from './security.js';
import { realtime } from './realtime.js';
import type { Message, User } from './types.js';

export function storageUrl(relPath: string | null | undefined): string {
  if (!relPath) return '';
  const clean = String(relPath).replace(/^\/+/, '');
  if (clean.startsWith('uploads/') || clean.startsWith('assets/')) return '/' + clean;
  return '/uploads/' + clean;
}

export function canViewAvatar(viewerId: number | null, target: User): boolean {
  if (!target.avatar) return false;
  if (viewerId === target.id) return true;
  const viewer = viewerId ? store.getUserById(viewerId) : null;
  if (viewer && viewer.role === 'admin') return true;
  const privacy = store.getPrivacy(target.id);
  const plan = store.getUserPlan(target.id);
  if (privacy.hideProfilePhoto && plan.canHideProfile) {
    return viewerId ? store.areContacts(viewerId, target.id) : false;
  }
  return true;
}

export function getUserAvatarUrl(viewerId: number | null, target: User | undefined | null): string {
  if (!target) return '/avatar/0';
  if (canViewAvatar(viewerId, target)) {
    return storageUrl(target.avatar);
  }
  return `/avatar/${target.id}`;
}

export function isUserAnonymousInChat(senderId: number): boolean {
  const privacy = store.getPrivacy(senderId);
  const plan = store.getUserPlan(senderId);
  return Boolean(privacy.anonymousMode && plan.hasAnonymousMode);
}

export function getDisplayPhone(viewerId: number | null, target: User): string {
  if (viewerId === target.id) return target.phone;
  const viewer = viewerId ? store.getUserById(viewerId) : null;
  if (viewer?.role === 'admin') return target.phone;
  const privacy = store.getPrivacy(target.id);
  if (privacy.hidePhoneNumber) return maskPhone(target.phone);
  return target.phone;
}

export function isSnowActive(): { active: boolean; mode: string; intensity: string } {
  const mode = store.getSettingValue('snow_mode', 'auto');
  const intensity = store.getSettingValue('snow_intensity', 'medium');
  if (mode === 'on') return { active: true, mode, intensity };
  if (mode === 'off') return { active: false, mode, intensity };
  return { active: isSnowSeasonNow(), mode: 'auto', intensity };
}

export function serializeMessageForViewer(msg: Message, viewerId: number, t: (k: string) => string) {
  const sender = store.getUserById(msg.userId);
  const mine = msg.userId === viewerId;
  const anonymous = !mine && isUserAnonymousInChat(msg.userId);
  const senderName = anonymous ? t('Anonymous') : (sender?.name || t('Deleted User'));

  const attachments = store.attachments
    .filter((a) => a.messageId === msg.id)
    .map((a) => ({
      id: a.id,
      url: storageUrl(a.filePath),
      fileName: a.fileName,
      mimeType: a.mimeType,
      fileSize: a.fileSize,
      isImage: a.mimeType.startsWith('image/'),
      isVideo: a.mimeType.startsWith('video/'),
      isAudio: a.mimeType.startsWith('audio/'),
    }));

  const rawReactions = store.reactions.filter((r) => r.messageId === msg.id);
  const reactionMap = new Map<string, { emoji: string; count: number; mine: boolean }>();
  for (const r of rawReactions) {
    const existing = reactionMap.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
    existing.count++;
    if (r.userId === viewerId) existing.mine = true;
    reactionMap.set(r.emoji, existing);
  }

  let replyTo: { id: number; who: string; snippet: string } | null = null;
  if (msg.replyToId && !msg.isDeleted) {
    const ref = store.messages.find((m) => m.id === msg.replyToId);
    if (ref) {
      const refSender = store.getUserById(ref.userId);
      const refAnon = ref.userId !== viewerId && isUserAnonymousInChat(ref.userId);
      replyTo = {
        id: ref.id,
        who: ref.userId === viewerId ? t('You') : (refAnon ? t('Anonymous') : (refSender?.name || t('User'))),
        snippet: ref.isDeleted ? t('This message was deleted') : (ref.body ? ref.body.slice(0, 80) : t('Attachment')),
      };
    }
  }

  const giftTx = store.giftTransactions.find((g) => g.messageId === msg.id);
  const gift = giftTx ? store.gifts.find((g) => g.id === giftTx.giftId) : null;

  return {
    id: msg.id,
    conversationId: msg.conversationId,
    userId: anonymous ? 0 : msg.userId,
    mine,
    senderName,
    senderAvatar: anonymous ? '/avatar/0' : getUserAvatarUrl(viewerId, sender),
    body: msg.isDeleted ? null : msg.body,
    bodyHtml: msg.isDeleted || !msg.body ? '' : linkifySafe(msg.body),
    type: msg.type,
    isDeleted: msg.isDeleted,
    isEdited: Boolean(msg.editedAt && !msg.isDeleted),
    editedAt: msg.editedAt ? msg.editedAt.toISOString() : null,
    attachments,
    reactions: Array.from(reactionMap.values()),
    replyTo,
    gift: gift ? { name: gift.name, emoji: gift.emoji, starsSpent: giftTx?.starsSpent ?? 0 } : null,
    timeFormatted: formatShortTime(msg.createdAt),
    dayLabel: formatDayLabel(msg.createdAt, t),
    createdAt: msg.createdAt.toISOString(),
  };
}

export function isSafeRedirectTarget(target: unknown): target is string {
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//');
}

export function pullFlash(req: Request) {
  const flash = req.session.flash || {};
  req.session.flash = undefined;
  return flash;
}

export function setFlash(req: Request, type: 'success' | 'error' | 'status', message: string): void {
  req.session.flash = { ...(req.session.flash || {}), [type]: message };
}

export function populateLocals(req: Request, res: Response): void {
  const locale = normalizeLocale(req.session?.locale || req.cookies?.locale || 'en');
  const __ = createTranslator(locale);
  const currentUser = req.session?.userId ? store.getUserById(req.session.userId) ?? null : null;
  if (currentUser && !currentUser.isBlocked) {
    currentUser.lastSeenAt = new Date();
  }

  const siteLogoRaw = store.getSettingValue('site_logo');
  const siteFaviconRaw = store.getSettingValue('site_favicon');
  const snow = isSnowActive();
  const flash = pullFlash(req);

  const unreadNotifications = currentUser
    ? store.notifications
        .filter((n) => n.userId === currentUser.id && !n.readAt)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    : [];

  res.locals = {
    ...res.locals,
    user: currentUser,
    authUser: currentUser,
    locale,
    __,
    csrfToken: ensureCsrfToken(req),
    siteName: store.getSiteName(locale),
    siteLogo: siteLogoRaw ? storageUrl(siteLogoRaw) : null,
    siteFavicon: siteFaviconRaw ? storageUrl(siteFaviconRaw) : '/favicon.ico',
    snowActive: snow.active,
    snowMode: snow.mode,
    snowIntensity: snow.intensity,
    authorName: store.getSettingValue('author_name', 'mad808'),
    authorGithub: store.getSettingValue('author_github', 'https://github.com/mad808'),
    isDevMode: isAppDevMode(),
    unreadNotificationsCount: unreadNotifications.length,
    unreadNotifications: unreadNotifications.slice(0, 5),
    pendingPaymentsCount: store.cryptoPayments.filter((p) => p.status === 'pending').length,
    currentPath: req.path,
    flash,
    errors: flash.errors || [],
    helpers: {
      storageUrl,
      getUserAvatarUrl,
      getDisplayPhone,
      maskPhone,
      diffForHumans: (d: Date | string) => diffForHumans(d, __),
      timeRemaining,
      formatShortTime,
      formatListTime: (d: Date | string) => formatListTime(d, __),
      formatDayLabel: (d: Date | string) => formatDayLabel(d, __),
      linkifySafe,
      escapeHtml,
      isOnline: (uid: number) => realtime.isOnline(uid),
      getStarBalance: (uid: number) => store.getStarBalance(uid),
      getUserPlan: (uid: number) => store.getUserPlan(uid),
      getActiveSubscription: (uid: number) => store.getActiveSubscription(uid),
      getPrivacy: (uid: number) => store.getPrivacy(uid),
    },
  };
}

const BLOCKED_UPLOAD_EXTS = new Set([
  '.html', '.htm', '.xhtml', '.svg', '.js', '.mjs', '.cjs', '.ts',
  '.php', '.phtml', '.exe', '.msi', '.bat', '.cmd', '.sh', '.bash', '.dll',
]);

export function createUploader(subFolder: string, maxMb: number, allowedMimes?: string[], allowBlockedExts = false) {
  const dest = path.join(process.cwd(), 'frontend', 'public', 'uploads', subFolder);
  fs.mkdirSync(dest, { recursive: true });

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, dest),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
      const safeExt = ext.length > 0 && ext.length <= 8 ? ext : '';
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${safeExt}`);
    },
  });

  return multer({
    storage,
    limits: { fileSize: maxMb * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!allowBlockedExts && BLOCKED_UPLOAD_EXTS.has(ext)) {
        return cb(new Error('This file extension is blocked for security.'));
      }
      if (allowedMimes && allowedMimes.length > 0) {
        const mime = (file.mimetype || '').toLowerCase();
        const ok = allowedMimes.some((m) => (m.endsWith('/*') ? mime.startsWith(m.slice(0, -1)) : mime === m));
        if (!ok) {
          return cb(new Error('Unsupported file type.'));
        }
      }
      cb(null, true);
    },
  });
}

export function removeUploadedFile(relPath: string | null | undefined): void {
  if (!relPath) return;
  const clean = relPath.replace(/^\/+/, '').replace(/^uploads\//, '');
  // Never delete demo SVG files if referenced, or only delete inside uploads
  const full = path.resolve(process.cwd(), 'frontend', 'public', 'uploads', clean);
  const base = path.resolve(process.cwd(), 'frontend', 'public', 'uploads');
  if (full.startsWith(base + path.sep) && fs.existsSync(full)) {
    try {
      fs.unlinkSync(full);
    } catch {
      // ignore cleanup error
    }
  }
}
