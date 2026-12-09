import test from 'node:test';
import assert from 'node:assert/strict';
import { PrinterState, deepMerge, normalizeStatus } from '../src/printer/state.js';

test('sub_status overrides main status', () => {
  assert.equal(normalizeStatus(1, 1), 'Pausing');
  assert.equal(normalizeStatus(1, 2), 'Paused');
  assert.equal(normalizeStatus(0, 3), 'PrintCompleted');
  assert.equal(normalizeStatus(12, 0), 'Homing');
  assert.equal(normalizeStatus(4242, 0), 'Unknown');
});

test('deepMerge keeps untouched nested fields', () => {
  const out = deepMerge({ a: { x: 1, y: 2 }, b: 1 }, { a: { y: 3 } });
  assert.deepEqual(out, { a: { x: 1, y: 3 }, b: 1 });
});

test('print lifecycle: start, pause, resume, finish clears task and emits job events', () => {
  const s = new PrinterState();
  s.setConnected(true);
  const jobs = [];
  s.on('job', (j) => jobs.push(j));
  s.seed({ machine_status: { status: 0, sub_status: 0 } });
  assert.equal(s.printState, 'idle');

  s.mergeDelta({ machine_status: { status: 1 }, print_status: { filename: 'cube.gcode', state: 'printing', current_layer: 3 } });
  assert.equal(s.printState, 'printing');
  assert.equal(s.phase.label, 'Printing');
  assert.equal(jobs[0].type, 'start');

  s.mergeDelta({ machine_status: { sub_status: 1 } });
  assert.equal(s.phase.label, 'Pausing');
  s.mergeDelta({ machine_status: { sub_status: 2 } });
  assert.equal(s.printState, 'paused');

  s.mergeDelta({ machine_status: { status: 1, sub_status: 0 }, print_status: { state: 'printing' } });
  assert.equal(s.printState, 'printing');

  s.mergeDelta({ machine_status: { status: 0, sub_status: 3 } }); // completed
  assert.equal(s.printState, 'idle');
  assert.equal(s.full.print_status.filename, '', 'stale filename must be cleared');
  assert.equal(jobs.at(-1).type, 'end');
  assert.equal(jobs.at(-1).result, 'completed');
  const kinds = s.events.map((e) => e.kind);
  assert.ok(kinds.includes('print_started') && kinds.includes('print_paused') && kinds.includes('print_resumed') && kinds.includes('print_finished'));
});

test('transient machine codes do not clear an active task', () => {
  const s = new PrinterState();
  s.setConnected(true);
  s.mergeDelta({ machine_status: { status: 1 }, print_status: { filename: 'a.gcode', state: 'printing' } });
  s.mergeDelta({ machine_status: { status: 12 } }); // homing mid print
  assert.equal(s.full.print_status.filename, 'a.gcode');
});

test('disconnect resets state and fails the open job', () => {
  const s = new PrinterState();
  s.setConnected(true);
  const jobs = [];
  s.on('job', (j) => jobs.push(j));
  s.mergeDelta({ machine_status: { status: 1 }, print_status: { filename: 'a.gcode', state: 'printing' } });
  s.setConnected(false);
  assert.equal(jobs.at(-1).result, 'failed');
  assert.equal(s.phase.label, 'Offline');
});

test('exception entries become readable events once', () => {
  const s = new PrinterState();
  s.setConnected(true);
  s.mergeDelta({ machine_status: { status: 999, exception_status: [{ code: 4660, description: 'Filament runout' }] } });
  s.mergeDelta({ machine_status: { exception_status: [{ code: 4660, description: 'Filament runout' }] } });
  const errs = s.events.filter((e) => e.kind === 'error');
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /0x1234: Filament runout/);
});
