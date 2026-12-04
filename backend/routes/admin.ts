import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { store } from '../store.js';
import {
  createUploader,
  removeUploadedFile,
  setFlash,
  storageUrl,
} from '../helpers.js';
import { verifyCsrfToken, isValidTmPhone, normalizePhone } from '../security.js';
import { realtime } from '../realtime.js';
import { requireAdmin, requireAuth, requireCsrf, requireStrictAdmin } from '../middleware.js';
import type { PlanSlug, User, UserRole } from '../types.js';

export const adminRouter = Router();

const settingsUpload = createUploader('settings', 4, [
  'image/png',
  'image/jpeg',
  'image/svg+xml',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

function handleSettingsUpload(req: Request, res: Response, next: NextFunction): void {
  const mw = settingsUpload.fields([
    { name: 'site_logo', maxCount: 1 },
    { name: 'site_favicon', maxCount: 1 },
  ]);
  mw(req, res, (err: unknown) => {
    if (err) {
      setFlash(req, 'error', err instanceof Error ? err.message : 'Upload failed.');
      return res.redirect('/admin/settings');
    }
    if (!verifyCsrfToken(req)) {
      setFlash(req, 'error', 'Security token expired. Please try again.');
      return res.redirect('/admin/settings');
    }
    next();
  });
}

adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/', (_req, res) => res.redirect('/admin/dashboard'));

// Dashboard
adminRouter.get('/dashboard', (_req, res) => {
  const dayAgo = Date.now() - 24 * 3600_000;
  const stats = {
    totalUsers: store.users.length,
    activeUsers: store.users.filter((u) => u.lastSeenAt.getTime() >= dayAgo).length,
    totalConversations: store.conversations.length,
    totalMessages: store.messages.length,
    pendingPayments: store.cryptoPayments.filter((p) => p.status === 'pending').length,
    totalRevenue: store.cryptoPayments
      .filter((p) => p.status === 'completed')
      .reduce((sum, p) => sum + p.amount, 0),
  };

  const recentUsers = [...store.users]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 6);

  const recentPayments = [...store.cryptoPayments]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 6)
    .map((p) => ({
      ...p,
      user: store.getUserById(p.userId),
      plan: store.plans.find((pl) => pl.id === p.planId),
    }));

  res.render('admin/dashboard/index', {
    title: res.locals.__('Dashboard'),
    headerTitle: res.locals.__('Dashboard'),
    stats,
    recentUsers,
    recentPayments,
  });
});

