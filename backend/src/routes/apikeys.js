import { Router } from 'express';
import { z } from 'zod';
import { randomToken, sha256 } from '../auth/crypto.js';
import { guard } from '../auth/middleware.js';
import { ApiKey } from '../db/models/index.js';
import { audit } from '../services/audit.js';
import { asyncH, HttpError } from '../util/errors.js';

const pub = (k) => ({ id: String(k._id), name: k.name, prefix: k.prefix, scope: k.scope, printerId: k.printerId ? String(k.printerId) : null, userId: String(k.userId), lastUsedAt: k.lastUsedAt, lastUsedIp: k.lastUsedIp, revokedAt: k.revokedAt, createdAt: k.createdAt });

export default function apiKeyRoutes(ctx) {
  const r = Router();

  r.get('/apikeys', guard('operator'), asyncH(async (req, res) => {
    const filter = req.user.role === 'admin' ? {} : { userId: req.user.id };
    res.json({ keys: (await ApiKey.find({ ...filter, revokedAt: null }).sort({ createdAt: -1 })).map(pub) });
  }));

  r.post('/apikeys', guard('operator'), asyncH(async (req, res) => {
    const body = z.object({ name: z.string().trim().min(1).max(60), scope: z.enum(['upload', 'upload+print']).default('upload'), printerId: z.string().optional() }).parse(req.body);
    if (body.printerId && !ctx.get(body.printerId)) throw new HttpError(404, 'Unknown printer');
    const prefix = randomToken(5).slice(0, 8);
    const key = `cc2_${prefix}_${randomToken(30)}`;
    const doc = await ApiKey.create({ userId: req.user.id, name: body.name, scope: body.scope, printerId: body.printerId || undefined, prefix, keyHash: sha256(key) });
    await audit(req, 'apikey.create', body.name, { scope: body.scope });
    res.status(201).json({ key, apiKey: pub(doc), note: 'Copy this key now; it will not be shown again.' });
  }));

  r.delete('/apikeys/:id', guard('operator'), asyncH(async (req, res) => {
    const k = await ApiKey.findById(req.params.id);
    if (!k || k.revokedAt) throw new HttpError(404, 'Key not found');
    if (req.user.role !== 'admin' && String(k.userId) !== req.user.id) throw new HttpError(403, 'Not your key');
    k.revokedAt = new Date();
    await k.save();
    await audit(req, 'apikey.revoke', k.name);
    res.json({ ok: true });
  }));

  return r;
}
