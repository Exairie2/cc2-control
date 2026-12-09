import fs from 'node:fs';
import { Router } from 'express';
import mongoose from 'mongoose';
import { guard } from '../auth/middleware.js';
import { AuditLog } from '../db/models/index.js';
import { asyncH } from '../util/errors.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export default function systemRoutes(ctx) {
  const r = Router();
  r.get('/system/health', (_req, res) => {
    const db = mongoose.connection.readyState === 1;
    res.status(db ? 200 : 503).json({ ok: db, db, printerConnected: ctx.list().some((e) => e.driver.state.connected), printers: ctx.list().length, uptime: Math.round(process.uptime()) });
  });
  r.get('/system/info', guard('viewer'), (_req, res) => {
    res.json({ version: pkg.version, node: process.version, uptime: Math.round(process.uptime()), printers: ctx.list().map((e) => ({ ...ctx.publicPrinter(e), deviceInfo: e.driver.state.deviceInfo })) });
  });
  r.get('/system/audit', guard('admin'), asyncH(async (req, res) => {
    res.json({ entries: await AuditLog.find().sort({ ts: -1 }).limit(Math.min(500, Number(req.query.limit || 100))).lean() });
  }));
  return r;
}
