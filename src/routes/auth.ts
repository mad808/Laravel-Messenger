import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { store } from '../store.js';
import {
  checkRateLimit,
  clearRateLimit,
  generateCaptcha,
  isAppDevMode,
  isValidTmPhone,
  normalizePhone,
} from '../security.js';
import { setFlash } from '../helpers.js';
import { requireAuth, requireCsrf, requireGuest } from '../middleware.js';

export const authRouter = Router();

function verifyAndConsumeCaptcha(req: import('express').Request): boolean {
  const input = String(req.body?.captcha || '').trim();
  const expected = req.session.captchaAnswer;
  const expiresAt = req.session.captchaExpiresAt || 0;
  // Always invalidate after one check to prevent replay attacks
  req.session.captchaAnswer = undefined;
  req.session.captchaExpiresAt = undefined;

  if (!expected || Date.now() > expiresAt || !input) return false;
  return input === expected;
}

function issueOtp(phone: string, type: 'register' | 'login' | 'reset_password', ip: string): { devCode?: string } {
  const devMode = isAppDevMode();
  const plainCode = devMode ? '111111' : String(crypto.randomInt(100000, 999999));
  const codeHash = bcrypt.hashSync(plainCode, 8);
  const now = new Date();

  store.otpCodes.push({
    id: store.nextId('otpCodes'),
    phone,
    codeHash,
    type,
    requestIp: ip,
    attempts: 0,
    usedAt: null,
    expiresAt: new Date(now.getTime() + 10 * 60_000),
    createdAt: now,
  });

  store.otpGatewayMessages.unshift({
    id: store.nextId('otpGatewayMessages'),
    phone,
    message: `Messenger verification code: ${devMode ? '****** (dev)' : '******'}`,
    type,
    status: 2,
    retryCount: 0,
    errorMessage: null,
    createdAt: now,
  });

  return devMode ? { devCode: plainCode } : {};
}

// SVG Captcha image
authRouter.get('/captcha.svg', (req, res) => {
  const { svg, answer } = generateCaptcha();
  req.session.captchaAnswer = answer;
  req.session.captchaExpiresAt = Date.now() + 5 * 60_000;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.send(svg);
});

// Login page (Password + OTP modes)
authRouter.get('/login', requireGuest, (req, res) => {
  const tab = req.query.tab === 'otp' || res.locals.flash?.tab === 'otp' ? 'otp' : 'password';
  res.render('auth/login', {
    title: res.locals.__('Login'),
    tab,
    old: res.locals.flash?.old || {},
  });
});

// Way 1: Password Login
authRouter.post('/login', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const rawPhone = String(req.body?.phone || '');
  const phone = normalizePhone(rawPhone);
  const password = String(req.body?.password || '');

  if (!verifyAndConsumeCaptcha(req)) {
    req.session.flash = { error: __('Invalid captcha answer. Please try again.'), old: { phone: rawPhone }, tab: 'password' };
    return res.redirect('/login');
  }

  if (!isValidTmPhone(phone) || !password) {
    req.session.flash = { error: __('Telefon belgisi ýa-da parol nädogry.'), old: { phone: rawPhone }, tab: 'password' };
    return res.redirect('/login');
  }

  const rlKey = `login:${phone}:${req.ip}`;
  if (!checkRateLimit(rlKey, 5, 60_000)) {
    req.session.flash = { error: __('Gaty köp synanyşyk edildi. Garaşyň.'), old: { phone: rawPhone }, tab: 'password' };
    return res.redirect('/login');
  }

  const user = store.getUserByPhone(phone);
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
    req.session.flash = { error: __('Telefon belgisi ýa-da parol nädogry.'), old: { phone: rawPhone }, tab: 'password' };
    return res.redirect('/login');
  }

  if (user.isBlocked) {
    req.session.flash = { error: __('Hasabyňyz petiklenen.'), old: { phone: rawPhone }, tab: 'password' };
    return res.redirect('/login');
  }

  clearRateLimit(rlKey);
  req.session.regenerate((err) => {
    if (err) {
      return res.redirect('/login');
    }
    req.session.userId = user.id;
    user.lastSeenAt = new Date();
    setFlash(req, 'success', __('Welcome back to ASTORE Messenger'));
    res.redirect('/');
  });
});

