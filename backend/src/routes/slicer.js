import fs from 'node:fs';
import multer from 'multer';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateApiKey, ROLE_RANK } from '../auth/middleware.js';
import { env } from '../config/env.js';
import { audit } from '../services/audit.js';
import { safeGcodeName } from '../printer/upload.js';
import { sendToPrinter } from '../services/transfer.js';
import { asyncH, HttpError } from '../util/errors.js';

/**
 * OctoPrint-compatible surface so OrcaSlicer ("Host type: OctoPrint") can upload.
 * Mounted at /api (the app's own API lives under /api/v1).
 */
export default function slicerRoutes(ctx) {
  const r = Router();
  const upload = multer({ dest: env.uploadTmpDir, limits: { fileSize: env.maxUploadBytes, files: 1 } });
  const limiter = rateLimit({
    windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => String(req.headers['x-api-key'] || req.ip),
    message: { error: 'Rate limit exceeded' },
  });
  r.use(['/version', '/server', '/files', '/printer', '/job', '/settings'], limiter, authenticateApiKey);

  r.get('/version', (_req, res) => res.json({ api: '0.1', server: '1.9.0', text: 'OctoPrint 1.9.0 (CC2 Control)' }));
  r.get('/server', (_req, res) => res.json({ version: '1.9.0', safemode: null }));
  r.get('/settings', (_req, res) => res.json({ api: { enabled: true }, appearance: { name: ctx.printer?.name || 'CC2' } }));

  r.get('/printer', (_req, res) => {
    const s = ctx.manager.state;
    if (!s.connected) return res.status(409).type('text/plain').send('Printer is not operational');
    res.json({ state: { text: s.phase.label, flags: { operational: true, printing: s.printState === 'printing', paused: s.printState === 'paused', ready: s.printState === 'idle' } } });
  });
  r.get('/job', (_req, res) => {
    const p = ctx.manager.state.full.print_status || {};
    res.json({ state: ctx.manager.state.phase.label, job: { file: { name: p.filename || null } }, progress: { completion: (ctx.manager.state.full.machine_status?.progress ?? 0) / 100 } });
  });

  r.get(['/files', '/files/local'], asyncH(async (_req, res) => {
    let files = [];
    try { files = (await ctx.manager.listFiles('local', 1, 100)).map((f) => ({ name: f.file_name || f.name || String(f), origin: 'local', type: 'machinecode' })); } catch { /* offline */ }
    res.json({ files, free: 0 });
  }));

  r.post(['/files/local', '/files/sdcard'], upload.single('file'), asyncH(async (req, res) => {
    const tmp = req.file?.path;
    try {
      if (!req.file) throw new HttpError(400, 'No file part named "file"');
      const name = safeGcodeName(req.file.originalname);
      const wantsPrint = ['true', '1', 'on'].includes(String(req.body?.print || '').toLowerCase());
      const mayPrint = req.apiKey.scope === 'upload+print' && ROLE_RANK[req.user.role] >= ROLE_RANK.operator;
      const out = await sendToPrinter(ctx, { filePath: tmp, filename: name, print: wantsPrint, allowPrint: mayPrint });
      await audit(req, 'slicer.upload', name, { bytes: out.bytes, print: out.started, key: req.apiKey.name });
      res.status(201).json({ files: { local: { name, origin: 'local', path: name } }, done: true, started: out.started });
    } finally {
      if (tmp) fs.promises.unlink(tmp).catch(() => {});
    }
  }));

  return r;
}