// Users
adminRouter.get('/users', (req, res) => {
  const q = String(req.query.search || '').trim().toLowerCase();
  const users = [...store.users]
    .filter((u) => {
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.phone.toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((u) => ({
      ...u,
      activePlan: store.getUserPlan(u.id).name,
    }));

  res.render('admin/users/index', {
    title: res.locals.__('Users'),
    headerTitle: res.locals.__('Users Management'),
    users,
    plans: store.plans,
    search: req.query.search || '',
  });
});

adminRouter.post('/users/create', requireStrictAdmin, requireCsrf, (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const phone = normalizePhone(String(req.body?.phone || ''));
  const password = String(req.body?.password || '123456');
  const role = (['user', 'moderator', 'admin'].includes(String(req.body?.role)) ? req.body.role : 'user') as UserRole;
  const planSlug = (['free', 'plus', 'pro'].includes(String(req.body?.plan)) ? req.body.plan : 'free') as PlanSlug;

  if (!name || !isValidTmPhone(phone) || password.length < 6) {
    setFlash(req, 'error', 'Valid name, +993 phone, and 6+ character password required.');
    return res.redirect('/admin/users');
  }
  if (store.getUserByPhone(phone)) {
    setFlash(req, 'error', 'User with this phone number already exists.');
    return res.redirect('/admin/users');
  }

  const now = new Date();
  const newUser: User = {
    id: store.nextId('users'),
    name,
    username: String(req.body?.username || '').replace(/^@+/, '').trim() || null,
    phone,
    email: null,
    bio: null,
    verified: req.body?.verified === '1',
    customMaxFileMb: null,
    passwordHash: bcrypt.hashSync(password, 10),
    hasCustomPassword: true,
    avatar: null,
    role,
    plan: planSlug,
    isBlocked: false,
    blockReason: null,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(newUser);
  store.getPrivacy(newUser.id);
  store.starBalances.set(newUser.id, Math.max(0, Number(req.body?.stars || 100)));

  const plan = store.plans.find((p) => p.slug === planSlug);
  if (plan && plan.slug !== 'free') {
    store.subscriptions.push({
      id: store.nextId('subscriptions'),
      userId: newUser.id,
      planId: plan.id,
      startsAt: now,
      endsAt: new Date(now.getTime() + Math.max(plan.durationDays, 365) * 86400_000),
      status: 'active',
    });
  }

  setFlash(req, 'success', `User ${newUser.name} created successfully.`);
  res.redirect(`/admin/users/${newUser.id}`);
});

adminRouter.get('/users/:id', (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target) return res.redirect('/admin/users');
  const payments = store.cryptoPayments
    .filter((p) => p.userId === target.id)
    .map((p) => ({ ...p, plan: store.plans.find((pl) => pl.id === p.planId) }));

  res.render('admin/users/show', {
    title: target.name,
    headerTitle: res.locals.__('User Details'),
    target,
    privacy: store.getPrivacy(target.id),
    sub: store.getActiveSubscription(target.id),
    stars: store.getStarBalance(target.id),
    maxUploadMb: store.getEffectiveMaxFileMb(target.id),
    payments,
    plans: store.plans,
  });
});

adminRouter.get('/users/:id/edit', (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target) return res.redirect('/admin/users');
  res.render('admin/users/edit', {
    title: res.locals.__('Edit User'),
    headerTitle: res.locals.__('Edit User Details'),
    target,
    stars: store.getStarBalance(target.id),
    plans: store.plans,
  });
});

adminRouter.post('/users/:id/update', requireCsrf, (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target) return res.redirect('/admin/users');
  const me = store.getUserById(req.session.userId!);

  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const username = String(req.body?.username || '').replace(/^@+/, '').trim() || null;
  const email = String(req.body?.email || '').trim() || null;
  const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim().slice(0, 220) || null : target.bio || null;
  const password = String(req.body?.password || '');

  if (!name || !phone) {
    setFlash(req, 'error', 'Name and phone are required.');
    return res.redirect(`/admin/users/${target.id}/edit`);
  }

  target.name = name;
  target.phone = phone;
  target.username = username;
  target.email = email;
  target.bio = bio;
  if (password.length >= 6) {
    target.passwordHash = bcrypt.hashSync(password, 10);
    target.hasCustomPassword = true;
  }

  if (me?.role === 'admin') {
    target.verified = req.body?.verified === '1' || req.body?.verified === 'on';
    const customMaxRaw = Number(req.body?.custom_max_file_mb);
    target.customMaxFileMb = Number.isFinite(customMaxRaw) && customMaxRaw > 0 ? Math.min(2048, Math.floor(customMaxRaw)) : null;

    if (target.id !== me.id && ['user', 'moderator', 'admin'].includes(String(req.body?.role))) {
      target.role = req.body.role as UserRole;
    }

    const planSlug = req.body?.plan as PlanSlug;
    const plan = store.plans.find((p) => p.slug === planSlug);
    if (plan) {
      for (const s of store.subscriptions) {
        if (s.userId === target.id && s.status === 'active') s.status = 'expired';
      }
      const now = new Date();
      const days = Math.max(1, parseInt(String(req.body?.duration_days || plan.durationDays || 365), 10) || 365);
      if (plan.slug !== 'free') {
        store.subscriptions.push({
          id: store.nextId('subscriptions'),
          userId: target.id,
          planId: plan.id,
          startsAt: now,
          endsAt: new Date(now.getTime() + days * 86400_000),
          status: 'active',
        });
      }
      target.plan = plan.slug;
    }

    const setStarsRaw = req.body?.set_stars;
    if (setStarsRaw !== undefined && setStarsRaw !== '') {
      const nextStars = Math.max(0, Math.floor(Number(setStarsRaw) || 0));
      store.starBalances.set(target.id, nextStars);
    }
  }

  target.updatedAt = new Date();

  setFlash(req, 'success', 'User updated successfully.');
  res.redirect(`/admin/users/${target.id}`);
});

