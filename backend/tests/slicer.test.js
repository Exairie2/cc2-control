import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { sha256 } from '../src/auth/crypto.js';
import { ApiKey, AuditLog, User } from '../src/db/models/index.js';
import { PrinterManager } from '../src/printer/manager.js';
import { startFakePrinter } from './fakePrinter.js';

// Models are stubbed: this exercises routing, multer, API-key scopes and the upload pipeline without MongoDB.
const KEYS = {
  up: { _id: 'k1', userId: 'u1', name: 'orca', scope: 'upload', keyHash: sha256('cc2_up'), save: async () => {} },
  pr: { _id: 'k2', userId: 'u1', name: 'orca-print', scope: 'upload+print', keyHash: sha256('cc2_pr'), save: async () => {} },
};
ApiKey.findOne = async ({ keyHash }) => Object.values(KEYS).find((k) => k.keyHash === keyHash) ?? null;
User.findById = async () => ({ _id: 'u1', username: 'alice', role: 'operator', disabled: false });
AuditLog.create = async () => {};

async function setup() {
  const fp = await startFakePrinter();
  const received = [];
  const printerHttp = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { received.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.end('{"error_code":0}'); });
  });
  await new Promise((r) => printerHttp.listen(0, '127.0.0.1', r));

  const manager = new PrinterManager();
  manager._url = () => `mqtt://127.0.0.1:${fp.port}`;
  await manager.start({ ip: '127.0.0.1', printerId: fp.printerId, mqttUsername: 'elegoo', password: fp.password, transport: 'tcp' });
  const t = Date.now();
  while (!manager.state.connected && Date.now() - t < 5000) await new Promise((r) => setTimeout(r, 50));
  manager.uploadPort = printerHttp.address().port;
  manager.cfg.password = fp.password;
  const entry = { id: 'p1', driver: manager, doc: { kind: 'cc2', name: 'CC2' }, printDefaults: () => ({ plate: 'textured' }) };
  const ctx = {
    list: () => [entry], primary: () => entry, get: (id) => (id === 'p1' ? entry : null),
    resolve: () => entry,
  };
  const server = http.createServer(createApp(ctx));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => { await manager.stop(); await fp.stop(); printerHttp.close(); server.close(); };
  return { base, fp, received, manager, stop };
}

const form = (name, content = 'G28\nG1 X10\n', extra = {}) => {
  const f = new FormData();
  f.append('file', new Blob([content]), name);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};

test('slicer endpoints: auth, version, upload, print scope', async () => {
  const s = await setup();
  try {
    // no key / bad key
    assert.equal((await fetch(`${s.base}/api/version`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/version`, { headers: { 'X-Api-Key': 'nope' } })).status, 401);

    // version ("test connection")
    const v = await fetch(`${s.base}/api/version`, { headers: { 'X-Api-Key': 'cc2_up' } });
    assert.equal(v.status, 200);
    assert.match((await v.json()).text, /OctoPrint/);

    // the slicer key must not unlock the normal API
    assert.equal((await fetch(`${s.base}/api/v1/printers`, { headers: { 'X-Api-Key': 'cc2_up' } })).status, 401);

    // wrong file type
    const bad = await fetch(`${s.base}/api/files/local`, { method: 'POST', headers: { 'X-Api-Key': 'cc2_up' }, body: form('model.stl') });
    assert.equal(bad.status, 415);

    // plain upload goes to the printer in chunks with the right headers
    const ok = await fetch(`${s.base}/api/files/local`, { method: 'POST', headers: { 'X-Api-Key': 'cc2_up' }, body: form('cube.gcode', 'G28\n') });
    assert.equal(ok.status, 201);
    const j = await ok.json();
    assert.equal(j.files.local.name, 'cube.gcode');
    assert.equal(j.started, false);
    assert.equal(s.received.length, 1);
    assert.equal(s.received[0].headers['x-file-name'], 'cube.gcode');
    assert.equal(s.received[0].headers['x-token'], s.fp.password);
    assert.equal(s.received[0].body.toString(), 'G28\n');
    assert.equal(s.fp.calls.filter((c) => c.method === 1020).length, 0);

    // upload-only key asking for print is refused before anything is sent
    const before = s.received.length;
    const denied = await fetch(`${s.base}/api/files/local`, { method: 'POST', headers: { 'X-Api-Key': 'cc2_up' }, body: form('b.gcode', 'x', { print: 'true' }) });
    assert.equal(denied.status, 403);
    assert.equal(s.received.length, before);

    // print-capable key uploads and starts the print
    const pr = await fetch(`${s.base}/api/files/local`, { method: 'POST', headers: { 'X-Api-Key': 'cc2_pr' }, body: form('c.gcode', 'x', { print: 'true' }) });
    assert.equal(pr.status, 201);
    assert.equal((await pr.json()).started, true);
    assert.equal(s.fp.calls.find((c) => c.method === 1020).params.filename, 'c.gcode');

    // busy printer: file is not sent, clear 409
    s.fp.push({ machine_status: { status: 1 }, print_status: { filename: 'c.gcode', state: 'printing' } });
    const t = Date.now();
    while (s.manager.state.printState !== 'printing' && Date.now() - t < 3000) await new Promise((r) => setTimeout(r, 50));
    const n = s.received.length;
    const busy = await fetch(`${s.base}/api/files/local`, { method: 'POST', headers: { 'X-Api-Key': 'cc2_pr' }, body: form('d.gcode', 'x', { print: 'true' }) });
    assert.equal(busy.status, 409);
    assert.equal(s.received.length, n);
  } finally { await s.stop(); }
});

test('unauthenticated access to app API and websocket upgrade is rejected', async () => {
  const s = await setup();
  try {
    assert.equal((await fetch(`${s.base}/api/v1/printers`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/v1/files`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/v1/camera/stream`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/v1/camera/stream?token=garbage`)).status, 401);
    const r = await fetch(`${s.base}/api/v1/printer/print/stop`, { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { await s.stop(); }
});
