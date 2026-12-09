import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MarlinDriver } from '../src/printer/marlin.js';
import { FakeMarlin } from './fakeSerial.js';

const wait = async (cond, ms = 4000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

async function setup(opts = {}, cfg = {}, fakeOpts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marlin-'));
  const fake = new FakeMarlin(fakeOpts);
  const bauds = [];
  const d = new MarlinDriver({
    dataDir, pollMs: 50, handshakeMs: 300,
    createTransport: async (_c, baud) => { fake.baud = baud; bauds.push(baud); return fake; },
    ...opts,
  });
  await d.start({ id: 'p1', serialPort: '/dev/ttyUSB0', baudRate: 115200, cancelGcode: 'M104 S0\nM140 S0', pauseGcode: 'G91\nG1 Z5\nG90', resumeGcode: '', ...cfg });
  await wait(() => d.state.connected);
  const stop = async () => { await d.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); };
  return { d, fake, bauds, dataDir, stop };
}
const addFile = (dataDir, name, text) => { const dir = path.join(dataDir, 'files', 'p1'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };

test('marlin: connects, parses temps/position and firmware info', async () => {
  const s = await setup();
  try {
    await s.d.setTemperature({ nozzle: 200, bed: 60 });
    await wait(() => s.d.state.snapshot().extruder?.temperature === 200);
    const f = { extruder: s.d.state.snapshot().extruder, heater_bed: s.d.state.snapshot().bed };
    assert.equal(f.extruder.target, 200);
    assert.equal(f.heater_bed.target, 60);
    assert.ok(s.fake.received.includes('M104 S200') && s.fake.received.includes('M140 S60'));
    await wait(() => s.d.state.deviceInfo?.machine_model === 'Kobra 2 Neo');
    assert.equal(s.d.state.snapshot().kind, 'marlin');
    assert.equal(s.d.state.printState, 'idle');
  } finally { await s.stop(); }
});

test('marlin: home, jog and fan commands', async () => {
  const s = await setup();
  try {
    await s.d.home('xyz');
    assert.ok(s.fake.received.includes('G28'));
    await s.d.home('z');
    assert.ok(s.fake.received.includes('G28 Z'));
    await s.d.jog('x', 10);
    const i = s.fake.received.indexOf('G91');
    assert.deepEqual(s.fake.received.slice(i, i + 3), ['G91', 'G1 X10 F3000', 'G90']);
    await s.d.setFan('fan', 50);
    assert.ok(s.fake.received.includes('M106 S128'));
    await s.d.setFan('fan', 0);
    assert.ok(s.fake.received.includes('M107'));
    await assert.rejects(s.d.setLed(), { status: 501 });
  } finally { await s.stop(); }
});

test('marlin: auto-detects baud rate', async () => {
  const s = await setup({}, { baudRate: 0 }, { respondFromBaud: 250000 });
  try {
    assert.deepEqual(s.bauds.slice(0, 2), [115200, 250000]);
    assert.equal(s.d.state.connected, true);
  } finally { await s.stop(); }
});

test('marlin: streams a file, strips comments, completes', async () => {
  const s = await setup();
  try {
    addFile(s.dataDir, 'cube.gcode', ';header\nG28 ; home\n;LAYER_CHANGE\nG1 X1 Y1\n;LAYER_CHANGE\nG1 X2\n\nM104 S0\n');
    s.fake.received.length = 0;
    await s.d.startPrint({ filename: 'cube.gcode' });
    assert.equal(s.d.state.printState, 'printing');
    await wait(() => s.d.state.normalized === 'PrintCompleted');
    const sent = s.fake.received.filter((l) => !/^M(105|114)/.test(l));
    assert.deepEqual(sent, ['G28', 'G1 X1 Y1', 'G1 X2', 'M104 S0', 'M400']);
    assert.equal(s.d.state.printState, 'idle');
  } finally { await s.stop(); }
});

test('marlin: pause holds the stream, resume continues, stop runs cancel gcode', async () => {
  const s = await setup();
  try {
    const lines = Array.from({ length: 200 }, (_, i) => `G1 X${i}`).join('\n');
    addFile(s.dataDir, 'long.gcode', lines);
    s.fake.latency = 3;
    s.fake.holdOk = true; // make streaming slow so we can pause deterministically
    await s.d.startPrint({ filename: 'long.gcode' });
    const paused = s.d.pause();
    s.fake.releaseOk();
    s.fake.holdOk = false;
    await paused;
    assert.equal(s.d.state.printState, 'paused');
    await new Promise((r) => setTimeout(r, 200));
    const n = s.fake.received.filter((l) => l.startsWith('G1 X')).length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.fake.received.filter((l) => l.startsWith('G1 X')).length, n, 'no lines while paused');
    assert.ok(s.fake.received.includes('G91') && s.fake.received.includes('G1 Z5'), 'pause gcode ran');
    await s.d.resume();
    await wait(() => s.fake.received.filter((l) => l.startsWith('G1 X')).length > n + 5);
    await s.d.stopPrint();
    assert.equal(s.d.state.normalized, 'Canceled');
    assert.equal(s.d.state.printState, 'idle');
    await wait(() => s.fake.received.includes('M140 S0'));
    const afterStop = s.fake.received.length;
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(s.fake.received.slice(afterStop).every((l) => /^M(105|114)/.test(l)), 'streaming stopped');
  } finally { await s.stop(); }
});

