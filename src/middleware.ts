import type { NextFunction, Request, Response } from 'express';
import { store } from './store.js';
import { verifyCsrfToken } from './security.js';
import { populateLocals, setFlash } from './helpers.js';
import type { LocaleCode } from './types.js';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    locale?: LocaleCode;
    csrfToken?: string;
    captchaAnswer?: string;
    captchaExpiresAt?: number;
    otpPhone?: string;
    pendingName?: string;
    loginOtpPhone?: string;
    resetPhone?: string;
    flash?: {
      success?: string;
      error?: string;
      status?: string;
      errors?: string[];
      old?: Record<string, string>;
      tab?: string;
    };
  }
}

export function attachLocals(req: Request, res: Response, next: NextFunction): void {
  populateLocals(req, res);
  next();
}

export function requireCsrf(req: Request, res: Response, next: NextFunction): void {
  if (!verifyCsrfToken(req)) {
    if (req.headers.accept?.includes('application/json') || req.xhr) {
      res.status(419).json({ error: 'Invalid or expired security token. Please refresh the page.' });
      return;
    }
    setFlash(req, 'error', 'Security token expired. Please try again.');
    res.redirect(req.get('referer') || '/');
    return;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const userId = req.session?.userId;
  const user = userId ? store.getUserById(userId) : undefined;
  if (!user) {
    if (req.headers.accept?.includes('application/json') || req.xhr) {
      res.status(401).json({ error: 'Unauthenticated.' });
      return;
    }
    res.redirect('/login');
    return;
  }
  if (user.isBlocked) {
    req.session.userId = undefined;
    setFlash(req, 'error', 'Your account has been blocked.');
    res.redirect('/login');
    return;
  }
  next();
}

export function requireGuest(req: Request, res: Response, next: NextFunction): void {
  const userId = req.session?.userId;
  const user = userId ? store.getUserById(userId) : undefined;
  if (user && !user.isBlocked) {
    res.redirect('/');
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = req.session?.userId ? store.getUserById(req.session.userId) : undefined;
  if (!user || (user.role !== 'admin' && user.role !== 'moderator')) {
    res.status(403).render('errors/403', { title: '403 Forbidden' });
    return;
  }
  next();
}

export function requireStrictAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = req.session?.userId ? store.getUserById(req.session.userId) : undefined;
  if (!user || user.role !== 'admin') {
    setFlash(req, 'error', 'Only full administrators can perform this action.');
    res.redirect('/admin/dashboard');
    return;
  }
  next();
}