// Way 2: OTP Login (Send OTP)
authRouter.post('/login/otp/send', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const rawPhone = String(req.body?.phone || '');
  const phone = normalizePhone(rawPhone);

  if (!verifyAndConsumeCaptcha(req)) {
    req.session.flash = { error: __('Invalid captcha answer. Please try again.'), old: { phone: rawPhone }, tab: 'otp' };
    return res.redirect('/login?tab=otp');
  }

  if (!isValidTmPhone(phone)) {
    req.session.flash = { error: __('Invalid phone number format (+993 XX XXXXXX).'), old: { phone: rawPhone }, tab: 'otp' };
    return res.redirect('/login?tab=otp');
  }

  const rlKey = `login-otp:${req.ip}:${phone}`;
  if (!checkRateLimit(rlKey, 4, 300_000)) {
    req.session.flash = { error: __('Too many OTP attempts. Please wait a few minutes.'), old: { phone: rawPhone }, tab: 'otp' };
    return res.redirect('/login?tab=otp');
  }

  const user = store.getUserByPhone(phone);
  if (!user) {
    req.session.flash = { error: __('No account found with this phone number. Please register first.'), old: { phone: rawPhone }, tab: 'otp' };
    return res.redirect('/login?tab=otp');
  }
  if (user.isBlocked) {
    req.session.flash = { error: __('Your account has been blocked.'), old: { phone: rawPhone }, tab: 'otp' };
    return res.redirect('/login?tab=otp');
  }

  req.session.loginOtpPhone = phone;
  const { devCode } = issueOtp(phone, 'login', req.ip || '127.0.0.1');
  setFlash(req, 'success', devCode ? `DEV OTP CODE: ${devCode}` : __('Verification code sent.'));
  res.redirect('/login/otp/verify');
});

authRouter.get('/login/otp/verify', requireGuest, (req, res) => {
  if (!req.session.loginOtpPhone) return res.redirect('/login?tab=otp');
  res.render('auth/verify-login-otp', {
    title: res.locals.__('OTP Login'),
    phone: req.session.loginOtpPhone,
  });
});

authRouter.post('/login/otp/verify', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const phone = req.session.loginOtpPhone;
  if (!phone) return res.redirect('/login?tab=otp');

  const code = String(req.body?.code || '').trim();
  const newPassword = String(req.body?.password || '');
  const confirmPassword = String(req.body?.password_confirmation || '');

  if (code.length !== 6) {
    setFlash(req, 'error', __('Please enter a valid 6-digit code.'));
    return res.redirect('/login/otp/verify');
  }

  if (newPassword && (newPassword.length < 6 || newPassword !== confirmPassword)) {
    setFlash(req, 'error', __('Password must be at least 6 characters and match confirmation.'));
    return res.redirect('/login/otp/verify');
  }

  const otp = [...store.otpCodes]
    .reverse()
    .find((o) => o.phone === phone && o.type === 'login' && !o.usedAt && o.expiresAt.getTime() > Date.now());

  if (!otp || otp.attempts >= 5) {
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/login/otp/verify');
  }

  const isValid = bcrypt.compareSync(code, otp.codeHash) || (isAppDevMode() && code === '111111');
  if (!isValid) {
    otp.attempts++;
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/login/otp/verify');
  }

  otp.usedAt = new Date();
  const user = store.getUserByPhone(phone);
  if (!user || user.isBlocked) {
    setFlash(req, 'error', __('Account unavailable.'));
    return res.redirect('/login');
  }

  if (newPassword) {
    user.passwordHash = bcrypt.hashSync(newPassword, 10);
    user.hasCustomPassword = true;
    user.updatedAt = new Date();
  }

  req.session.loginOtpPhone = undefined;
  req.session.regenerate(() => {
    req.session.userId = user.id;
    user.lastSeenAt = new Date();
    setFlash(req, 'success', newPassword ? __('Logged in and password saved!') : __('Logged in successfully!'));
    res.redirect('/');
  });
});

// Registration
authRouter.get('/register', requireGuest, (_req, res) => {
  res.render('auth/register', {
    title: res.locals.__('Register'),
    old: res.locals.flash?.old || {},
  });
});

authRouter.post('/register/send-otp', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const rawPhone = String(req.body?.phone || '');
  const phone = normalizePhone(rawPhone);
  const name = String(req.body?.name || '').replace(/<[^>]*>/g, '').trim().slice(0, 50);

  if (!verifyAndConsumeCaptcha(req)) {
    req.session.flash = { error: __('Invalid captcha answer. Please try again.'), old: { phone: rawPhone, name } };
    return res.redirect('/register');
  }

  if (!name || !isValidTmPhone(phone)) {
    req.session.flash = { error: __('Please enter a valid name and +993 phone number.'), old: { phone: rawPhone, name } };
    return res.redirect('/register');
  }

  if (store.getUserByPhone(phone)) {
    req.session.flash = { error: __('This phone number is already registered.'), old: { phone: rawPhone, name } };
    return res.redirect('/register');
  }

  if (!checkRateLimit(`reg-otp:${req.ip}`, 5, 300_000)) {
    req.session.flash = { error: __('Too many attempts. Please wait 5 minutes.'), old: { phone: rawPhone, name } };
    return res.redirect('/register');
  }

  req.session.pendingName = name;
  req.session.otpPhone = phone;
  const { devCode } = issueOtp(phone, 'register', req.ip || '127.0.0.1');
  setFlash(req, 'success', devCode ? `DEV OTP CODE: ${devCode}` : __('Verification code sent.'));
  res.redirect('/register/verify');
});

authRouter.get('/register/verify', requireGuest, (req, res) => {
  if (!req.session.otpPhone) return res.redirect('/register');
  res.render('auth/verify-otp', {
    title: res.locals.__('Verify Code'),
    phone: req.session.otpPhone,
  });
});

