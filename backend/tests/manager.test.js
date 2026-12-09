import test from 'node:test';
import assert from 'node:assert/strict';
import { PrinterManager } from '../src/printer/manager.js';
import { startFakePrinter } from './fakePrinter.js';

const waitFor = async (fn, ms = 6000) => {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('timeout waiting for condition');
};

test('discover learns the printer id from broker traffic', async () => {
  const fp = await startFakePrinter();
  try {
    const id = await PrinterManager.discover({ ip: '127.0.0.1', password: fp.password, port: fp.port, timeoutMs: 4000 });
    assert.equal(id, fp.printerId);
    await assert.rejects(PrinterManager.discover({ ip: '127.0.0.1', password: 'bad', port: fp.port, timeoutMs: 1500 }));
  } finally { await fp.stop(); }
});

test('manager connects, registers, seeds state, and executes commands with acks', async () => {
  const fp = await startFakePrinter();
  const m = new PrinterManager();
  // test hook: use the fake's port by overriding the url builder
  m._url = () => `mqtt://127.0.0.1:${fp.port}`;
  try {
    await m.start({ ip: '127.0.0.1', printerId: fp.printerId, mqttUsername: 'elegoo', password: fp.password, transport: 'tcp' });
    await waitFor(() => m.state.connected);
    await waitFor(() => m.state.deviceInfo?.machine_model === 'CC2');
    assert.equal(m.state.phase.label, 'Idle');
    assert.equal(m.state.snapshot().extruder.temperature, 24);

    // status push merges into state
    fp.push({ extruder: { temperature: 200, target: 210 } });
    await waitFor(() => m.state.full.extruder.temperature === 200);

    // file list + thumbnail via real RPC correlation
    const files = await m.listFiles();
    assert.equal(files[0].file_name, 'cube.gcode');
    assert.equal(await m.getThumbnail('cube.gcode'), 'AAAA');

    // commands are acked
    await m.setLed(false);
    await m.pause();
    assert.ok(fp.calls.some((c) => c.method === 1021));
    assert.deepEqual(fp.calls.find((c) => c.method === 1029).params, { power: 0 });

    // start print sends the expected shape
    await m.startPrint({ filename: 'cube.gcode', plate: 'smooth', timelapse: true });
    const sp = fp.calls.find((c) => c.method === 1020);
    assert.equal(sp.params.filename, 'cube.gcode');
    assert.equal(sp.params.config.print_layout, 'B');
    assert.equal(sp.params.config.delay_video, true);

    // printer-side errors surface as failures instead of silent success
    fp.failMethods.add(1022);
    await assert.rejects(m.stopPrint(), /error_code 1003/);

    // busy printer refuses to start another print
    fp.push({ machine_status: { status: 1 }, print_status: { filename: 'cube.gcode', state: 'printing' } });
    await waitFor(() => m.state.printState === 'printing');
    await assert.rejects(m.startPrint({ filename: 'x.gcode' }), /busy/);
  } finally {
    await m.stop();
    await fp.stop();
  }
});

test('wrong password never connects and stop is clean', async () => {
  const fp = await startFakePrinter();
  const m = new PrinterManager();
  m._url = () => `mqtt://127.0.0.1:${fp.port}`;
  try {
    await m.start({ ip: '127.0.0.1', printerId: fp.printerId, mqttUsername: 'elegoo', password: 'bad', transport: 'tcp' });
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(m.state.connected, false);
    await assert.rejects(m.pause(), /not connected/i);
  } finally { await m.stop(); await fp.stop(); }
});

test('commands fail fast when the printer is not configured', async () => {
  const m = new PrinterManager();
  await m.start({ ip: '', password: '' });
  await assert.rejects(m.pause(), /not connected/i);
});