adminRouter.post('/users/:id/role', requireStrictAdmin, requireCsrf, (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target || target.id === req.session.userId) {
    setFlash(req, 'error', 'You cannot change your own role.');
    return res.redirect('/admin/users');
  }
  const role = req.body?.role as UserRole;
  if (['user', 'moderator', 'admin'].includes(role)) {
    target.role = role;
    setFlash(req, 'success', 'User role updated.');
  }
  res.redirect(req.get('referer') || '/admin/users');
});

adminRouter.post('/users/:id/block', requireCsrf, (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target || target.id === req.session.userId) {
    setFlash(req, 'error', 'You cannot block yourself.');
    return res.redirect('/admin/users');
  }
  target.isBlocked = !target.isBlocked;
  target.blockReason = target.isBlocked ? (String(req.body?.reason || '').trim() || 'Blocked by Admin') : null;
  setFlash(req, 'success', target.isBlocked ? 'User blocked.' : 'User unblocked.');
  res.redirect(req.get('referer') || '/admin/users');
});

adminRouter.post('/users/:id/grant', requireStrictAdmin, requireCsrf, (req, res) => {
  const target = store.getUserById(Number(req.params.id));
  if (!target) return res.redirect('/admin/users');

  const planSlug = req.body?.plan as PlanSlug;
  const plan = store.plans.find((p) => p.slug === planSlug);
  const customDays = Math.max(1, parseInt(String(req.body?.duration_days || '365'), 10) || 365);
  if (plan) {
    for (const s of store.subscriptions) {
      if (s.userId === target.id && s.status === 'active') s.status = 'expired';
    }
    const now = new Date();
    if (plan.slug !== 'free') {
      store.subscriptions.push({
        id: store.nextId('subscriptions'),
        userId: target.id,
        planId: plan.id,
        startsAt: now,
        endsAt: new Date(now.getTime() + customDays * 86400_000),
        status: 'active',
      });
    }
    target.plan = plan.slug;
  }

  if (req.body?.verified !== undefined) {
    target.verified = req.body.verified === '1' || req.body.verified === 'on';
  }
  if (req.body?.custom_max_file_mb !== undefined) {
    const customMaxRaw = Number(req.body.custom_max_file_mb);
    target.customMaxFileMb = Number.isFinite(customMaxRaw) && customMaxRaw > 0 ? Math.min(2048, Math.floor(customMaxRaw)) : null;
  }

  const addStars = Number(req.body?.add_stars || 0);
  if (Number.isFinite(addStars) && addStars !== 0) {
    const next = Math.max(0, store.getStarBalance(target.id) + Math.floor(addStars));
    store.starBalances.set(target.id, next);
    store.starTransactions.push({
      id: store.nextId('starTransactions'),
      userId: target.id,
      amount: Math.floor(addStars),
      reason: addStars > 0 ? 'Granted by Admin' : 'Adjusted by Admin',
      createdAt: new Date(),
    });
  }

  target.updatedAt = new Date();
  setFlash(req, 'success', 'User plan, limits, and stars updated.');
  res.redirect(`/admin/users/${target.id}`);
});

adminRouter.post('/users/:id/delete', requireStrictAdmin, requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.session.userId) {
    setFlash(req, 'error', 'You cannot delete yourself.');
    return res.redirect('/admin/users');
  }
  store.users = store.users.filter((u) => u.id !== id);
  setFlash(req, 'success', 'User deleted.');
  res.redirect('/admin/users');
});