authRouter.post('/register/verify', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const phone = req.session.otpPhone;
  if (!phone) return res.redirect('/register');

  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || '');
  const confirm = String(req.body?.password_confirmation || '');

  if (code.length !== 6 || password.length < 6 || password !== confirm) {
    setFlash(req, 'error', __('Check your 6-digit code and password (min 6 characters, must match).'));
    return res.redirect('/register/verify');
  }

  const otp = [...store.otpCodes]
    .reverse()
    .find((o) => o.phone === phone && o.type === 'register' && !o.usedAt && o.expiresAt.getTime() > Date.now());

  if (!otp || otp.attempts >= 5) {
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/register/verify');
  }

  const isValid = bcrypt.compareSync(code, otp.codeHash) || (isAppDevMode() && code === '111111');
  if (!isValid) {
    otp.attempts++;
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/register/verify');
  }

  otp.usedAt = new Date();
  const now = new Date();
  const userId = store.nextId('users');
  const newUser = {
    id: userId,
    name: req.session.pendingName || 'User',
    username: null,
    phone,
    email: null,
    passwordHash: bcrypt.hashSync(password, 10),
    hasCustomPassword: true,
    avatar: null,
    role: 'user' as const,
    plan: 'free' as const,
    isBlocked: false,
    blockReason: null,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(newUser);
  store.getPrivacy(userId);
  store.starBalances.set(userId, 50);

  req.session.otpPhone = undefined;
  req.session.pendingName = undefined;

  req.session.regenerate(() => {
    req.session.userId = newUser.id;
    setFlash(req, 'success', __('Welcome! Your account is ready.'));
    res.redirect('/');
  });
});

// Forgot / Reset Password
authRouter.get('/password/reset', requireGuest, (_req, res) => {
  res.render('auth/forgot-password', {
    title: res.locals.__('Forgot Password?'),
    old: res.locals.flash?.old || {},
  });
});

authRouter.post('/password/reset/send-otp', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const rawPhone = String(req.body?.phone || '');
  const phone = normalizePhone(rawPhone);

  if (!verifyAndConsumeCaptcha(req)) {
    req.session.flash = { error: __('Invalid captcha answer. Please try again.'), old: { phone: rawPhone } };
    return res.redirect('/password/reset');
  }

  if (!isValidTmPhone(phone) || !store.getUserByPhone(phone)) {
    req.session.flash = { error: __('Account with this phone number not found.'), old: { phone: rawPhone } };
    return res.redirect('/password/reset');
  }

  if (!checkRateLimit(`reset-otp:${phone}`, 3, 300_000)) {
    req.session.flash = { error: __('Too many attempts. Please wait.'), old: { phone: rawPhone } };
    return res.redirect('/password/reset');
  }

  req.session.resetPhone = phone;
  const { devCode } = issueOtp(phone, 'reset_password', req.ip || '127.0.0.1');
  setFlash(req, 'success', devCode ? `DEV OTP CODE: ${devCode}` : __('Verification code sent.'));
  res.redirect('/password/reset/verify');
});

authRouter.get('/password/reset/verify', requireGuest, (req, res) => {
  if (!req.session.resetPhone) return res.redirect('/password/reset');
  res.render('auth/reset-password', {
    title: res.locals.__('Reset Password'),
    phone: req.session.resetPhone,
  });
});

authRouter.post('/password/reset/verify', requireGuest, requireCsrf, (req, res) => {
  const __ = res.locals.__;
  const phone = req.session.resetPhone;
  if (!phone) return res.redirect('/password/reset');

  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || '');
  const confirm = String(req.body?.password_confirmation || '');

  if (code.length !== 6 || password.length < 6 || password !== confirm) {
    setFlash(req, 'error', __('Check your 6-digit code and password (min 6 characters, must match).'));
    return res.redirect('/password/reset/verify');
  }

  const otp = [...store.otpCodes]
    .reverse()
    .find((o) => o.phone === phone && o.type === 'reset_password' && !o.usedAt && o.expiresAt.getTime() > Date.now());

  if (!otp || otp.attempts >= 5) {
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/password/reset/verify');
  }

  const isValid = bcrypt.compareSync(code, otp.codeHash) || (isAppDevMode() && code === '111111');
  if (!isValid) {
    otp.attempts++;
    setFlash(req, 'error', __('Code is invalid or expired.'));
    return res.redirect('/password/reset/verify');
  }

  otp.usedAt = new Date();
  const user = store.getUserByPhone(phone);
  if (user) {
    user.passwordHash = bcrypt.hashSync(password, 10);
    user.hasCustomPassword = true;
    user.updatedAt = new Date();
  }

  req.session.resetPhone = undefined;
  setFlash(req, 'success', __('Password updated successfully. You can now log in.'));
  res.redirect('/login');
});

// Logout
authRouter.post('/logout', requireAuth, requireCsrf, (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});
