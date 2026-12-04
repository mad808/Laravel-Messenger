import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase, isDbEnabled, loadStoreState, saveStoreState } from './db.js';
import type {
  BlockedUser,
  Contact,
  Conversation,
  ConversationParticipant,
  CryptoPayment,
  Faq,
  Gift,
  GiftTransaction,
  Message,
  MessageAttachment,
  MessageReaction,
  NotificationItem,
  OtpCode,
  OtpGatewayMessage,
  Plan,
  Setting,
  StarTransaction,
  Story,
  StoryView,
  Subscription,
  User,
  UserPrivacySetting,
} from './types.js';

export const ALLOWED_REACTION_EMOJIS = ['👍', '❤️', '🔥', '😂', '😮', '😢', '🎉', '🙏', '👏', '🥰', '💯', '🤩'];

class InMemoryStore {
  users: User[] = [];
  privacySettings: UserPrivacySetting[] = [];
  plans: Plan[] = [];
  subscriptions: Subscription[] = [];
  cryptoPayments: CryptoPayment[] = [];
  settings: Setting[] = [];
  conversations: Conversation[] = [];
  participants: ConversationParticipant[] = [];
  messages: Message[] = [];
  attachments: MessageAttachment[] = [];
  reactions: MessageReaction[] = [];
  gifts: Gift[] = [];
  giftTransactions: GiftTransaction[] = [];
  stories: Story[] = [];
  storyViews: StoryView[] = [];
  contacts: Contact[] = [];
  blockedUsers: BlockedUser[] = [];
  otpCodes: OtpCode[] = [];
  otpGatewayMessages: OtpGatewayMessage[] = [];
  notifications: NotificationItem[] = [];
  faqs: Faq[] = [];
  starBalances: Map<number, number> = new Map();
  starTransactions: StarTransaction[] = [];

  private nextIds: Record<string, number> = {};
  private initialized = false;
  private flushTimer: NodeJS.Timeout | null = null;

  nextId(table: string): number {
    this.nextIds[table] = (this.nextIds[table] ?? 0) + 1;
    return this.nextIds[table];
  }

  constructor() {
    this.seed();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.ensureDemoMedia();
    try {
      const ok = await initDatabase();
      if (ok) {
        const existing = await loadStoreState();
        if (existing) {
          this.importSnapshot(existing);
          console.log('[DB] Loaded persisted Messenger state from PostgreSQL.');
        } else {
          await saveStoreState(this.exportSnapshot());
          console.log('[DB] Seeded initial Messenger state into PostgreSQL.');
        }
      }
    } catch (err) {
      console.error('[DB] PostgreSQL connection failed; continuing with in-memory store:', err);
    }
  }

