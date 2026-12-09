import { EventEmitter } from 'node:events';

export const STATUS_LABELS = {
  Offline: 'Offline', Idle: 'Idle', Printing: 'Printing', Pausing: 'Pausing', Paused: 'Paused',
  PrintCompleted: 'Print Completed', Canceled: 'Canceled', SelfChecking: 'Self Checking',
  AutoLeveling: 'Auto Leveling', PidCalibrating: 'PID Calibrating', ResonanceTesting: 'Resonance Testing',
  Updating: 'Updating', FileCopying: 'File Copying', FileTransferring: 'File Transferring',
  Homing: 'Homing', Preheating: 'Preheating', FilamentOperating: 'Filament Operating',
  ExtruderOperating: 'Extruder Operating', RfidRecognizing: 'RFID Recognizing',
  VideoComposing: 'Video Composing', EmergencyStop: 'Emergency Stop', PowerLossRecovery: 'Power Loss Recovery',
  Initializing: 'Initializing', Busy: 'Busy', Error: 'Error', IdNotMatch: 'ID Not Match',
  AuthError: 'Auth Error', Unknown: 'Unknown',
};

const MAIN = {
  '-1': 'Offline', 0: 'Idle', 1: 'Printing', 2: 'Paused', 3: 'Pausing', 4: 'Canceled', 5: 'SelfChecking',
  6: 'AutoLeveling', 7: 'PidCalibrating', 8: 'ResonanceTesting', 9: 'Updating', 10: 'FileCopying',
  11: 'FileTransferring', 12: 'Homing', 13: 'Preheating', 14: 'FilamentOperating', 15: 'ExtruderOperating',
  16: 'PrintCompleted', 17: 'RfidRecognizing', 18: 'VideoComposing', 19: 'EmergencyStop',
  20: 'PowerLossRecovery', 21: 'Initializing', 998: 'Busy', 999: 'Error', 1000: 'IdNotMatch', 1001: 'AuthError',
};

/** sub_status is the final authority for pausing / paused / completed (matches ElegooSlicer). */
export function normalizeStatus(status, subStatus) {
  if (subStatus === 1) return 'Pausing';
  if (subStatus === 2) return 'Paused';
  if (subStatus === 3) return 'PrintCompleted';
  return MAIN[String(status)] ?? 'Unknown';
}

const ACTIVE = new Set(['Printing', 'Pausing', 'Paused']);
export const isActivePrint = (n) => ACTIVE.has(n);

export function deepMerge(base, delta) {
  if (delta === null || typeof delta !== 'object' || Array.isArray(delta)) return delta;
  const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [k, v] of Object.entries(delta)) out[k] = deepMerge(out[k], v);
  return out;
}

const EMPTY_STATUS = () => ({
  machine_status: { status: -1, sub_status: 0, progress: 0, exception_status: [] },
  print_status: { filename: '', state: '', uuid: '' },
  extruder: { temperature: 0, target: 0 },
  heater_bed: { temperature: 0, target: 0 },
  fans: {},
  led: { status: 0 },
  gcode_move: {},
  tool_head: { homed_axes: '' },
  ztemperature_sensor: { temperature: 0 },
});

/**
 * Single source of truth for printer telemetry. Emits:
 *  'change'  -> state changed (consumers throttle)
 *  'event'   -> { kind, message, data }
 *  'job'     -> { type: 'start'|'end', ... } for history recording
 */
