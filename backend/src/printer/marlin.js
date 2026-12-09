import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { HttpError } from '../util/errors.js';
import { logger } from '../util/log.js';
import { PrinterState } from './state.js';

const log = logger('marlin');

export const BAUD_CANDIDATES = [115200, 250000, 230400, 57600];
export const GCODE_EXTS = ['.gcode', '.gco', '.g'];
const TEMP_T = /\bT0?:\s*(-?\d+(?:\.\d+)?)(?:\s*\/\s*(-?\d+(?:\.\d+)?))?/;
const TEMP_B = /\bB:\s*(-?\d+(?:\.\d+)?)(?:\s*\/\s*(-?\d+(?:\.\d+)?))?/;
const POS = /^X:(-?\d+(?:\.\d+)?)\s+Y:(-?\d+(?:\.\d+)?)\s+Z:(-?\d+(?:\.\d+)?)/;
const FATAL = /halted|stopped|mintemp|maxtemp|runaway|kill\(\)|heating failed/i;

async function defaultTransport(cfg, baud) {
  const { SerialPort } = await import('serialport');
  return new SerialPort({ path: cfg.serialPort, baudRate: baud, autoOpen: false });
}

/**
 * OctoPrint-style host for Marlin firmware over a USB serial port.
 * One command is in flight at a time (wait for "ok"); polling and manual commands take priority over
 * the file stream, so temperatures keep updating during a print.
 */
