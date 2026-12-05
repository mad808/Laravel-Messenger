export type UserRole = 'user' | 'moderator' | 'admin';
export type PlanSlug = 'free' | 'plus' | 'pro';
export type LocaleCode = 'en' | 'tk' | 'ru';

export interface User {
  id: number;
  name: string;
  username: string | null;
  phone: string;
  email: string | null;
  bio?: string | null;
  verified?: boolean;
  customMaxFileMb?: number | null;
  passwordHash: string;
  hasCustomPassword: boolean;
  avatar: string | null;
  role: UserRole;
  plan: PlanSlug;
  isBlocked: boolean;
  blockReason: string | null;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserPrivacySetting {
  userId: number;
  hideProfilePhoto: boolean;
  hideLastSeen: boolean;
  hideOnlineStatus: boolean;
  blockScreenshots: boolean;
  hideReadReceipts: boolean;
  anonymousMode: boolean;
  profileMusicUrl: string | null;
  profileMusicTitle?: string | null;
  profileMusicArtist?: string | null;
  showProfileMusic: boolean;
  hidePhoneNumber: boolean;
  hideStoriesFromNonContacts: boolean;
}

export interface Plan {
  id: number;
  name: string;
  slug: PlanSlug;
  price: number;
  durationDays: number;
  features: string[];
  acceptsCrypto: boolean;
  bep20WalletAddress: string | null;
  maxFileSizeMb: number;
  maxStoryDurationSec: number;
  canHideProfile: boolean;
  canBlockScreenshots: boolean;
  hasAnonymousMode: boolean;
  canSetProfileMusic: boolean;
}

export interface Subscription {
  id: number;
  userId: number;
  planId: number;
  startsAt: Date;
  endsAt: Date | null;
  status: 'active' | 'expired' | 'cancelled';
}

export interface CryptoPayment {
  id: number;
  userId: number;
  planId: number;
  txHash: string;
  network: string;
  currency: string;
  amount: number;
  walletAddress: string;
  status: 'pending' | 'completed' | 'failed';
  paidAt: Date | null;
  createdAt: Date;
}

export interface Setting {
  id: number;
  key: string;
  value: string | null;
  enName: string | null;
  ruName: string | null;
  tkName: string | null;
  type: 'text' | 'image' | 'select';
  updatedAt: Date;
}

export interface ConversationParticipant {
  conversationId: number;
  userId: number;
  role: 'owner' | 'admin' | 'member';
  joinedAt: Date;
  lastReadMessageId: number;
}

export interface Conversation {
  id: number;
  type: 'private' | 'group' | 'channel';
  title: string | null;
  description?: string | null;
  avatar: string | null;
  ownerId: number;
  streakCount?: number;
  streakBest?: number;
  streakLastDate?: string | null;
  streakOpenedBy?: number[];
  createdAt: Date;
  updatedAt: Date;
}

export interface MessageAttachment {
  id: number;
  messageId: number;
  filePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

export interface MessageReaction {
  id: number;
  messageId: number;
  userId: number;
  emoji: string;
  createdAt: Date;
}

export interface Message {
  id: number;
  conversationId: number;
  userId: number;
  body: string | null;
  type: 'text' | 'photo' | 'video' | 'audio' | 'gif' | 'file';
  replyToId: number | null;
  isDeleted: boolean;
  editedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Gift {
  id: number;
  name: string;
  emoji: string;
  starCost: number;
  isActive: boolean;
}

export interface GiftTransaction {
  id: number;
  senderId: number;
  receiverId: number | null;
  conversationId: number;
  messageId: number;
  giftId: number;
  starsSpent: number;
  createdAt: Date;
}

export interface Story {
  id: number;
  userId: number;
  mediaPath: string;
  type: 'image' | 'video' | 'gif' | 'file';
  fileName?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  caption: string | null;
  isArchived?: boolean;
  likesUserIds?: number[];
  expiresAt: Date;
  createdAt: Date;
}

export interface StoryView {
  id: number;
  storyId: number;
  viewerId: number;
  viewedAt: Date;
}

export interface VideoPost {
  id: number;
  userId: number;
  title: string;
  description: string | null;
  category: 'Film' | 'Reels' | 'Family' | 'Music' | 'Travel' | 'Documents';
  mediaPath: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  attachmentPath?: string | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  posterTheme?: string;
  mimeType: string;
  durationSec: number;
  viewsCount: number;
  likesUserIds: number[];
  createdAt: Date;
}

export interface VideoComment {
  id: number;
  videoId: number;
  userId: number;
  body: string;
  createdAt: Date;
}

export interface ApiToken {
  token: string;
  userId: number;
  deviceName: string;
  createdAt: Date;
  lastUsedAt: Date;
}

export interface Contact {
  id: number;
  userId: number;
  contactUserId: number;
  nickname: string | null;
  createdAt: Date;
}

export interface BlockedUser {
  id: number;
  blockerId: number;
  blockedId: number;
  createdAt: Date;
}

export interface OtpCode {
  id: number;
  phone: string;
  codeHash: string;
  type: 'register' | 'login' | 'reset_password';
  requestIp: string;
  attempts: number;
  usedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface OtpGatewayMessage {
  id: number;
  phone: string;
  message: string;
  type: string;
  status: 0 | 1 | 2 | 3; // 0 queued, 1 processing, 2 sent, 3 failed
  retryCount: number;
  errorMessage: string | null;
  createdAt: Date;
}

export interface NotificationItem {
  id: number;
  userId: number;
  title: string;
  body: string;
  readAt: Date | null;
  createdAt: Date;
}

export interface Faq {
  id: number;
  questionEn: string;
  questionTk: string;
  questionRu: string;
  answerEn: string;
  answerTk: string;
  answerRu: string;
  isActive: boolean;
  createdAt: Date;
}

export interface StarTransaction {
  id: number;
  userId: number;
  amount: number;
  reason: string;
  createdAt: Date;
}
