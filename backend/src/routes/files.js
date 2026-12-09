import fs from 'node:fs';
import multer from 'multer';
import { Router } from 'express';
import { guard } from '../auth/middleware.js';
import { env } from '../config/env.js';
import { audit } from '../services/audit.js';
import { safeGcodeName } from '../printer/upload.js';
import { sendToPrinter } from '../services/transfer.js';
import { asyncH, HttpError } from '../util/errors.js';

export default function fileRoutes(ctx) {
  const r = Router();
  const m = ctx.manager;
  const upload = multer({ dest: env.uploadTmpDir, limits: { fileSize: env.maxUploadBytes, files: 1 } });

  r.get('/files', guard('viewer'), asyncH(async (req, res) => {
    const files = await m.listFiles(String(req.query.storage || 'local'), Number(req.query.page || 1), Math.min(Number(req.query.pageSize || 50), 200));
    res.json({ files });
  }));

  r.get('/files/thumbnail', guard('viewer'), asyncH(async (req, res) => {
    const filename = String(req.query.filename || '');
    if (!filename) throw new HttpError(400, 'filename is required');
    res.json({ filename, thumbnail: await m.getThumbnail(filename, String(req.query.storage || 'local')) });
  }));

  r.get('/files/info', guard('viewer'), asyncH(async (req, res) => {
    const filename = String(req.query.filename || '');
    if (!filename) throw new HttpError(400, 'filename is required');
    res.json(await m.fileInfo(filename, String(req.query.storage || 'local')));
  }));

  r.post('/files/upload', guard('operator'), upload.single('file'), asyncH(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'No file uploaded (field name "file")');
    try {
      const name = safeGcodeName(req.body?.filename || req.file.originalname);
      const out = await sendToPrinter(ctx, { filePath: req.file.path, filename: name, print: req.body?.print === 'true', allowPrint: true });
      await audit(req, 'file.upload', name, { bytes: out.bytes });
      res.status(201).json({ ok: true, name, ...out });
    } finally {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
  }));

  return r;
}
