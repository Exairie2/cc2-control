import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHUNK, safeGcodeName, uploadToPrinter } from '../src/printer/upload.js';

test('safeGcodeName rejects bad names and sanitizes paths', () => {
  assert.equal(safeGcodeName('C:\\x\\my model.gcode'), 'my model.gcode');
  assert.equal(safeGcodeName('../../etc/passwd.gcode'), 'passwd.gcode');
  assert.throws(() => safeGcodeName('model.stl'), /\.gcode/);
  assert.throws(() => safeGcodeName(''), /Missing/);
});

test('uploadToPrinter sends 1 MiB chunks with Content-Range, md5 and token', async () => {
  const size = CHUNK * 2 + 500;
  const data = crypto.randomBytes(size);
  const file = path.join(os.tmpdir(), `up-${Date.now()}.gcode`);
  fs.writeFileSync(file, data);
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, h: init.headers, len: init.body.length });
    return new Response('', { status: 200 });
  };
  const out = await uploadToPrinter({ ip: '10.0.0.5', token: 'tok', filePath: file, filename: 'a.gcode', fetchImpl });
  fs.unlinkSync(file);
  assert.equal(seen.length, 3);
  assert.equal(seen[0].url, 'http://10.0.0.5/upload');
  assert.equal(seen[0].h['Content-Range'], `bytes 0-${CHUNK - 1}/${size}`);
  assert.equal(seen[2].h['Content-Range'], `bytes ${CHUNK * 2}-${size - 1}/${size}`);
  assert.equal(seen[1].h['X-Token'], 'tok');
  assert.equal(seen[1].h['X-File-Name'], 'a.gcode');
  assert.equal(seen[0].h['X-File-MD5'], crypto.createHash('md5').update(data).digest('hex'));
  assert.equal(out.bytes, size);
});

test('uploadToPrinter surfaces printer rejection and error_code', async () => {
  const file = path.join(os.tmpdir(), `up2-${Date.now()}.gcode`);
  fs.writeFileSync(file, 'G28\n');
  await assert.rejects(uploadToPrinter({ ip: 'x', token: 't', filePath: file, filename: 'a.gcode', fetchImpl: async () => new Response('nope', { status: 403 }) }), /HTTP 403/);
  await assert.rejects(uploadToPrinter({ ip: 'x', token: 't', filePath: file, filename: 'a.gcode', fetchImpl: async () => new Response('{"error_code":7}', { status: 200 }) }), /error_code 7/);
  fs.unlinkSync(file);
});