// Conversations
adminRouter.get('/conversations', (_req, res) => {
  const conversations = [...store.conversations]
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    .map((c) => ({
      ...c,
      owner: store.getUserById(c.ownerId),
      participantsCount: store.participants.filter((p) => p.conversationId === c.id).length,
      messagesCount: store.messages.filter((m) => m.conversationId === c.id).length,
    }));

  res.render('admin/conversations/index', {
    title: res.locals.__('Conversations'),
    headerTitle: res.locals.__('All Conversations'),
    conversations,
  });
});

adminRouter.get('/conversations/:id', (req, res) => {
  const convId = Number(req.params.id);
  const conv = store.conversations.find((c) => c.id === convId);
  if (!conv) return res.redirect('/admin/conversations');

  const participants = store.getConversationParticipants(convId);
  const messages = store.messages
    .filter((m) => m.conversationId === convId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((m) => ({
      ...m,
      user: store.getUserById(m.userId),
      attachments: store.attachments.filter((a) => a.messageId === m.id),
    }));

  res.render('admin/conversations/show', {
    title: res.locals.__('Conversation Details'),
    headerTitle: res.locals.__('Conversation Details'),
    conv,
    participants,
    messages,
  });
});

adminRouter.post('/conversations/:id/delete', requireStrictAdmin, requireCsrf, (req, res) => {
  const convId = Number(req.params.id);
  store.conversations = store.conversations.filter((c) => c.id !== convId);
  store.participants = store.participants.filter((p) => p.conversationId !== convId);
  store.messages = store.messages.filter((m) => m.conversationId !== convId);
  setFlash(req, 'success', 'Conversation deleted.');
  res.redirect('/admin/conversations');
});

adminRouter.post('/conversations/message/:id/delete', requireCsrf, (req, res) => {
  const msgId = Number(req.params.id);
  const m = store.messages.find((x) => x.id === msgId);
  if (m) {
    m.isDeleted = true;
    m.body = null;
    realtime.broadcastToConversation(m.conversationId, 'message:deleted', () => ({
      messageId: msgId,
      conversationId: m.conversationId,
    }));
  }
  setFlash(req, 'success', 'Message deleted.');
  res.redirect(req.get('referer') || '/admin/conversations');
});

// Stories
adminRouter.get('/stories', (_req, res) => {
  const stories = [...store.stories]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((s) => ({
      ...s,
      user: store.getUserById(s.userId),
      src: storageUrl(s.mediaPath),
      viewCount: store.storyViews.filter((v) => v.storyId === s.id).length,
      expired: s.expiresAt.getTime() <= Date.now(),
    }));

  res.render('admin/stories/index', {
    title: res.locals.__('Stories'),
    headerTitle: res.locals.__('Active & Archived Stories'),
    stories,
  });
});

adminRouter.post('/stories/:id/delete', requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  const idx = store.stories.findIndex((s) => s.id === id);
  if (idx >= 0) {
    removeUploadedFile(store.stories[idx].mediaPath);
    store.stories.splice(idx, 1);
  }
  setFlash(req, 'success', 'Story deleted.');
  res.redirect('/admin/stories');
});

// Payments
adminRouter.get('/payments', (_req, res) => {
  const payments = [...store.cryptoPayments]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((p) => ({
      ...p,
      user: store.getUserById(p.userId),
      plan: store.plans.find((pl) => pl.id === p.planId),
    }));

  res.render('admin/payments/index', {
    title: res.locals.__('Payments'),
    headerTitle: res.locals.__('Crypto Payments'),
    payments,
  });
});

