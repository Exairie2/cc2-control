import { ApiKey, User } from '../db/models/index.js';
import { HttpError } from '../util/errors.js';
import { sha256 } from './crypto.js';
import { verifyAccess } from './tokens.js';

export const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };

/** Authenticate via Bearer access token. Sets req.user. */
export function authenticate(req, _res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return next(new HttpError(401, 'Authentication required'));
  try {
    const p = verifyAccess(h.slice(7));
    req.user = { id: p.sub, username: p.username, role: p.role };
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired token'));
  }
}

export const requireRole = (min) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (ROLE_RANK[req.user.role] < ROLE_RANK[min]) return next(new HttpError(403, 'Insufficient permissions'));
  next();
};

/** Shorthand: authenticate then require a minimum role. */
export const guard = (min = 'viewer') => [authenticate, requireRole(min)];

/**
 * Slicer routes: X-Api-Key (or Bearer with an API key). Sets req.apiKey and req.user.
 * Keys never grant access to the normal API.
 */
export async function authenticateApiKey(req, _res, next) {
  try {
    let key = req.headers['x-api-key'];
    const h = req.headers.authorization || '';
    if (!key && h.startsWith('Bearer ')) key = h.slice(7);
    if (!key) throw new HttpError(401, 'API key required (X-Api-Key header)');
    const doc = await ApiKey.findOne({ keyHash: sha256(String(key)), revokedAt: null });
    if (!doc) throw new HttpError(401, 'Invalid API key');
    const user = await User.findById(doc.userId);
    if (!user || user.disabled) throw new HttpError(401, 'Key owner is disabled');
    doc.lastUsedAt = new Date();
    doc.lastUsedIp = req.ip;
    doc.save().catch(() => {});
    req.apiKey = doc;
    req.user = { id: String(user._id), username: user.username, role: user.role };
    next();
  } catch (e) {
    next(e);
  }
}