  scheduleFlush(): void {
    if (!isDbEnabled()) return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void saveStoreState(this.exportSnapshot());
    }, 150);
  }

  async flush(): Promise<void> {
    if (!isDbEnabled()) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await saveStoreState(this.exportSnapshot());
  }

  private toDate(v: unknown): Date {
    if (v instanceof Date) return v;
    if (typeof v === 'string' || typeof v === 'number') return new Date(v);
    return new Date();
  }

  private toNullableDate(v: unknown): Date | null {
    return v ? this.toDate(v) : null;
  }

  exportSnapshot(): Record<string, unknown> {
    return {
      nextIds: this.nextIds,
      users: this.users,
      privacySettings: this.privacySettings,
      plans: this.plans,
      subscriptions: this.subscriptions,
      cryptoPayments: this.cryptoPayments,
      settings: this.settings,
      conversations: this.conversations,
      participants: this.participants,
      messages: this.messages,
      attachments: this.attachments,
      reactions: this.reactions,
      gifts: this.gifts,
      giftTransactions: this.giftTransactions,
      stories: this.stories,
      storyViews: this.storyViews,
      contacts: this.contacts,
      blockedUsers: this.blockedUsers,
      otpCodes: this.otpCodes,
      otpGatewayMessages: this.otpGatewayMessages,
      notifications: this.notifications,
      faqs: this.faqs,
      starBalances: Array.from(this.starBalances.entries()),
      starTransactions: this.starTransactions,
    };
  }

  importSnapshot(data: Record<string, unknown>): void {
    if (data.nextIds && typeof data.nextIds === 'object') {
      this.nextIds = { ...(data.nextIds as Record<string, number>) };
    }
    if (Array.isArray(data.users)) {
      this.users = (data.users as User[]).map((u) => ({
        ...u,
        lastSeenAt: this.toDate(u.lastSeenAt),
        createdAt: this.toDate(u.createdAt),
        updatedAt: this.toDate(u.updatedAt),
      }));
    }
    if (Array.isArray(data.privacySettings)) this.privacySettings = data.privacySettings as UserPrivacySetting[];
    if (Array.isArray(data.plans)) this.plans = data.plans as Plan[];
    if (Array.isArray(data.subscriptions)) {
      this.subscriptions = (data.subscriptions as Subscription[]).map((s) => ({
        ...s,
        startsAt: this.toDate(s.startsAt),
        endsAt: this.toNullableDate(s.endsAt),
      }));
    }
    if (Array.isArray(data.cryptoPayments)) {
      this.cryptoPayments = (data.cryptoPayments as CryptoPayment[]).map((p) => ({
        ...p,
        paidAt: this.toNullableDate(p.paidAt),
        createdAt: this.toDate(p.createdAt),
      }));
    }
    if (Array.isArray(data.settings)) {
      this.settings = (data.settings as Setting[]).map((s) => ({
        ...s,
        updatedAt: this.toDate(s.updatedAt),
      }));
    }
    if (Array.isArray(data.conversations)) {
      this.conversations = (data.conversations as Conversation[]).map((c) => ({
        ...c,
        createdAt: this.toDate(c.createdAt),
        updatedAt: this.toDate(c.updatedAt),
      }));
    }
    if (Array.isArray(data.participants)) {
      this.participants = (data.participants as ConversationParticipant[]).map((p) => ({
        ...p,
        joinedAt: this.toDate(p.joinedAt),
      }));
    }
    if (Array.isArray(data.messages)) {
      this.messages = (data.messages as Message[]).map((m) => ({
        ...m,
        createdAt: this.toDate(m.createdAt),
        updatedAt: this.toDate(m.updatedAt),
      }));
    }
    if (Array.isArray(data.attachments)) this.attachments = data.attachments as MessageAttachment[];
    if (Array.isArray(data.reactions)) {
      this.reactions = (data.reactions as MessageReaction[]).map((r) => ({
        ...r,
        createdAt: this.toDate(r.createdAt),
      }));
    }
    if (Array.isArray(data.gifts)) this.gifts = data.gifts as Gift[];
    if (Array.isArray(data.giftTransactions)) {
      this.giftTransactions = (data.giftTransactions as GiftTransaction[]).map((g) => ({
        ...g,
        createdAt: this.toDate(g.createdAt),
      }));
    }
    if (Array.isArray(data.stories)) {
      this.stories = (data.stories as Story[]).map((s) => ({
        ...s,
        expiresAt: this.toDate(s.expiresAt),
        createdAt: this.toDate(s.createdAt),
      }));
    }
    if (Array.isArray(data.storyViews)) {
      this.storyViews = (data.storyViews as StoryView[]).map((v) => ({
        ...v,
        viewedAt: this.toDate(v.viewedAt),
      }));
    }
    if (Array.isArray(data.contacts)) {
      this.contacts = (data.contacts as Contact[]).map((c) => ({
        ...c,
        createdAt: this.toDate(c.createdAt),
      }));
    }
    if (Array.isArray(data.blockedUsers)) {
      this.blockedUsers = (data.blockedUsers as BlockedUser[]).map((b) => ({
        ...b,
        createdAt: this.toDate(b.createdAt),
      }));
    }
    if (Array.isArray(data.otpCodes)) {
      this.otpCodes = (data.otpCodes as OtpCode[]).map((o) => ({
        ...o,
        usedAt: this.toNullableDate(o.usedAt),
        expiresAt: this.toDate(o.expiresAt),
        createdAt: this.toDate(o.createdAt),
      }));
    }
    if (Array.isArray(data.otpGatewayMessages)) {
      this.otpGatewayMessages = (data.otpGatewayMessages as OtpGatewayMessage[]).map((g) => ({
        ...g,
        createdAt: this.toDate(g.createdAt),
      }));
    }
    if (Array.isArray(data.notifications)) {
      this.notifications = (data.notifications as NotificationItem[]).map((n) => ({
        ...n,
        readAt: this.toNullableDate(n.readAt),
        createdAt: this.toDate(n.createdAt),
      }));
    }
    if (Array.isArray(data.faqs)) {
      this.faqs = (data.faqs as Faq[]).map((f) => ({
        ...f,
        createdAt: this.toDate(f.createdAt),
      }));
    }
    if (Array.isArray(data.starBalances)) {
      this.starBalances = new Map(data.starBalances as Array<[number, number]>);
    }
    if (Array.isArray(data.starTransactions)) {
      this.starTransactions = (data.starTransactions as StarTransaction[]).map((t) => ({
        ...t,
        createdAt: this.toDate(t.createdAt),
      }));
    }
  }

  private ensureDemoMedia(): void {
    const dirs = [
      path.join(process.cwd(), 'frontend', 'public', 'uploads', 'stories'),
      path.join(process.cwd(), 'frontend', 'public', 'uploads', 'attachments'),
      path.join(process.cwd(), 'frontend', 'public', 'uploads', 'avatars'),
      path.join(process.cwd(), 'frontend', 'public', 'uploads', 'settings'),
    ];
    for (const d of dirs) {
      fs.mkdirSync(d, { recursive: true });
    }

    // Create two crisp local SVG story posters (including animated SVG snowfall card!)
    const story1Path = path.join(process.cwd(), 'frontend', 'public', 'uploads', 'stories', 'winter-family-story.svg');
    if (!fs.existsSync(story1Path)) {
      fs.writeFileSync(
        story1Path,
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 740">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="50%" stop-color="#1e3a8a"/>
      <stop offset="100%" stop-color="#0ea5e9"/>
    </linearGradient>
  </defs>
  <rect width="420" height="740" fill="url(#bg)"/>
  <circle cx="80" cy="110" r="3" fill="#fff" opacity="0.8">
    <animate attributeName="cy" values="80;720" dur="6s" repeatCount="indefinite"/>
  </circle>
  <circle cx="210" cy="40" r="4" fill="#fff" opacity="0.7">
    <animate attributeName="cy" values="20;720" dur="7s" repeatCount="indefinite"/>
  </circle>
  <circle cx="330" cy="150" r="2.5" fill="#fff" opacity="0.9">
    <animate attributeName="cy" values="100;720" dur="5s" repeatCount="indefinite"/>
  </circle>
  <circle cx="145" cy="220" r="3.5" fill="#bae6fd" opacity="0.8">
    <animate attributeName="cy" values="160;720" dur="8s" repeatCount="indefinite"/>
  </circle>
  <text x="210" y="310" text-anchor="middle" font-size="68">❄️</text>
  <text x="210" y="385" text-anchor="middle" fill="#ffffff" font-family="system-ui, sans-serif" font-size="28" font-weight="800">Winter Vibes</text>
  <text x="210" y="425" text-anchor="middle" fill="#e0f2fe" font-family="system-ui, sans-serif" font-size="16">Family Messenger · Live Stories</text>
</svg>`,
        'utf-8'
      );
    }

    const story2Path = path.join(process.cwd(), 'frontend', 'public', 'uploads', 'stories', 'welcome-gift-story.svg');
    if (!fs.existsSync(story2Path)) {
      fs.writeFileSync(
        story2Path,
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 740">
  <defs>
    <linearGradient id="g2" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#312e81"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect width="420" height="740" fill="url(#g2)"/>
  <text x="210" y="310" text-anchor="middle" font-size="72">🎉</text>
  <text x="210" y="385" text-anchor="middle" fill="#ffffff" font-family="system-ui, sans-serif" font-size="26" font-weight="800">Real-Time Chats</text>
  <text x="210" y="425" text-anchor="middle" fill="#fce7f3" font-family="system-ui, sans-serif" font-size="16">Photos · Videos · GIFs · Gifts</text>
</svg>`,
        'utf-8'
      );
    }
  }

  private seed(): void {
    this.ensureDemoMedia();
    const now = new Date();
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
    const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000);
    const daysAhead = (d: number) => new Date(now.getTime() + d * 86400_000);

    // 1. Plans
    const freePlan: Plan = {
      id: this.nextId('plans'),
      name: 'Free',
      slug: 'free',
      price: 0,
      durationDays: 0,
      features: ['Basic messaging', 'Max 15MB files', '30s Stories'],
      acceptsCrypto: false,
      bep20WalletAddress: null,
      maxFileSizeMb: 15,
      maxStoryDurationSec: 30,
      canHideProfile: false,
      canBlockScreenshots: false,
      hasAnonymousMode: false,
      canSetProfileMusic: false,
    };
    const plusPlan: Plan = {
      id: this.nextId('plans'),
      name: 'Plus',
      slug: 'plus',
      price: 5.0,
      durationDays: 30,
      features: ['Max 100MB files', 'Profile Music', 'Hide Profile Photo', '60s Stories'],
      acceptsCrypto: true,
      bep20WalletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      maxFileSizeMb: 100,
      maxStoryDurationSec: 60,
      canHideProfile: true,
      canBlockScreenshots: false,
      hasAnonymousMode: false,
      canSetProfileMusic: true,
    };
    const proPlan: Plan = {
      id: this.nextId('plans'),
      name: 'Pro',
      slug: 'pro',
      price: 10.0,
      durationDays: 30,
      features: ['Max 2GB files', 'Anonymous Mode', 'Block Screenshots', '120s Stories', 'Everything in Plus'],
      acceptsCrypto: true,
      bep20WalletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      maxFileSizeMb: 2048,
      maxStoryDurationSec: 120,
      canHideProfile: true,
      canBlockScreenshots: true,
      hasAnonymousMode: true,
      canSetProfileMusic: true,
    };
    this.plans.push(freePlan, plusPlan, proPlan);

    // 2. Users (Admin +99362240774 / 241124@wedding with Pro plan)
    const adminPasswordHash = bcrypt.hashSync('241124@wedding', 10);
    const defaultPasswordHash = bcrypt.hashSync('password', 10);

    const admin: User = {
      id: this.nextId('users'),
      name: 'System Admin',
      username: 'mad808',
      phone: '+99362240774',
      email: 'eziz5505@gmail.com',
      passwordHash: adminPasswordHash,
      hasCustomPassword: true,
      avatar: null,
      role: 'admin',
      plan: 'pro',
      isBlocked: false,
      blockReason: null,
      lastSeenAt: now,
      createdAt: hoursAgo(72),
      updatedAt: now,
    };
    const mod: User = {
      id: this.nextId('users'),
      name: 'Moderator',
      username: 'mod_tm',
      phone: '+99365123456',
      email: null,
      passwordHash: defaultPasswordHash,
      hasCustomPassword: true,
      avatar: null,
      role: 'moderator',
      plan: 'plus',
      isBlocked: false,
      blockReason: null,
      lastSeenAt: minsAgo(8),
      createdAt: hoursAgo(48),
      updatedAt: now,
    };
    const user1: User = {
      id: this.nextId('users'),
      name: 'Aylar',
      username: 'aylar',
      phone: '+99364123456',
      email: null,
      passwordHash: defaultPasswordHash,
      hasCustomPassword: true,
      avatar: null,
      role: 'user',
      plan: 'free',
      isBlocked: false,
      blockReason: null,
      lastSeenAt: minsAgo(2),
      createdAt: hoursAgo(36),
      updatedAt: now,
    };
    const user2: User = {
      id: this.nextId('users'),
      name: 'Merdan',
      username: 'merdan',
      phone: '+99363123456',
      email: null,
      passwordHash: defaultPasswordHash,
      hasCustomPassword: true,
      avatar: null,
      role: 'user',
      plan: 'free',
      isBlocked: false,
      blockReason: null,
      lastSeenAt: minsAgo(25),
      createdAt: hoursAgo(24),
      updatedAt: now,
    };
    this.users.push(admin, mod, user1, user2);

    // Privacy defaults
    for (const u of this.users) {
      this.privacySettings.push({
        userId: u.id,
        hideProfilePhoto: false,
        hideLastSeen: false,
        hideOnlineStatus: false,
        blockScreenshots: false,
        hideReadReceipts: false,
        anonymousMode: false,
        profileMusicUrl: null,
        showProfileMusic: false,
        hidePhoneNumber: false,
        hideStoriesFromNonContacts: false,
      });
    }

    // Subscriptions — give Admin best plan (Pro, 3650 days / 10 years!)
    this.subscriptions.push(
      {
        id: this.nextId('subscriptions'),
        userId: admin.id,
        planId: proPlan.id,
        startsAt: hoursAgo(72),
        endsAt: daysAhead(3650),
        status: 'active',
      },
      {
        id: this.nextId('subscriptions'),
        userId: mod.id,
        planId: plusPlan.id,
        startsAt: hoursAgo(24),
        endsAt: daysAhead(30),
        status: 'active',
      }
    );

    // Star balances
    this.starBalances.set(admin.id, 1000);
    this.starBalances.set(mod.id, 200);
    this.starBalances.set(user1.id, 100);
    this.starBalances.set(user2.id, 100);
    this.starTransactions.push({
      id: this.nextId('starTransactions'),
      userId: admin.id,
      amount: 1000,
      reason: 'Pro Plan Welcome Bonus',
      createdAt: hoursAgo(72),
    });

    // 3. Settings
    const seedSettings: Array<Omit<Setting, 'id' | 'updatedAt'>> = [
      {
        key: 'site_name',
        value: 'Family Messenger',
        enName: 'Family Messenger',
        ruName: 'Семейный Мессенджер',
        tkName: 'Maşgala Messenger',
        type: 'text',
      },
      { key: 'site_logo', value: null, enName: null, ruName: null, tkName: null, type: 'image' },
      { key: 'site_favicon', value: null, enName: null, ruName: null, tkName: null, type: 'image' },
      { key: 'contact_phone', value: '+99362240774', enName: null, ruName: null, tkName: null, type: 'text' },
      {
        key: 'contact_address',
        value: 'Ashgabat, Turkmenistan',
        enName: 'Ashgabat, Turkmenistan',
        ruName: 'Ашхабад, Туркменистан',
        tkName: 'Aşgabat, Türkmenistan',
        type: 'text',
      },
      { key: 'snow_mode', value: 'auto', enName: null, ruName: null, tkName: null, type: 'select' },
      { key: 'snow_intensity', value: 'medium', enName: null, ruName: null, tkName: null, type: 'select' },
      { key: 'author_name', value: 'mad808', enName: null, ruName: null, tkName: null, type: 'text' },
      { key: 'author_github', value: 'https://github.com/mad808', enName: null, ruName: null, tkName: null, type: 'text' },
    ];
    for (const s of seedSettings) {
      this.settings.push({ id: this.nextId('settings'), ...s, updatedAt: now });
    }

    // 4. Gifts
    const giftRows = [
      ['Heart', '❤️', 0],
      ['Rose', '🌹', 0],
      ['Kiss', '💋', 0],
      ['Coffee', '☕', 0],
      ['Pizza', '🍕', 0],
      ['Cake', '🎂', 5],
      ['Chocolate', '🍫', 5],
      ['Balloon', '🎈', 5],
      ['Party', '🎉', 10],
      ['Teddy Bear', '🧸', 10],
      ['Bouquet', '💐', 15],
      ['Fire', '🔥', 15],
      ['Rocket', '🚀', 25],
      ['Crown', '👑', 50],
      ['Trophy', '🏆', 50],
      ['Diamond', '💎', 100],
    ] as const;
    for (const [name, emoji, starCost] of giftRows) {
      this.gifts.push({ id: this.nextId('gifts'), name, emoji, starCost, isActive: true });
    }

    // 5. Contacts
    this.contacts.push(
      { id: this.nextId('contacts'), userId: admin.id, contactUserId: user1.id, nickname: 'Aylar (Family)', createdAt: hoursAgo(20) },
      { id: this.nextId('contacts'), userId: admin.id, contactUserId: user2.id, nickname: 'Merdan', createdAt: hoursAgo(18) },
      { id: this.nextId('contacts'), userId: admin.id, contactUserId: mod.id, nickname: 'Moderator', createdAt: hoursAgo(16) },
      { id: this.nextId('contacts'), userId: user1.id, contactUserId: admin.id, nickname: 'Eziz', createdAt: hoursAgo(20) },
      { id: this.nextId('contacts'), userId: user2.id, contactUserId: admin.id, nickname: 'Eziz', createdAt: hoursAgo(18) }
    );

    // 6. Conversations & Messages
    const conv1: Conversation = {
      id: this.nextId('conversations'),
      type: 'private',
      title: null,
      avatar: null,
      ownerId: admin.id,
      createdAt: hoursAgo(4),
      updatedAt: minsAgo(3),
    };
    const conv2: Conversation = {
      id: this.nextId('conversations'),
      type: 'group',
      title: 'Family Group 👨‍👩‍👧‍👦',
      avatar: null,
      ownerId: admin.id,
      createdAt: hoursAgo(10),
      updatedAt: minsAgo(12),
    };
    this.conversations.push(conv1, conv2);

    this.participants.push(
      { conversationId: conv1.id, userId: admin.id, role: 'owner', joinedAt: hoursAgo(4), lastReadMessageId: 0 },
      { conversationId: conv1.id, userId: user1.id, role: 'member', joinedAt: hoursAgo(4), lastReadMessageId: 0 },
      { conversationId: conv2.id, userId: admin.id, role: 'owner', joinedAt: hoursAgo(10), lastReadMessageId: 0 },
      { conversationId: conv2.id, userId: user1.id, role: 'member', joinedAt: hoursAgo(10), lastReadMessageId: 0 },
      { conversationId: conv2.id, userId: user2.id, role: 'member', joinedAt: hoursAgo(10), lastReadMessageId: 0 },
      { conversationId: conv2.id, userId: mod.id, role: 'admin', joinedAt: hoursAgo(10), lastReadMessageId: 0 }
    );

    const m1: Message = {
      id: this.nextId('messages'),
      conversationId: conv1.id,
      userId: user1.id,
      body: 'Salam! Welcome to Family Messenger ❄️✨',
      type: 'text',
      replyToId: null,
      isDeleted: false,
      createdAt: minsAgo(15),
      updatedAt: minsAgo(15),
    };
    const m2: Message = {
      id: this.nextId('messages'),
      conversationId: conv1.id,
      userId: admin.id,
      body: 'Salam Aylar! Real-time WebSocket chat, stories, reactions, and gifts are all live now 🚀',
      type: 'text',
      replyToId: m1.id,
      isDeleted: false,
      createdAt: minsAgo(3),
      updatedAt: minsAgo(3),
    };
    const m3: Message = {
      id: this.nextId('messages'),
      conversationId: conv2.id,
      userId: admin.id,
      body: 'Welcome everyone to our private Family Group! Share photos, GIFs, videos, and stories safely.',
      type: 'text',
      replyToId: null,
      isDeleted: false,
      createdAt: minsAgo(20),
      updatedAt: minsAgo(20),
    };
    const m4: Message = {
      id: this.nextId('messages'),
      conversationId: conv2.id,
      userId: user2.id,
      body: 'Loving the winter snow theme! ❄️☃️',
      type: 'text',
      replyToId: m3.id,
      isDeleted: false,
      createdAt: minsAgo(12),
      updatedAt: minsAgo(12),
    };
    this.messages.push(m1, m2, m3, m4);

    this.reactions.push(
      { id: this.nextId('reactions'), messageId: m1.id, userId: admin.id, emoji: '❤️', createdAt: minsAgo(10) },
      { id: this.nextId('reactions'), messageId: m3.id, userId: user1.id, emoji: '🔥', createdAt: minsAgo(14) },
      { id: this.nextId('reactions'), messageId: m3.id, userId: user2.id, emoji: '🎉', createdAt: minsAgo(13) }
    );

    // 7. Stories
    this.stories.push(
      {
        id: this.nextId('stories'),
        userId: admin.id,
        mediaPath: 'stories/winter-family-story.svg',
        type: 'image',
        caption: 'Winter Snow Season is live! (Nov 20 – Mar 10) ❄️',
        expiresAt: daysAhead(1),
        createdAt: hoursAgo(2),
      },
      {
        id: this.nextId('stories'),
        userId: user1.id,
        mediaPath: 'stories/welcome-gift-story.svg',
        type: 'image',
        caption: 'Try sending GIFs, videos, or star gifts in chat! 🎉',
        expiresAt: daysAhead(1),
        createdAt: hoursAgo(1),
      }
    );

    // 8. Notifications
    this.notifications.push({
      id: this.nextId('notifications'),
      userId: admin.id,
      title: 'Welcome to Family Messenger Pro',
      body: 'Your account has been upgraded to the Pro plan with 1,000 Stars and full admin controls.',
      readAt: null,
      createdAt: minsAgo(5),
    });

    // 9. FAQs
    this.faqs.push(
      {
        id: this.nextId('faqs'),
        questionEn: 'How can I sign in?',
        questionTk: 'Nädip ulgama girip bilerin?',
        questionRu: 'Как войти в систему?',
        answerEn: 'You can sign in either with your phone number & password, or via one-time OTP verification protected by captcha.',
        answerTk: 'Telefon belgiňiz we parolyňyz bilen ýa-da kapça bilen goralan bir gezeklik OTP kody arkaly girip bilersiňiz.',
        answerRu: 'Вы можете войти с помощью номера телефона и пароля либо через одноразовый OTP-код, защищённый капчей.',
        isActive: true,
        createdAt: hoursAgo(24),
      },
      {
        id: this.nextId('faqs'),
        questionEn: 'How does the seasonal snow effect work?',
        questionTk: 'Möwsümleýin gar effekti nähili işleýär?',
        questionRu: 'Как работает сезонный эффект снега?',
        answerEn: 'In Auto mode, snowfall runs automatically from November 20 through March 10. Admins can force it on or off anytime in Settings.',
        answerTk: 'Awto tertipde gar 20-nji noýabrdan 10-njy marta çenli awtomatiki ýagýar. Adminler Sazlamalardan ony islendik wagt açyp ýa-da ýapyp biler.',
        answerRu: 'В автоматическом режиме снег идёт с 20 ноября по 10 марта. Администратор может включить или выключить его в настройках.',
        isActive: true,
        createdAt: hoursAgo(24),
      }
    );
  }

  // Helper queries
  getSetting(key: string): Setting | undefined {
    return this.settings.find((s) => s.key === key);
  }

  getSettingValue(key: string, fallback = ''): string {
    return this.getSetting(key)?.value ?? fallback;
  }

  getSiteName(locale: 'en' | 'tk' | 'ru'): string {
    const s = this.getSetting('site_name');
    if (!s) return 'Family Messenger';
    if (locale === 'ru' && s.ruName) return s.ruName;
    if (locale === 'tk' && s.tkName) return s.tkName;
    if (locale === 'en' && s.enName) return s.enName;
    return s.value || 'Family Messenger';
  }

  getUserById(id: number): User | undefined {
    return this.users.find((u) => u.id === id);
  }

  getUserByPhone(phone: string): User | undefined {
    return this.users.find((u) => u.phone === phone);
  }

  getPrivacy(userId: number): UserPrivacySetting {
    let p = this.privacySettings.find((x) => x.userId === userId);
    if (!p) {
      p = {
        userId,
        hideProfilePhoto: false,
        hideLastSeen: false,
        hideOnlineStatus: false,
        blockScreenshots: false,
        hideReadReceipts: false,
        anonymousMode: false,
        profileMusicUrl: null,
        showProfileMusic: false,
        hidePhoneNumber: false,
        hideStoriesFromNonContacts: false,
      };
      this.privacySettings.push(p);
    }
    return p;
  }

  getActiveSubscription(userId: number): (Subscription & { plan: Plan }) | null {
    const now = Date.now();
    const sub = [...this.subscriptions]
      .reverse()
      .find((s) => s.userId === userId && s.status === 'active' && (!s.endsAt || s.endsAt.getTime() > now));
    if (!sub) return null;
    const plan = this.plans.find((p) => p.id === sub.planId);
    if (!plan) return null;
    return { ...sub, plan };
  }

  getUserPlan(userId: number): Plan {
    const sub = this.getActiveSubscription(userId);
    if (sub) return sub.plan;
    const user = this.getUserById(userId);
    return this.plans.find((p) => p.slug === (user?.plan || 'free')) || this.plans[0];
  }

  getStarBalance(userId: number): number {
    return this.starBalances.get(userId) ?? 0;
  }

  areContacts(userA: number, userB: number): boolean {
    return this.contacts.some(
      (c) => (c.userId === userA && c.contactUserId === userB) || (c.userId === userB && c.contactUserId === userA)
    );
  }

  isBlockedBetween(a: number, b: number): boolean {
    return this.blockedUsers.some(
      (x) => (x.blockerId === a && x.blockedId === b) || (x.blockerId === b && x.blockedId === a)
    );
  }

  isBlockedBy(blockerId: number, blockedId: number): boolean {
    return this.blockedUsers.some((x) => x.blockerId === blockerId && x.blockedId === blockedId);
  }

  isParticipant(conversationId: number, userId: number): boolean {
    return this.participants.some((p) => p.conversationId === conversationId && p.userId === userId);
  }

  getConversationParticipants(conversationId: number): User[] {
    const uids = this.participants.filter((p) => p.conversationId === conversationId).map((p) => p.userId);
    return uids.map((id) => this.getUserById(id)).filter((u): u is User => Boolean(u));
  }
}

export const store = new InMemoryStore();