export class MarlinDriver extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.dataDir  where uploaded G-code is stored (files/<printerId>/)
   * @param {Function} [o.createTransport] (cfg, baud) => serial-like (open/write/close, 'data'/'close'/'error')
   */
  constructor({ dataDir, createTransport, pollMs = 2000, handshakeMs = 8000, inactivityMs = 120_000 } = {}) {
    super();
    this.kind = 'marlin';
    this.dataDir = dataDir;
    this.createTransport = createTransport ?? defaultTransport;
    this.pollMs = pollMs;
    this.handshakeMs = handshakeMs;
    this.inactivityMs = inactivityMs;

    this.state = new PrinterState();
    this.state.kind = 'marlin';
    this.state.caps = {
      led: false, speedMode: false, canvas: false, thumbnails: false, terminal: true, deleteFiles: true,
      emergencyStop: true, fans: ['fan'], temperatureWhilePrinting: true, uploadExts: GCODE_EXTS,
    };
    this.state.on('event', (e) => this.emit('event', e));
    this.state.on('job', (j) => this.emit('job', j));

    this.cfg = null;
    this.running = false;
    this.transport = null;
    this.ready = false; // handshake done
    this.halted = false;
    this.rxBuf = '';
    this.high = [];
    this.normal = [];
    this.inflight = null;
    this.lastRx = 0;
    this.job = null;
    this.timers = [];
    this.backoff = 2;
    this.pollN = 0;
    this.pendingPoll = false;
    this.terminal = [];
    this.attemptId = 0;
  }

  get registered() { return this.ready; }

  // ---- lifecycle ----------------------------------------------------------------------------
  async start(cfg) {
    await this.stop();
    this.cfg = cfg;
    if (!cfg.serialPort) { log.info('no serial port configured; driver idle'); return; }
    this.running = true;
    this.backoff = 2;
    this._open();
  }

  updateConfig(cfg) { this.cfg = { ...this.cfg, ...cfg }; }

  async stop() {
    this.running = false;
    this.attemptId++;
    for (const t of this.timers) clearTimeout(t), clearInterval(t);
    this.timers = [];
    if (this.job) { this.job.cancelled = true; this.job.gate?.(); this.job = null; }
    this._failQueues(new HttpError(503, 'Printer link stopped'));
    await this._closeTransport();
    this.ready = false;
    this.state.setConnected(false);
  }

  async _closeTransport() {
    const t = this.transport;
    this.transport = null;
    if (!t) return;
    t.removeAllListeners?.('data');
    t.removeAllListeners?.('close');
    await new Promise((r) => { try { t.close?.(() => r()); setTimeout(r, 500); } catch { r(); } });
    t.removeAllListeners?.('error');
    t.on?.('error', () => {}); // swallow late errors from a closed port
  }

  async _open() {
    if (!this.running) return;
    const attempt = ++this.attemptId;
    const bauds = this.cfg.baudRate ? [this.cfg.baudRate] : BAUD_CANDIDATES;
    for (const baud of bauds) {
      if (!this.running || attempt !== this.attemptId) return;
      let t;
      try {
        t = await this.createTransport(this.cfg, baud);
        t.on('error', (e) => log.warn('serial error:', e.message));
        await new Promise((res, rej) => t.open((e) => (e ? rej(e) : res())));
      } catch (e) {
        if (attempt === this.attemptId) log.warn(`cannot open ${this.cfg.serialPort}: ${e.message}`);
        return this._scheduleReconnect();
      }
      const ok = await this._handshake(t, baud, attempt);
      if (ok) return;
      await new Promise((r) => { try { t.close(() => r()); setTimeout(r, 500); } catch { r(); } });
    }
    if (this.running && attempt === this.attemptId) {
      log.warn('no Marlin response on any baud rate');
      this._scheduleReconnect();
    }
  }

  /** After opening, boards often reset (DTR). Ping with M105 until we see "ok". */
  _handshake(t, baud, attempt) {
    return new Promise((resolve) => {
      let buf = '';
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearInterval(ping);
        clearTimeout(limit);
        t.removeListener('data', onData);
        if (ok && attempt === this.attemptId && this.running) {
          this.transport = t;
          this._onReady(baud, buf);
        }
        resolve(ok && attempt === this.attemptId);
      };
      const onData = (d) => {
        buf += d.toString('utf8');
        if (/^ok\b/m.test(buf) && /(?:^|\n)ok/.test(buf)) finish(true);
      };
      t.on('data', onData);
      const ping = setInterval(() => { try { t.write('M105\n'); } catch { /* port closing */ } }, 1000);
      const limit = setTimeout(() => finish(false), this.handshakeMs);
      try { t.write('M105\n'); } catch { /* ignore */ }
    });
  }

  _onReady(baud, initialBuf) {
    this.rxBuf = '';
    this.halted = false;
    this.ready = true;
    this.backoff = 2;
    this.lastRx = Date.now();
    this.inflight = null;
    this.high = [];
    this.normal = [];
    const t = this.transport;
    t.on('data', (d) => this._onData(d));
    t.on('close', () => { if (this.transport === t) this._dropLink('serial port closed'); });
    log.info(`connected on ${this.cfg.serialPort} @ ${baud}`);
    this.state.setConnected(true);
    this.state.seed({
      machine_status: { status: 0, sub_status: 0, progress: 0, exception_status: [] },
      print_status: { filename: '', state: '', uuid: '' },
      extruder: { temperature: 0, target: 0 }, heater_bed: { temperature: 0, target: 0 },
      fans: { fan: { speed: 0 } }, gcode_move: { x: 0, y: 0, z: 0 }, tool_head: { homed_axes: '' },
    });
    // use anything the handshake already captured (temperatures from the first ok)
    for (const line of initialBuf.split(/\r?\n/)) this._parseInfo(line);
    this.timers.push(setInterval(() => this._tick(), this.pollMs));
    this._send('M115', { priority: true, quiet: true }).then((lines) => this._parseM115(lines)).catch(() => {});
    this._poll();
  }

  _dropLink(reason) {
    if (!this.ready && !this.transport) return;
    log.warn('link down:', reason);
    for (const t of this.timers) clearTimeout(t), clearInterval(t);
    this.timers = [];
    if (this.job) { this.job.cancelled = true; this.job.gate?.(); this.job = null; }
    this._failQueues(new HttpError(503, 'Printer disconnected'));
    this.ready = false;
    this._closeTransport();
    this.state.setConnected(false);
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (!this.running) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30);
    this.timers.push(setTimeout(() => this._open(), wait * 1000));
  }

  _failQueues(err) {
    const items = [this.inflight, ...this.high, ...this.normal].filter(Boolean);
    this.inflight = null;
    this.high = [];
    this.normal = [];
    for (const it of items) it.reject(err);
  }

  // ---- serial protocol ---------------------------------------------------------------------
  _onData(chunk) {
    this.lastRx = Date.now();
    this.rxBuf += chunk.toString('utf8');
    let i;
    while ((i = this.rxBuf.search(/\r?\n/)) >= 0) {
      const line = this.rxBuf.slice(0, i).trim();
      this.rxBuf = this.rxBuf.slice(this.rxBuf[i] === '\r' ? i + 2 : i + 1);
      if (line) this._onLine(line);
    }
    if (this.rxBuf.length > 4096) this.rxBuf = '';
  }

  _onLine(line) {
    this._parseInfo(line);
    const quiet = this.inflight?.quiet;
    const isNoise = quiet && (/^ok\b/i.test(line) || TEMP_T.test(line) || POS.test(line));
    if (!isNoise && !/^wait$/i.test(line)) this._term('rx', line);
    if (/^Error:/i.test(line) || /^!!/.test(line)) this._onFirmwareError(line);
    if (this.inflight) this.inflight.lines.push(line);
    if (/^ok\b/i.test(line) && this.inflight) {
      const it = this.inflight;
      this.inflight = null;
      it.resolve(it.lines);
      this._pump();
    }
  }

  _parseInfo(line) {
    const t = line.match(TEMP_T);
    const b = line.match(TEMP_B);
    if (t || b) {
      const d = {};
      if (t) d.extruder = { temperature: Number(t[1]), ...(t[2] !== undefined ? { target: Number(t[2]) } : {}) };
      if (b) d.heater_bed = { temperature: Number(b[1]), ...(b[2] !== undefined ? { target: Number(b[2]) } : {}) };
      this.state.mergeDelta(d);
    }
    const p = line.match(POS);
    if (p) this.state.mergeDelta({ gcode_move: { x: Number(p[1]), y: Number(p[2]), z: Number(p[3]) } });
  }

  _parseM115(lines) {
    const text = (lines || []).join(' ');
    const fields = {};
    for (const part of text.split(/\s(?=[A-Z_]{3,}:)/)) {
      const m = part.match(/^([A-Z_]+):(.*)$/);
      if (m) fields[m[1]] = m[2].trim();
    }
    const fw = fields.FIRMWARE_NAME?.replace(/\s+SOURCE_CODE_URL.*$/, '');
    if (fw || fields.MACHINE_TYPE) {
      this.state.deviceInfo = {
        hostname: fields.MACHINE_TYPE || 'Marlin printer', machine_model: fields.MACHINE_TYPE || 'Marlin',
        hardware_version: fields.EXTRUDER_COUNT ? `${fields.EXTRUDER_COUNT} extruder(s)` : undefined,
        software_version: { ota_version: fw }, protocol_version: fields.PROTOCOL_VERSION, serialPort: this.cfg?.serialPort,
      };
      this.state.emit('change');
    }
  }

  _onFirmwareError(line) {
    this.state.addEvent('error', line);
    if (!FATAL.test(line)) return;
    this.halted = true;
    this._failQueues(new HttpError(503, `Printer halted: ${line}`));
    if (this.job) { this.job.cancelled = true; this.job.gate?.(); this.job = null; }
    // one delta, so the job is recorded as failed (not completed)
    this.state.mergeDelta({
      machine_status: { status: 999, sub_status: 0, exception_status: [{ code: 'MARLIN', description: line }] },
      print_status: { state: '', filename: '' },
    });
  }

  _term(dir, text) {
    const e = { ts: new Date(), dir, text };
    this.terminal.push(e);
    if (this.terminal.length > 500) this.terminal.shift();
    this.emit('terminal', e);
  }

  /** Queue a line; resolves with the response lines once "ok" arrives. */
  _send(line, { priority = false, quiet = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ready || !this.transport) return reject(new HttpError(503, 'Printer is not connected', 'NOT_CONNECTED'));
      if (this.halted) return reject(new HttpError(503, 'Printer is halted; reset or power-cycle it', 'HALTED'));
      (priority ? this.high : this.normal).push({ line, quiet, resolve, reject, lines: [] });
      this._pump();
    });
  }

  _pump() {
    if (this.inflight || !this.ready || !this.transport) return;
    const it = this.high.shift() || this.normal.shift();
    if (!it) return;
    this.inflight = it;
    it.sentAt = Date.now();
    this.lastRx = Date.now();
    if (!it.quiet) this._term('tx', it.line);
    try {
      this.transport.write(`${it.line}\n`);
    } catch (e) {
      this.inflight = null;
      it.reject(new HttpError(502, `Serial write failed: ${e.message}`));
      this._dropLink('write failed');
    }
  }

  _tick() {
    if (!this.ready) return;
    // stalled firmware: nothing received for a long time while a command is outstanding
    if (this.inflight && Date.now() - Math.max(this.lastRx, this.inflight.sentAt) > this.inactivityMs) {
      this.state.addEvent('error', `No response from printer to "${this.inflight.line}"`);
      return this._dropLink('command timeout');
    }
    this._poll();
  }

  _poll() {
    if (!this.ready || this.halted || this.pendingPoll) return;
    this.pendingPoll = true;
    const cmds = ['M105'];
    if (this.pollN++ % 2 === 0 && !this.job) cmds.push('M114'); // position only when idle
    Promise.all(cmds.map((c) => this._send(c, { priority: true, quiet: true }))).catch(() => {}).finally(() => { this.pendingPoll = false; });
  }

  requireReady() {
    if (!this.state.connected) throw new HttpError(503, 'Printer is not connected', 'NOT_CONNECTED');
    if (this.halted) throw new HttpError(503, 'Printer is halted; reset or power-cycle it', 'HALTED');
  }

  _requireIdle() {
    this.requireReady();
    if (this.job) throw new HttpError(409, 'Printer is busy printing');
  }

  // ---- commands ---------------------------------------------------------------------------
  async home(axes = 'xyz') {
    this._requireIdle();
    const a = String(axes).toLowerCase();
    const all = a.includes('x') && a.includes('y') && a.includes('z');
    await this._send(all ? 'G28' : `G28 ${[...a].map((c) => c.toUpperCase()).join(' ')}`, { priority: true });
    const cur = new Set((this.state.full.tool_head?.homed_axes || '').split(''));
    for (const c of a) cur.add(c);
    this.state.mergeDelta({ tool_head: { homed_axes: [...cur].join('') } });
  }

  async jog(axis, distance) {
    this._requireIdle();
    const feed = axis === 'z' ? 600 : 3000;
    await this._send('G91', { priority: true });
    try {
      await this._send(`G1 ${axis.toUpperCase()}${distance} F${feed}`, { priority: true });
    } finally {
      await this._send('G90', { priority: true }).catch(() => {});
    }
    await this._send('M400', { priority: true }).catch(() => {});
    this._send('M114', { priority: true, quiet: true }).catch(() => {});
  }

  async setTemperature({ nozzle, bed }) {
    this.requireReady();
    if (nozzle !== undefined) {
      await this._send(`M104 S${Math.round(nozzle)}`, { priority: true });
      this.state.mergeDelta({ extruder: { target: Math.round(nozzle) } });
    }
    if (bed !== undefined) {
      await this._send(`M140 S${Math.round(bed)}`, { priority: true });
      this.state.mergeDelta({ heater_bed: { target: Math.round(bed) } });
    }
  }

  async setFan(name, speed) {
    this.requireReady();
    if (name !== 'fan') throw new HttpError(501, 'This printer only has a part-cooling fan');
    const pct = Math.max(0, Math.min(100, Math.round(speed)));
    await this._send(pct === 0 ? 'M107' : `M106 S${Math.round((pct * 255) / 100)}`, { priority: true });
    this.state.mergeDelta({ fans: { fan: { speed: pct } } });
  }

  async setLed() { throw new HttpError(501, 'This printer has no controllable light'); }
  async setSpeedMode() { throw new HttpError(501, 'Speed modes are not available on this printer'); }
  async setAutoRefill() { throw new HttpError(501, 'Not supported on this printer'); }
  async refreshCanvas() { throw new HttpError(501, 'Not supported on this printer'); }
  async printerHistory() { throw new HttpError(501, 'Not supported on this printer'); }

  /** Manual G-code from the terminal. Returns the printer's reply lines. */
  async sendRaw(line) {
    this.requireReady();
    const l = String(line || '').trim();
    if (!l || l.length > 200 || /[\r\n]/.test(l)) throw new HttpError(400, 'Invalid G-code line');
    if (/^M112\b/i.test(l)) return this.emergencyStop();
    const lines = await this._send(l, { priority: true });
    return lines.filter((x) => !/^ok\b/i.test(x) || x.length > 2);
  }

  /** M112: written straight to the port, bypassing the queue. The firmware halts until reset. */
  async emergencyStop() {
    if (!this.transport) throw new HttpError(503, 'Printer is not connected', 'NOT_CONNECTED');
    try { this.transport.write('M112\n'); } catch { /* port may already be gone */ }
    this._term('tx', 'M112');
    this.halted = true;
    this._failQueues(new HttpError(503, 'Emergency stop'));
    if (this.job) { this.job.cancelled = true; this.job.gate?.(); this.job = null; }
    this.state.mergeDelta({ machine_status: { status: 19, sub_status: 0 }, print_status: { state: '', filename: '' } });
    return [];
  }

  // ---- printing ---------------------------------------------------------------------------
  async startPrint({ filename }) {
    this._requireIdle();
    const file = this._filePath(filename);
    let st;
    try { st = await fs.promises.stat(file); } catch { throw new HttpError(404, 'File not found'); }
    const job = { filename: path.basename(file), file, size: st.size, sent: 0, layer: 0, startedAt: Date.now(),
      pausedMs: 0, pausedAt: 0, paused: false, cancelled: false, gate: null, lastUpdate: 0 };
    this.job = job;
    this.state.mergeDelta({
      machine_status: { status: 1, sub_status: 0, progress: 0, exception_status: [] },
      print_status: { filename: job.filename, state: 'printing', uuid: '', current_layer: 0, print_duration: 0 },
    });
    this._runJob(job);
  }

  _elapsed(job) {
    const paused = job.pausedMs + (job.paused ? Date.now() - job.pausedAt : 0);
    return Math.max(0, (Date.now() - job.startedAt - paused) / 1000);
  }

  _progress(job, force = false) {
    if (this.job !== job) return;
    if (!force && Date.now() - job.lastUpdate < 1000) return;
    job.lastUpdate = Date.now();
    const pct = Math.min(99, Math.floor((job.sent / Math.max(1, job.size)) * 100));
    const elapsed = this._elapsed(job);
    this.state.mergeDelta({
      machine_status: { progress: pct },
      print_status: { current_layer: job.layer, print_duration: elapsed, ...(pct > 1 ? { remaining_time_sec: Math.round((elapsed * (100 - pct)) / pct) } : {}) },
    });
  }

  async _runJob(job) {
    let rl;
    try {
      rl = readline.createInterface({ input: fs.createReadStream(job.file), crlfDelay: Infinity });
      for await (const raw of rl) {
        job.sent += Buffer.byteLength(raw) + 1;
        if (job.cancelled) break;
        while (job.paused && !job.cancelled) await new Promise((r) => { job.gate = r; });
        if (job.cancelled) break;
        const lm = raw.match(/^;\s*(?:LAYER_CHANGE|LAYER:\s*(\d+))/);
        if (lm) job.layer = lm[1] !== undefined ? Number(lm[1]) + 1 : job.layer + 1;
        const line = raw.replace(/;.*$/, '').trim();
        if (!line) { this._progress(job); continue; }
        await this._send(line);
        this._progress(job);
      }
      rl.close();
      if (job.cancelled || this.job !== job) return;
      await this._send('M400');
      if (this.job !== job) return;
      this._progress(job, true);
      this.job = null;
      this.state.mergeDelta({
        machine_status: { status: 16, sub_status: 0, progress: 100 },
        print_status: { state: '', filename: '', print_duration: this._elapsed(job) },
      });
    } catch (e) {
      rl?.close();
      if (job.cancelled || this.job !== job) return; // cancelled, halted or disconnected: already handled
      log.warn('print failed:', e.message);
      this.job = null;
      this.state.addEvent('error', `Print failed: ${e.message}`);
      this.state.mergeDelta({
        machine_status: { status: 999, sub_status: 0, exception_status: [{ code: 'PRINT', description: e.message }] },
        print_status: { state: '', filename: '' },
      });
    }
  }

  _gcodeLines(text) {
    return String(text || '').split(/\r?\n/).map((l) => l.replace(/;.*$/, '').trim()).filter(Boolean);
  }

  async pause() {
    this.requireReady();
    const job = this.job;
    if (!job || job.paused) throw new HttpError(409, 'No running print to pause');
    job.paused = true;
    job.pausedAt = Date.now();
    this.state.mergeDelta({ machine_status: { status: 2, sub_status: 0 }, print_status: { state: 'paused' } });
    for (const l of this._gcodeLines(this.cfg?.pauseGcode)) await this._send(l, { priority: true });
  }

  async resume() {
    this.requireReady();
    const job = this.job;
    if (!job || !job.paused) throw new HttpError(409, 'No paused print to resume');
    for (const l of this._gcodeLines(this.cfg?.resumeGcode)) await this._send(l, { priority: true });
    job.pausedMs += Date.now() - job.pausedAt;
    job.paused = false;
    this.state.mergeDelta({ machine_status: { status: 1, sub_status: 0 }, print_status: { state: 'printing' } });
    job.gate?.();
  }

  async stopPrint() {
    this.requireReady();
    const job = this.job;
    if (!job) throw new HttpError(409, 'No print is running');
    job.cancelled = true;
    this.job = null;
    job.gate?.();
    const dropped = this.normal.splice(0);
    for (const it of dropped) it.reject(new HttpError(409, 'Print cancelled'));
    this.state.mergeDelta({ machine_status: { status: 4, sub_status: 0 }, print_status: { state: '', filename: '' } });
    for (const l of this._gcodeLines(this.cfg?.cancelGcode)) await this._send(l, { priority: true }).catch(() => {});
  }

  // ---- files (stored on the host running this app) ----------------------------------------
  _dir() { return path.join(this.dataDir, 'files', String(this.cfg?.id || 'default')); }

  _filePath(filename) {
    const base = path.basename(String(filename || ''));
    if (!base || !GCODE_EXTS.some((e) => base.toLowerCase().endsWith(e))) throw new HttpError(400, 'Invalid file name');
    return path.join(this._dir(), base);
  }

  async listFiles() {
    try {
      const names = (await fs.promises.readdir(this._dir())).filter((n) => GCODE_EXTS.some((e) => n.toLowerCase().endsWith(e)));
      const out = await Promise.all(names.map(async (n) => {
        const st = await fs.promises.stat(path.join(this._dir(), n));
        return { file_name: n, size: st.size, modified: Math.floor(st.mtimeMs / 1000) };
      }));
      return out.sort((a, b) => b.modified - a.modified);
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  async getThumbnail() { return ''; }

  async fileInfo(filename) {
    const st = await fs.promises.stat(this._filePath(filename)).catch(() => null);
    if (!st) throw new HttpError(404, 'File not found');
    return { file_name: path.basename(filename), size: st.size };
  }

  async receiveFile({ filePath, filename }) {
    await fs.promises.mkdir(this._dir(), { recursive: true });
    const dest = this._filePath(filename);
    await fs.promises.copyFile(filePath, dest);
    const st = await fs.promises.stat(dest);
    return { bytes: st.size };
  }

  async deleteFile(filename) {
    const file = this._filePath(filename);
    if (this.job && this.job.file === file) throw new HttpError(409, 'File is being printed');
    try { await fs.promises.unlink(file); } catch (e) {
      if (e.code === 'ENOENT') throw new HttpError(404, 'File not found');
      throw e;
    }
  }
}
