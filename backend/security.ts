import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export function normalizePhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 8) return '+993' + digits;
  if (digits.length === 11 && digits.startsWith('993')) return '+' + digits;
  return '+' + digits;
}

export function isValidTmPhone(phone: string): boolean {
  return /^\+993(6[0-5]|71)\d{6}$/.test(phone);
}

export function escapeHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function linkifySafe(text: unknown): string {
  const escaped = escapeHtml(text);
  return escaped.replace(/https?:\/\/[^\s<]+/gi, (match) => {
    let url = match;
    let trail = '';
    while (url.length > 0 && '.,;:!?)'.includes(url[url.length - 1])) {
      trail = url[url.length - 1] + trail;
      url = url.slice(0, -1);
    }
    if (!url) return match;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>${trail}`;
  });
}

export function maskPhone(phone: string): string {
  const s = String(phone || '');
  if (s.length <= 6) return s;
  return s.slice(0, 4) + '*'.repeat(Math.max(2, s.length - 6)) + s.slice(-2);
}

export function generateCaptcha(): { svg: string; answer: string } {
  const a = crypto.randomInt(2, 16);
  const b = crypto.randomInt(1, 12);
  const useSub = crypto.randomInt(0, 2) === 1 && a > b;
  const op = useSub ? '-' : '+';
  const ans = useSub ? a - b : a + b;
  const expr = `${a} ${op} ${b} = ?`;

  const x1 = crypto.randomInt(8, 35);
  const y1 = crypto.randomInt(8, 36);
  const x2 = crypto.randomInt(95, 138);
  const y2 = crypto.randomInt(6, 38);
  const hue = crypto.randomInt(195, 245);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="44" viewBox="0 0 150 44" role="img" aria-label="Captcha">
  <rect width="150" height="44" rx="10" fill="hsl(${hue}, 38%, 95%)"/>
  <path d="M ${x1} ${y1} Q 75 ${crypto.randomInt(4, 40)} ${x2} ${y2}" stroke="hsl(${hue}, 55%, 65%)" stroke-width="1.8" fill="none"/>
  <path d="M 10 ${crypto.randomInt(12, 36)} Q 80 ${crypto.randomInt(5, 38)} 142 ${crypto.randomInt(10, 34)}" stroke="hsl(${(hue + 50) % 360}, 45%, 70%)" stroke-width="1.3" fill="none"/>
  <circle cx="${crypto.randomInt(15, 135)}" cy="${crypto.randomInt(8, 36)}" r="2" fill="hsl(${hue}, 50%, 60%)"/>
  <circle cx="${crypto.randomInt(15, 135)}" cy="${crypto.randomInt(8, 36)}" r="1.5" fill="hsl(${hue}, 50%, 55%)"/>
  <text x="75" y="29" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="19" font-weight="800" letter-spacing="2" fill="hsl(${hue}, 65%, 28%)" transform="rotate(${crypto.randomInt(-3, 4)} 75 22)">${expr}</text>
</svg>`;

  return { svg, answer: String(ans) };
}

interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

export function checkRateLimit(key: string, maxAttempts: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxAttempts) {
    return false;
  }
  bucket.count++;
  return true;
}

export function clearRateLimit(key: string): void {
  rateBuckets.delete(key);
}

export function ensureCsrfToken(req: Request): string {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

export function verifyCsrfToken(req: Request): boolean {
  const expected = req.session?.csrfToken;
  if (!expected) return false;

  const clean = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    if (!t || t === 'undefined' || t === 'null') return undefined;
    return t;
  };

  const provided =
    clean(req.headers['x-csrf-token']) ||
    clean(req.body?._csrf) ||
    clean(req.query?._csrf);

  if (!provided || provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(self), camera=(self)');
  next();
}

export function isAppDevMode(): boolean {
  const env = (process.env.APP_ENV || process.env.NODE_ENV || 'local').toLowerCase();
  return env === 'local' || env === 'development';
}

export function isSnowSeasonNow(date = new Date()): boolean {
  const month = date.getMonth() + 1; // 1..12
  const day = date.getDate(); // 1..31
  if (month === 11 && day >= 20) return true;
  if (month === 12 || month === 1 || month === 2) return true;
  if (month === 3 && day <= 10) return true;
  return false;
}

export function diffForHumans(date: Date | string, t: (k: string) => string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return d.toLocaleDateString();
}

export function timeRemaining(expiresAt: Date | string): string {
  const d = typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt;
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return '0m';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h`;
}

export function formatShortTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toTimeString().slice(0, 5);
}

export function formatListTime(date: Date | string, t: (k: string) => string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return formatShortTime(d);

  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === y.getFullYear() &&
    d.getMonth() === y.getMonth() &&
    d.getDate() === y.getDate();
  if (isYesterday) return t('Yesterday');

  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
}

export function formatDayLabel(date: Date | string, t: (k: string) => string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return t('Today');

  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === y.getFullYear() &&
    d.getMonth() === y.getMonth() &&
    d.getDate() === y.getDate();
  if (isYesterday) return t('Yesterday');

  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'long', year: 'numeric' });
}
