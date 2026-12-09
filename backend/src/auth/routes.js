import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { User } from '../db/models/index.js';
import { asyncH, HttpError } from '../util/errors.js';
import { audit } from '../services/audit.js';
import { hashPassword, verifyPassword } from './crypto.js';
import { authenticate } from './middleware.js';
import { issueRefresh, revokeRefresh, rotateRefresh, signAccess, signScoped } from './tokens.js';

const router = Router();
const COOKIE = 'cc2_rt';
const cookieOpts = () => ({
  httpOnly: true, sameSite: 'strict', secure: env.cookieSecure,
  path: '/api/v1/auth', maxAge: env.refreshTtlDays * 86400_000,
});

const credSchema = z.object({
  username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_.-]+$/),
  password: z.string().min(10).max(200),
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.username || '').toLowerCase()}`,
  skipSuccessfulRequests: true,
  message: { error: 'Too many failed attempts, try again later' },
});

const publicUser = (u) => ({ id: String(u._id), username: u.username, role: u.role });

async function startSession(req, res, user) {
  user.lastLoginAt = new Date();
  await user.save();
  const refresh = await issueRefresh(user, { userAgent: req.headers['user-agent'], ip: req.ip });
  res.cookie(COOKIE, refresh, cookieOpts());
  return { accessToken: signAccess(user), expiresIn: env.accessTtlSec, user: publicUser(user) };
}

router.get('/status', asyncH(async (_req, res) => {
  res.json({ setupRequired: (await User.estimatedDocumentCount()) === 0 });
}));

router.post('/setup', loginLimiter, asyncH(async (req, res) => {
  if ((await User.estimatedDocumentCount()) > 0) throw new HttpError(403, 'Setup already completed');
  const { username, password } = credSchema.parse(req.body);
  const user = await User.create({ username, passwordHash: await hashPassword(password), role: 'admin' });
  req.user = { id: String(user._id), username: user.username };
  await audit(req, 'auth.setup', username);
  res.status(201).json(await startSession(req, res, user));
}));

router.post('/login', loginLimiter, asyncH(async (req, res) => {
  const { username, password } = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const user = await User.findOne({ username: username.toLowerCase() });
  // always run a hash comparison to keep timing similar for unknown users
  const ok = user ? await verifyPassword(password, user.passwordHash)
    : await verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
  if (!user || !ok || user.disabled) {
    await audit({ ...req, user: { username } }, 'auth.login_failed', username);
    throw new HttpError(401, 'Invalid username or password');
  }
  req.user = { id: String(user._id), username: user.username };
  await audit(req, 'auth.login', user.username);
  res.json(await startSession(req, res, user));
}));

router.post('/refresh', asyncH(async (req, res) => {
  const raw = req.cookies?.[COOKIE];
  if (!raw) throw new HttpError(401, 'No session');
  try {
    const rot = await rotateRefresh(raw, { userAgent: req.headers['user-agent'], ip: req.ip });
    const user = await User.findById(rot.userId);
    if (!user || user.disabled) throw new Error('user gone');
    res.cookie(COOKIE, await rot.issueNext(user), cookieOpts());
    res.json({ accessToken: signAccess(user), expiresIn: env.accessTtlSec, user: publicUser(user) });
  } catch {
    res.clearCookie(COOKIE, { path: '/api/v1/auth' });
    throw new HttpError(401, 'Session expired');
  }
}));

router.post('/logout', asyncH(async (req, res) => {
  const raw = req.cookies?.[COOKIE];
  if (raw) await revokeRefresh(raw);
  res.clearCookie(COOKIE, { path: '/api/v1/auth' });
  res.json({ ok: true });
}));

router.get('/me', authenticate, asyncH(async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user || user.disabled) throw new HttpError(401, 'Account unavailable');
  res.json({ user: publicUser(user) });
}));

router.post('/ws-ticket', authenticate, (req, res) => {
  res.json({ ticket: signScoped({ _id: req.user.id, ...req.user }, 'ws', 30) });
});

router.post('/camera-token', authenticate, (req, res) => {
  res.json({ token: signScoped({ _id: req.user.id, ...req.user }, 'camera', 120), expiresIn: 120 });
});

export default router;
export { credSchema, publicUser };