adminRouter.post('/payments/:id/approve', requireStrictAdmin, requireCsrf, (req, res) => {
  const payment = store.cryptoPayments.find((p) => p.id === Number(req.params.id));
  if (!payment || payment.status !== 'pending') {
    setFlash(req, 'error', 'Payment already processed.');
    return res.redirect('/admin/payments');
  }
  const now = new Date();
  payment.status = 'completed';
  payment.paidAt = now;

  const targetUser = store.getUserById(payment.userId);
  const plan = store.plans.find((pl) => pl.id === payment.planId);
  if (targetUser && plan) {
    for (const s of store.subscriptions) {
      if (s.userId === targetUser.id && s.status === 'active') s.status = 'expired';
    }
    store.subscriptions.push({
      id: store.nextId('subscriptions'),
      userId: targetUser.id,
      planId: plan.id,
      startsAt: now,
      endsAt: plan.durationDays > 0 ? new Date(now.getTime() + plan.durationDays * 86400_000) : null,
      status: 'active',
    });
    targetUser.plan = plan.slug;

    const notif = {
      id: store.nextId('notifications'),
      userId: targetUser.id,
      title: 'Payment Approved',
      body: `Your ${plan.name} subscription is now active.`,
      readAt: null,
      createdAt: now,
    };
    store.notifications.push(notif);
    realtime.sendToUser(targetUser.id, 'notification:new', { title: notif.title, body: notif.body });
  }

  setFlash(req, 'success', 'Payment approved and subscription activated.');
  res.redirect('/admin/payments');
});

adminRouter.post('/payments/:id/reject', requireStrictAdmin, requireCsrf, (req, res) => {
  const payment = store.cryptoPayments.find((p) => p.id === Number(req.params.id));
  if (!payment || payment.status !== 'pending') {
    setFlash(req, 'error', 'Payment already processed.');
    return res.redirect('/admin/payments');
  }
  payment.status = 'failed';
  if (payment.userId) {
    const notif = {
      id: store.nextId('notifications'),
      userId: payment.userId,
      title: 'Payment Rejected',
      body: 'Your crypto payment could not be verified.',
      readAt: null,
      createdAt: new Date(),
    };
    store.notifications.push(notif);
    realtime.sendToUser(payment.userId, 'notification:new', { title: notif.title, body: notif.body });
  }
  setFlash(req, 'success', 'Payment rejected.');
  res.redirect('/admin/payments');
});

// Plans
adminRouter.get('/plans', (_req, res) => {
  res.render('admin/plans/index', {
    title: res.locals.__('Plans'),
    headerTitle: res.locals.__('Subscription Plans'),
    plans: [...store.plans].sort((a, b) => a.price - b.price),
  });
});

adminRouter.get('/plans/:id/edit', (req, res) => {
  const plan = store.plans.find((p) => p.id === Number(req.params.id));
  if (!plan) return res.redirect('/admin/plans');
  res.render('admin/plans/edit', {
    title: res.locals.__('Edit Plan'),
    headerTitle: `${res.locals.__('Edit Plan')} - ${plan.name}`,
    plan,
  });
});

adminRouter.post('/plans/:id/update', requireStrictAdmin, requireCsrf, (req, res) => {
  const plan = store.plans.find((p) => p.id === Number(req.params.id));
  if (!plan) return res.redirect('/admin/plans');

  const b = (k: string) => req.body?.[k] === '1' || req.body?.[k] === 'on' || req.body?.[k] === 'true';
  plan.name = String(req.body?.name || plan.name).trim();
  plan.price = Math.max(0, Number(req.body?.price ?? plan.price));
  plan.durationDays = Math.max(0, parseInt(String(req.body?.duration_days ?? plan.durationDays), 10) || 0);
  plan.maxFileSizeMb = Math.max(1, parseInt(String(req.body?.max_file_size_mb ?? plan.maxFileSizeMb), 10) || 15);
  plan.maxStoryDurationSec = Math.max(
    1,
    parseInt(String(req.body?.max_story_duration_sec ?? plan.maxStoryDurationSec), 10) || 30
  );
  plan.acceptsCrypto = b('accepts_crypto');
  plan.bep20WalletAddress = String(req.body?.bep20_wallet_address || '').trim() || null;
  plan.canHideProfile = b('can_hide_profile');
  plan.canBlockScreenshots = b('can_block_screenshots');
  plan.hasAnonymousMode = b('has_anonymous_mode');
  plan.canSetProfileMusic = b('can_set_profile_music');

  setFlash(req, 'success', 'Plan updated successfully.');
  res.redirect('/admin/plans');
});