test('marlin: busy printer refuses jog/home/start; emergency stop halts', async () => {
  const s = await setup();
  try {
    addFile(s.dataDir, 'a.gcode', Array.from({ length: 100 }, (_, i) => `G1 X${i}`).join('\n'));
    s.fake.holdOk = true;
    await s.d.startPrint({ filename: 'a.gcode' });
    await assert.rejects(s.d.home('xyz'), { status: 409 });
    await assert.rejects(s.d.jog('x', 1), { status: 409 });
    await assert.rejects(s.d.startPrint({ filename: 'a.gcode' }), { status: 409 });
    await s.d.emergencyStop();
    assert.ok(s.fake.received.includes('M112'));
    assert.equal(s.d.state.printState, 'idle');
    assert.equal(s.d.state.normalized !== 'Printing', true);
    await assert.rejects(s.d.setTemperature({ nozzle: 1 }), { status: 503 });
  } finally { await s.stop(); }
});

test('marlin: fatal firmware error fails the print and flags error', async () => {
  const s = await setup();
  try {
    addFile(s.dataDir, 'e.gcode', Array.from({ length: 100 }, (_, i) => `G1 X${i}`).join('\n'));
    s.fake.holdOk = true;
    await s.d.startPrint({ filename: 'e.gcode' });
    s.fake.emitLine('Error:Thermal Runaway, system stopped! Heater_ID: bed');
    await wait(() => s.d.halted);
    assert.equal(s.d.state.printState, 'idle');
    assert.equal(s.d.state.full.machine_status.status, 999);
    assert.ok(s.d.state.events.some((e) => e.kind === 'error' && /Thermal Runaway/.test(e.message)));
  } finally { await s.stop(); }
});

test('marlin: terminal sendRaw, quiet polling, input validation', async () => {
  const s = await setup();
  try {
    const lines = [];
    s.d.on('terminal', (t) => lines.push(t));
    const out = await s.d.sendRaw('M115');
    assert.ok(out.some((l) => /FIRMWARE_NAME/.test(l)));
    await new Promise((r) => setTimeout(r, 200)); // several polls
    assert.ok(lines.some((l) => l.dir === 'tx' && l.text === 'M115'));
    assert.ok(!lines.some((l) => l.dir === 'tx' && /^M105/.test(l.text)), 'polls are not echoed');
    await assert.rejects(s.d.sendRaw('G1 X1\nG1 X2'), { status: 400 });
    await assert.rejects(s.d.sendRaw(''), { status: 400 });
  } finally { await s.stop(); }
});

test('marlin: local file storage (upload, list, delete, path safety)', async () => {
  const s = await setup();
  try {
    const src = path.join(s.dataDir, 'src.tmp');
    fs.writeFileSync(src, 'G28\n');
    const r = await s.d.receiveFile({ filePath: src, filename: 'part.gcode' });
    assert.equal(r.bytes, 4);
    const list = await s.d.listFiles();
    assert.deepEqual(list.map((f) => f.file_name), ['part.gcode']);
    await assert.rejects(s.d.receiveFile({ filePath: src, filename: 'notes.txt' }), { status: 400 });
    await assert.rejects(s.d.startPrint({ filename: '../../etc/passwd' }), { status: 400 });
    await s.d.deleteFile('part.gcode');
    assert.deepEqual(await s.d.listFiles(), []);
    await assert.rejects(s.d.deleteFile('part.gcode'), { status: 404 });
  } finally { await s.stop(); }
});

test('marlin: reconnects after the port closes', async () => {
  const s = await setup();
  try {
    s.fake.emit('close');
    await wait(() => !s.d.state.connected);
    // backoff starts at 2s; speed it up
    await wait(() => s.d.state.connected, 6000);
  } finally { await s.stop(); }
});
