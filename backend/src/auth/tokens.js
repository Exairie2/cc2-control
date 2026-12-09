import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { RefreshToken } from '../db/models/index.js';
import { randomToken, sha256 } from './crypto.js';

export const signAccess = (user) =>
  jwt.sign({ role: user.role, username: user.username, typ: 'access' }, env.jwtAccessSecret, {
    subject: String(user._id), expiresIn: env.accessTtlSec,
  });

export function verifyAccess(token) {
  const p = jwt.verify(token, env.jwtAccessSecret);
  if (p.typ !== 'access') throw new Error('wrong token type');
  return p;
}

/** Short-lived signed tokens for things that cannot send headers (WebSocket, <img>). */
export const signScoped = (user, typ, ttlSec) =>
  jwt.sign({ role: user.role, username: user.username, typ }, env.jwtAccessSecret, {
    subject: String(user._id), expiresIn: ttlSec,
  });

export function verifyScoped(token, typ) {
  const p = jwt.verify(token, env.jwtAccessSecret);
  if (p.typ !== typ) throw new Error('wrong token type');
  return p;
}

export async function issueRefresh(user, meta = {}, familyId = randomToken(12)) {
  const raw = randomToken(48);
  await RefreshToken.create({
    userId: user._id,
    familyId,
    tokenHash: sha256(raw),
    expiresAt: new Date(Date.now() + env.refreshTtlDays * 86400_000),
    userAgent: meta.userAgent?.slice(0, 200),
    ip: meta.ip,
  });
  return raw;
}

/**
 * Rotate a refresh token. Reusing an already-rotated token revokes the whole family
 * (token theft signal). Returns { userId, newRaw } or throws.
 */
export async function rotateRefresh(raw, meta = {}) {
  const doc = await RefreshToken.findOne({ tokenHash: sha256(raw) });
  if (!doc || doc.revokedAt || doc.expiresAt < new Date()) throw new Error('invalid refresh token');
  if (doc.usedAt) {
    await RefreshToken.updateMany({ familyId: doc.familyId }, { $set: { revokedAt: new Date() } });
    throw new Error('refresh token reuse detected');
  }
  doc.usedAt = new Date();
  await doc.save();
  return { userId: doc.userId, familyId: doc.familyId, issueNext: (user) => issueRefresh(user, meta, doc.familyId) };
}

export async function revokeRefresh(raw) {
  const doc = await RefreshToken.findOne({ tokenHash: sha256(raw) });
  if (doc) await RefreshToken.updateMany({ familyId: doc.familyId }, { $set: { revokedAt: new Date() } });
}