// Notifications
adminRouter.get('/notifications', (_req, res) => {
  const history = [...store.notifications]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 40)
    .map((n) => ({ ...n, user: store.getUserById(n.userId) }));

  res.render('admin/notifications/index', {
    title: res.locals.__('Notifications'),
    headerTitle: res.locals.__('Notifications'),
    users: store.users,
    history,
  });
});

adminRouter.post('/notifications/send', requireCsrf, (req, res) => {
  const target = String(req.body?.target || 'all');
  const title = String(req.body?.title || '').trim().slice(0, 120);
  const body = String(req.body?.body || '').trim().slice(0, 1000);
  if (!title || !body) {
    setFlash(req, 'error', 'Title and body are required.');
    return res.redirect('/admin/notifications');
  }

  const recipients =
    target === 'single'
      ? store.users.filter((u) => u.id === Number(req.body?.user_id))
      : store.users;

  const now = new Date();
  for (const u of recipients) {
    store.notifications.push({
      id: store.nextId('notifications'),
      userId: u.id,
      title,
      body,
      readAt: null,
      createdAt: now,
    });
    realtime.sendToUser(u.id, 'notification:new', { title, body });
  }

  setFlash(req, 'success', res.locals.__('Notification sent successfully.'));
  res.redirect('/admin/notifications');
});

// FAQs
adminRouter.get('/faqs', (_req, res) => {
  res.render('admin/faqs/index', {
    title: res.locals.__('FAQs'),
    headerTitle: res.locals.__('FAQs'),
    faqs: [...store.faqs].sort((a, b) => b.id - a.id),
  });
});

adminRouter.post('/faqs', requireCsrf, (req, res) => {
  store.faqs.push({
    id: store.nextId('faqs'),
    questionEn: String(req.body?.question_en || '').trim(),
    questionTk: String(req.body?.question_tk || '').trim(),
    questionRu: String(req.body?.question_ru || '').trim(),
    answerEn: String(req.body?.answer_en || '').trim(),
    answerTk: String(req.body?.answer_tk || '').trim(),
    answerRu: String(req.body?.answer_ru || '').trim(),
    isActive: req.body?.is_active !== '0',
    createdAt: new Date(),
  });
  setFlash(req, 'success', 'FAQ created successfully.');
  res.redirect('/admin/faqs');
});

adminRouter.post('/faqs/:id/toggle', requireCsrf, (req, res) => {
  const faq = store.faqs.find((f) => f.id === Number(req.params.id));
  if (faq) faq.isActive = !faq.isActive;
  setFlash(req, 'success', 'FAQ status updated.');
  res.redirect('/admin/faqs');
});

adminRouter.post('/faqs/:id/delete', requireCsrf, (req, res) => {
  store.faqs = store.faqs.filter((f) => f.id !== Number(req.params.id));
  setFlash(req, 'success', 'FAQ deleted.');
  res.redirect('/admin/faqs');
});

// OTP Gateway Logs
adminRouter.get('/otp-gateway', (_req, res) => {
  res.render('admin/otp-gateway/index', {
    title: res.locals.__('OTP Gateway'),
    headerTitle: res.locals.__('OTP Gateway Logs'),
    messages: store.otpGatewayMessages.slice(0, 50),
  });
});

adminRouter.post('/otp-gateway/:id/retry', requireCsrf, (req, res) => {
  const m = store.otpGatewayMessages.find((x) => x.id === Number(req.params.id));
  if (m && m.status !== 2) {
    m.status = 2;
    m.retryCount++;
    m.errorMessage = null;
  }
  setFlash(req, 'success', 'Message retried.');
  res.redirect('/admin/otp-gateway');
});

