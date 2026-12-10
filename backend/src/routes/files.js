import fs from 'node:fs';
import multer from 'multer';
import { Router } from 'express';
import { z } from 'zod';
import { guard } from '../auth/middleware.js';
import { env } from '../config/env.js';
import { audit } from '../services/audit.js';
import { safeGcodeName } from '../printer/upload.js';
import { sendToPrinter } from '../services/transfer.js';
import { asyncH, HttpError } from '../util/errors.js';

export default function fileRoutes(ctx) {
  const r = Router();
  const drv = (req) => ctx.resolve(req).driver;
  const upload = multer({ dest: env.uploadTmpDir, limits: { fileSize: env.maxUploadBytes, files: 1 } });

  r.get('/files', guard('viewer'), asyncH(async (req, res) => {
    const files = await drv(req).listFiles(String(req.query.storage || 'local'), Number(req.query.page || 1), Math.min(Number(req.query.pageSize || 50), 200));
    res.json({ files });
  }));

  r.get('/files/thumbnail', guard('viewer'), asyncH(async (req, res) => {
    const filename = String(req.query.filename || '');
    if (!filename) throw new HttpError(400, 'filename is required');
    res.json({ filename, thumbnail: await drv(req).getThumbnail(filename, String(req.query.storage || 'local')) });
  }));

  r.get('/files/info', guard('viewer'), asyncH(async (req, res) => {
    const filename = String(req.query.filename || '');
    if (!filename) throw new HttpError(400, 'filename is required');
    res.json(await drv(req).fileInfo(filename, String(req.query.storage || 'local')));
  }));

  r.post('/files/upload', guard('operator'), upload.single('file'), asyncH(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'No file uploaded (field name "file")');
    try {
      const entry = ctx.resolve(req);
      const name = safeGcodeName(req.body?.filename || req.file.originalname, entry.driver.state.caps.uploadExts);
      const out = await sendToPrinter(entry, { filePath: req.file.path, filename: name, print: req.body?.print === 'true', allowPrint: true });
      await audit(req, 'file.upload', name, { bytes: out.bytes });
      res.status(201).json({ ok: true, name, ...out });
    } finally {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
  }));

  r.delete('/files', guard('operator'), asyncH(async (req, res) => {
    const filename = String(req.query.filename || '');
    if (!filename) throw new HttpError(400, 'filename is required');
    const e = ctx.resolve(req);
    await e.driver.deleteFile(filename);
    await audit(req, 'file.delete', filename, { printer: e.doc.name });
    res.json({ ok: true });
  }));

  /** Bulk delete. Each file succeeds or fails on its own; the response lists both. */
  r.post('/files/delete', guard('operator'), asyncH(async (req, res) => {
    const { filenames } = z.object({ filenames: z.array(z.string().min(1).max(200)).min(1).max(500) }).parse(req.body);
    const e = ctx.resolve(req);
    const deleted = [];
    const failed = [];
    for (const name of [...new Set(filenames)]) {
      try { await e.driver.deleteFile(name); deleted.push(name); } catch (err) { failed.push({ name, error: err.message }); }
    }
    await audit(req, 'file.delete_bulk', `${deleted.length} file(s)`, { printer: e.doc.name, deleted, failed: failed.length });
    res.json({ ok: failed.length === 0, deleted, failed });
  }));

  return r;
}
