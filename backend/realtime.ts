import type { WebSocket } from 'ws';
import { store } from './store.js';

class RealtimeHub {
  private sockets = new Map<number, Set<WebSocket>>();

  register(userId: number, ws: WebSocket): void {
    let set = this.sockets.get(userId);
    const wasOffline = !set || set.size === 0;
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(ws);

    const user = store.getUserById(userId);
    if (user) {
      user.lastSeenAt = new Date();
    }

    if (wasOffline) {
      this.broadcastPresence(userId, true);
    }
  }

  unregister(userId: number, ws: WebSocket): void {
    const set = this.sockets.get(userId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) {
      this.sockets.delete(userId);
      const user = store.getUserById(userId);
      if (user) {
        user.lastSeenAt = new Date();
      }
      this.broadcastPresence(userId, false);
    }
  }

  isOnline(userId: number): boolean {
    const privacy = store.getPrivacy(userId);
    if (privacy.hideOnlineStatus) return false;
    const set = this.sockets.get(userId);
    return Boolean(set && set.size > 0);
  }

  sendToUser(userId: number, event: string, data: unknown): void {
    const set = this.sockets.get(userId);
    if (!set || set.size === 0) return;
    const payload = JSON.stringify({ event, data });
    for (const ws of set) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  }

  broadcastToConversation(
    conversationId: number,
    event: string,
    buildData: (recipientId: number) => unknown,
    excludeUserId?: number
  ): void {
    const participants = store.participants.filter((p) => p.conversationId === conversationId);
    for (const p of participants) {
      if (excludeUserId !== undefined && p.userId === excludeUserId) continue;
      this.sendToUser(p.userId, event, buildData(p.userId));
    }
  }

  private broadcastPresence(userId: number, online: boolean): void {
    const privacy = store.getPrivacy(userId);
    if (privacy.hideOnlineStatus) return;

    const myConvs = store.participants
      .filter((p) => p.userId === userId)
      .map((p) => p.conversationId);

    const notified = new Set<number>();
    for (const convId of myConvs) {
      for (const p of store.participants) {
        if (p.conversationId === convId && p.userId !== userId && !notified.has(p.userId)) {
          notified.add(p.userId);
          this.sendToUser(p.userId, 'presence', {
            userId,
            online,
            lastSeenAt: privacy.hideLastSeen ? null : new Date().toISOString(),
          });
        }
      }
    }
  }
}

export const realtime = new RealtimeHub();
