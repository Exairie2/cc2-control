import crypto from 'node:crypto';
import fs from 'node:fs';
import { HttpError } from '../util/errors.js';
import { logger } from '../util/log.js';

const log = logger('upload');
export const CHUNK = 1024 * 1024; // same chunk size as ElegooSlicer

export function md5File(path) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('md5');
    fs.createReadStream(path).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

export function safeGcodeName(name, exts = ['.gcode']) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^\w.\- ()+]/g, '_').slice(0, 120);
  if (!base) throw new HttpError(400, 'Missing file name');
  if (!exts.some((e) => base.toLowerCase().endsWith(e))) throw new HttpError(415, `Only ${exts.join(', ')} files can be uploaded to this printer`);
  return base;
}

/**
 * Chunked PUT to http://<ip>/upload, as ElegooSlicer does (observed in cc2-openwebui; verify on hardware).
 * onProgress(sentBytes, total) is optional.
 */
export async function uploadToPrinter({ ip, token, filePath, filename, onProgress, fetchImpl = fetch, port = 80 }) {
  const { size: total } = await fs.promises.stat(filePath);
  if (!total) throw new HttpError(400, 'Empty file');
  const md5 = await md5File(filePath);
  const url = `http://${ip}${port === 80 ? '' : ':' + port}/upload`;
  const fh = await fs.promises.open(filePath, 'r');
  log.info(`uploading ${filename} (${total} bytes, md5 ${md5.slice(0, 8)}) -> ${ip}`);
  try {
    for (let start = 0; start < total; start += CHUNK) {
      const len = Math.min(CHUNK, total - start);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, start);
      const end = start + len - 1;
      let resp;
      try {
        resp = await fetchImpl(url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'X-File-Name': filename,
            'X-File-MD5': md5,
            'X-Token': token,
            Accept: 'application/json',
            'User-Agent': 'ElegooLink/1.0.1',
          },
          body: buf,
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        throw new HttpError(502, `Upload to printer failed at byte ${start}: ${e.message}`);
      }
      const text = await resp.text().catch(() => '');
      if (!resp.ok) throw new HttpError(502, `Printer rejected chunk ${start}-${end}: HTTP ${resp.status} ${text.slice(0, 200)}`);
      if (text) {
        try {
          const ack = JSON.parse(text);
          if ((ack.error_code ?? 0) !== 0) throw new HttpError(502, `Printer upload error_code ${ack.error_code}`);
        } catch (e) { if (e instanceof HttpError) throw e; }
      }
      onProgress?.(end + 1, total);
    }
  } finally {
    await fh.close();
  }
  return { bytes: total, md5 };
}