export class PrinterState extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.full = EMPTY_STATUS();
    this.deviceInfo = null;
    this.canvas = null;
    this.thumbnails = new Map();
    this.events = [];
    this.tempHistory = []; // [{t, nozzle, bed}]
    this._prevNorm = null;
    this._prevCode = null;
    this._exceptionCodes = new Set();
    this._job = null;
  }

  get normalized() {
    return normalizeStatus(this.full.machine_status?.status, this.full.machine_status?.sub_status);
  }

  /** What the UI should treat as the print state. */
  get printState() {
    const n = this.normalized;
    if (n === 'PrintCompleted' || n === 'Canceled') return 'idle';
    if (n === 'Pausing' || n === 'Paused') return 'paused';
    const ps = this.full.print_status?.state;
    if (n === 'Printing' || ps === 'printing') return ps === 'paused' ? 'paused' : 'printing';
    if (ps === 'paused') return 'paused';
    return 'idle';
  }

  get phase() {
    const code = this.full.machine_status?.status ?? -1;
    const sub = this.full.machine_status?.sub_status ?? 0;
    const ps = this.full.print_status?.state;
    let label, variant;
    if (!this.connected || code === -1) [label, variant] = ['Offline', 'error'];
    else if (code === 19) [label, variant] = ['Emergency Stop', 'error'];
    else if (code >= 999) [label, variant] = ['Error', 'error'];
    else if (sub === 1) [label, variant] = ['Pausing', 'pausing'];
    else if (sub === 2) [label, variant] = ['Paused', 'paused'];
    else if (ps === 'printing') [label, variant] = ['Printing', 'printing'];
    else if (ps === 'paused') [label, variant] = ['Paused', 'paused'];
    else {
      const n = this.normalized;
      // the firmware reuses Printing / FileCopying codes during motion; trust only with an active print
      const idleLike = n === 'Printing' || n === 'FileCopying' || n === 'PrintCompleted' || n === 'Canceled';
      [label, variant] = idleLike ? ['Idle', 'idle'] : [STATUS_LABELS[n], n === 'Idle' ? 'idle' : 'busy'];
    }
    return { label, variant };
  }

  setConnected(v) {
    if (this.connected === v) return;
    this.connected = v;
    if (!v) {
      this.full = EMPTY_STATUS();
      this._closeJob('failed');
    }
    this.addEvent(v ? 'connected' : 'disconnected', v ? 'Printer connected' : 'Printer disconnected');
    this.emit('change');
  }

  seed(full) {
    this.full = deepMerge(EMPTY_STATUS(), full);
    this._afterUpdate();
  }

  mergeDelta(delta) {
    this.full = deepMerge(this.full, delta);
    this._afterUpdate();
  }

  _clearTaskIfIdle() {
    const n = this.normalized;
    if (isActivePrint(n)) return;
    const ps = this.full.print_status?.state;
    const terminal = n === 'PrintCompleted' || n === 'Canceled';
    // transient machine codes during an active print must not clear the task
    if (!terminal && (ps === 'printing' || ps === 'paused')) return;
    this.full.print_status = { ...this.full.print_status, filename: '', state: '', uuid: '',
      current_layer: undefined, remaining_time_sec: undefined, print_duration: undefined, total_duration: undefined };
  }

  _afterUpdate() {
    const before = this._prevNorm;
    const ps = this.full.print_status || {};
    const filename = ps.filename;

    // job tracking before the task fields get cleared
    const terminalNow = this.normalized === 'PrintCompleted' || this.normalized === 'Canceled';
    const nowActive = !terminalNow && (isActivePrint(this.normalized) || ps.state === 'printing' || ps.state === 'paused');
    if (nowActive && !this._job && filename) {
      this._job = { filename, uuid: ps.uuid || '', startedAt: new Date(), totalLayers: undefined, lastLayer: 0 };
      this.emit('job', { type: 'start', ...this._job });
      this.addEvent('print_started', `Print started: ${filename}`);
    }
    if (this._job && nowActive) {
      this._job.lastLayer = ps.current_layer ?? this._job.lastLayer;
      this._job.durationSec = ps.print_duration ?? this._job.durationSec;
    }
    const norm = this.normalized;
    if (this._job && !nowActive) {
      this._closeJob(norm === 'Canceled' ? 'canceled' : norm === 'EmergencyStop' || norm === 'Error' ? 'failed' : 'completed');
    }
    const pstate = this.printState;
    if (this._lastPState === 'printing' && pstate === 'paused') this.addEvent('print_paused', 'Print paused');
    if (this._lastPState === 'paused' && pstate === 'printing') this.addEvent('print_resumed', 'Print resumed');
    this._lastPState = pstate;

    this._clearTaskIfIdle();

    const code = this.full.machine_status?.status;
    if (this._prevCode !== null && code !== this._prevCode) {
      this.addEvent('phase', `Phase: ${this.phase.label} (code ${code})`, { code });
    }
    this._prevCode = code;
    this._prevNorm = norm;

    // exceptions -> readable events
    const ex = this.full.machine_status?.exception_status;
    const codes = new Set();
    if (Array.isArray(ex)) {
      for (const e of ex) {
        const c = typeof e === 'object' ? e.code : e;
        codes.add(c);
        if (!this._exceptionCodes.has(c)) {
          const desc = typeof e === 'object' && e.description ? `: ${e.description}` : '';
          this.addEvent('error', `Error ${typeof c === 'number' ? '0x' + c.toString(16) : c}${desc}`, { exception: e });
        }
      }
    }
    this._exceptionCodes = codes;

    const t = { t: Date.now(), nozzle: this.full.extruder?.temperature ?? 0, bed: this.full.heater_bed?.temperature ?? 0 };
    const last = this.tempHistory[this.tempHistory.length - 1];
    if (!last || t.t - last.t >= 3000) {
      this.tempHistory.push(t);
      if (this.tempHistory.length > 400) this.tempHistory.shift();
    }
    void before;
    this.emit('change');
  }

  _closeJob(result) {
    if (!this._job) return;
    const job = { ...this._job, endedAt: new Date(), result };
    this._job = null;
    this.emit('job', { type: 'end', ...job });
    this.addEvent(result === 'completed' ? 'print_finished' : result === 'canceled' ? 'print_stopped' : 'print_failed',
      `Print ${result}: ${job.filename}`);
  }

  addEvent(kind, message, data) {
    const ev = { ts: new Date(), kind, message, data };
    this.events.push(ev);
    if (this.events.length > 200) this.events.shift();
    this.emit('event', ev);
  }

  snapshot() {
    const f = this.full;
    return {
      connected: this.connected,
      normalized: this.normalized,
      phase: this.phase,
      printState: this.printState,
      machine: f.machine_status,
      print: f.print_status,
      extruder: f.extruder,
      bed: f.heater_bed,
      fans: f.fans,
      led: f.led,
      position: f.gcode_move,
      toolhead: f.tool_head,
      chamber: f.ztemperature_sensor,
      externalDevice: f.external_device,
      canvas: this.canvas ?? f.canvas_info ?? null,
      thumbnail: f.print_status?.filename ? this.thumbnails.get(f.print_status.filename) ?? null : null,
      deviceInfo: this.deviceInfo,
    };
  }
}
