import { Router } from 'express';
import { z } from 'zod';
import { credSchema, publicUser } from '../auth/routes.js';
import { hashPassword, verifyPassword } from '../auth/crypto.js';
import { authenticate, guard } from '../auth/middleware.js';
import { ApiKey, RefreshToken, User } from '../db/models/index.js';
import { audit } from '../services/audit.js';
import { asyncH, HttpError } from '../util/errors.js';

const password = z.string().min(10).max(200);

export default function userRoutes() {
  const r = Router();

  r.post('/users/me/password', authenticate, asyncH(async (req, res) => {
    const { current, next } = z.object({ current: z.string(), next: password }).parse(req.body);
    const user = await User.findById(req.user.id);
    if (!user || !(await verifyPassword(current, user.passwordHash))) throw new HttpError(403, 'Current password is incorrect');
    user.passwordHash = await hashPassword(next);
    await user.save();
    await RefreshToken.updateMany({ userId: user._id, revokedAt: null }, { revokedAt: new Date() }); // sign out other sessions
    await audit(req, 'user.password_change', user.username);
    res.json({ ok: true });
  }));

  r.get('/users', guard('admin'), asyncH(async (_req, res) => {
    const users = await User.find().sort({ createdAt: 1 }).lean();
    res.json({ users: users.map((u) => ({ ...publicUser(u), disabled: u.disabled, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt })) });
  }));

  r.post('/users', guard('admin'), asyncH(async (req, res) => {
    const body = credSchema.extend({ role: z.enum(['admin', 'operator', 'viewer']).default('viewer') }).parse(req.body);
    if (await User.exists({ username: body.username.toLowerCase() })) throw new HttpError(409, 'Username already exists');
    const u = await User.create({ username: body.username, passwordHash: await hashPassword(body.password), role: body.role });
    await audit(req, 'user.create', u.username, { role: u.role });
    res.status(201).json({ user: publicUser(u) });
  }));

  r.patch('/users/:id', guard('admin'), asyncH(async (req, res) => {
    const body = z.object({ role: z.enum(['admin', 'operator', 'viewer']).optional(), disabled: z.boolean().optional(), password: password.optional() }).parse(req.body);
    const u = await User.findById(req.params.id);
    if (!u) throw new HttpError(404, 'User not found');
    const demoting = (body.role && body.role !== 'admin') || body.disabled;
    if (u.role === 'admin' && demoting) {
      const admins = await User.countDocuments({ role: 'admin', disabled: false });
      if (admins <= 1) throw new HttpError(409, 'Cannot demote or disable the last admin');
    }
    if (body.role) u.role = body.role;
    if (body.disabled !== undefined) u.disabled = body.disabled;
    if (body.password) u.passwordHash = await hashPassword(body.password);
    await u.save();
    if (body.disabled || body.password) await RefreshToken.updateMany({ userId: u._id, revokedAt: null }, { revokedAt: new Date() });
    await audit(req, 'user.update', u.username, { role: body.role, disabled: body.disabled, passwordReset: Boolean(body.password) });
    res.json({ user: publicUser(u) });
  }));

  r.delete('/users/:id', guard('admin'), asyncH(async (req, res) => {
    const u = await User.findById(req.params.id);
    if (!u) throw new HttpError(404, 'User not found');
    if (String(u._id) === req.user.id) throw new HttpError(409, 'You cannot delete your own account');
    if (u.role === 'admin' && (await User.countDocuments({ role: 'admin', disabled: false })) <= 1) throw new HttpError(409, 'Cannot delete the last admin');
    await Promise.all([u.deleteOne(), RefreshToken.deleteMany({ userId: u._id }), ApiKey.updateMany({ userId: u._id }, { revokedAt: new Date() })]);
    await audit(req, 'user.delete', u.username);
    res.json({ ok: true });
  }));

  return r;
}