adminRouter.post('/otp-gateway/:id/delete', requireCsrf, (req, res) => {
  store.otpGatewayMessages = store.otpGatewayMessages.filter((x) => x.id !== Number(req.params.id));
  setFlash(req, 'success', 'Log deleted.');
  res.redirect('/admin/otp-gateway');
});

// Settings (Logo, Favicon, Snow Nov 20 - Mar 10, Author GitHub, Translations)
adminRouter.get('/settings', (_req, res) => {
  res.render('admin/settings/index', {
    title: res.locals.__('Settings'),
    headerTitle: res.locals.__('Settings'),
    settingsMap: Object.fromEntries(store.settings.map((s) => [s.key, s])),
  });
});

adminRouter.post('/settings', requireStrictAdmin, handleSettingsUpload, (req, res) => {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  const upsert = (key: string, patch: Partial<typeof store.settings[number]>) => {
    let s = store.getSetting(key);
    if (!s) {
      s = {
        id: store.nextId('settings'),
        key,
        value: null,
        enName: null,
        ruName: null,
        tkName: null,
        type: 'text',
        updatedAt: new Date(),
      };
      store.settings.push(s);
    }
    Object.assign(s, patch, { updatedAt: new Date() });
  };

  if (req.body?.remove_logo === '1') {
    const old = store.getSettingValue('site_logo');
    if (old) removeUploadedFile(old);
    upsert('site_logo', { value: null, type: 'image' });
  } else if (files?.site_logo?.[0]) {
    const old = store.getSettingValue('site_logo');
    if (old) removeUploadedFile(old);
    upsert('site_logo', { value: `settings/${files.site_logo[0].filename}`, type: 'image' });
  }

  if (req.body?.remove_favicon === '1') {
    const old = store.getSettingValue('site_favicon');
    if (old) removeUploadedFile(old);
    upsert('site_favicon', { value: null, type: 'image' });
  } else if (files?.site_favicon?.[0]) {
    const old = store.getSettingValue('site_favicon');
    if (old) removeUploadedFile(old);
    upsert('site_favicon', { value: `settings/${files.site_favicon[0].filename}`, type: 'image' });
  }

  const siteName = String(req.body?.site_name || '').trim();
  if (siteName) {
    upsert('site_name', {
      value: siteName,
      enName: String(req.body?.trans_site_name_en || siteName).trim(),
      tkName: String(req.body?.trans_site_name_tk || siteName).trim(),
      ruName: String(req.body?.trans_site_name_ru || siteName).trim(),
      type: 'text',
    });
  }

  upsert('contact_phone', { value: String(req.body?.contact_phone || '').trim(), type: 'text' });
  upsert('contact_address', {
    value: String(req.body?.contact_address || '').trim(),
    enName: String(req.body?.trans_address_en || '').trim() || null,
    tkName: String(req.body?.trans_address_tk || '').trim() || null,
    ruName: String(req.body?.trans_address_ru || '').trim() || null,
    type: 'text',
  });

  const snowMode = ['auto', 'on', 'off'].includes(String(req.body?.snow_mode)) ? String(req.body.snow_mode) : 'auto';
  const snowIntensity = ['gentle', 'medium', 'festive'].includes(String(req.body?.snow_intensity))
    ? String(req.body.snow_intensity)
    : 'medium';
  upsert('snow_mode', { value: snowMode, type: 'select' });
  upsert('snow_intensity', { value: snowIntensity, type: 'select' });

  const authorName = String(req.body?.author_name || 'mad808').trim().slice(0, 80);
  let authorGithub = String(req.body?.author_github || 'https://github.com/mad808').trim();
  if (authorGithub && !/^https?:\/\//i.test(authorGithub)) {
    authorGithub = 'https://github.com/' + authorGithub.replace(/^@+/, '');
  }
  upsert('author_name', { value: authorName, type: 'text' });
  upsert('author_github', { value: authorGithub, type: 'text' });

  setFlash(req, 'success', res.locals.__('Settings updated successfully.'));
  res.redirect('/admin/settings');
});
