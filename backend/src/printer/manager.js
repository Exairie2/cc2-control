import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import mqtt from 'mqtt';
import { decryptSecret } from '../auth/crypto.js';
import { logger } from '../util/log.js';
import { HttpError } from '../util/errors.js';
import { DISCOVERY_TOPICS, M, printerIdFromTopic, topics } from './protocol.js';
import { PrinterState } from './state.js';
import { uploadToPrinter } from './upload.js';

const log = logger('printer');
const rid = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);

export class PrinterManager extends EventEmitter {
  constructor() {
    super();
    this.kind = 'cc2';
    this.state = new PrinterState();
    this.state.kind = 'cc2';
    this.state.caps = {
      led: true, speedMode: true, canvas: true, thumbnails: true, terminal: false, deleteFiles: false,
      emergencyStop: false, fans: ['fan', 'aux_fan', 'box_fan'], temperatureWhilePrinting: true, uploadExts: ['.gcode'],
    };
    this.uploadPort = 80; // overridable in tests
    this.cfg = null;
    this.client = null;
    this.registered = false;
    this.pending = new Map();
    this.rpcSeq = 10_000;
    this.preReg = [];
    this.backoff = 2;
    this.running = false;
    this.timers = [];
    this.lastFrame = 0;
    this.lastStatusPush = 0;
    this.fileListBusy = null;
    this.state.on('event', (e) => this.emit('event', e));
    this.state.on('job', (j) => this.emit('job', j));
  }

  /** cfg: { ip, printerId, mqttUsername, password, transport, onDiscovered(id) } */
  async start(cfg) {
    await this.stop();
    this.cfg = cfg;
    if (!cfg.ip || !cfg.password) {
      log.info('printer not configured; manager idle');
      return;
    }
    this.running = true;
    this.backoff = 2;
    this._connect();
  }

  async stop() {
    this.running = false;
    for (const t of this.timers) clearTimeout(t), clearInterval(t);
    this.timers = [];
    this._failPending(new HttpError(503, 'Printer link stopped'));
    if (this.client) {
      const c = this.client;
      this.client = null;
      await new Promise((r) => c.end(true, {}, r));
    }
    this.registered = false;
    this.state.setConnected(false);
  }

  static fromDoc(doc) {
    return {
      ip: doc.ip, printerId: doc.printerId, mqttUsername: doc.mqttUsername || 'elegoo',
      password: doc.mqttPasswordEnc ? decryptSecret(doc.mqttPasswordEnc) : '', transport: doc.transport || 'tcp',
    };
  }

  _url() {
    return this.cfg.transport === 'ws' ? `ws://${this.cfg.ip}:9001/` : `mqtt://${this.cfg.ip}:1883`;
  }

  _opts(clientId) {
    return {
      clientId, username: this.cfg.mqttUsername, password: this.cfg.password, protocolVersion: 4,
      keepalive: 60, clean: true, reconnectPeriod: 0, connectTimeout: 8000,
      ...(this.cfg.transport === 'ws' ? { wsOptions: { protocols: ['mqttv3.1'] } } : {}),
    };
  }

  /** One-off: connect and learn the printer id from broker traffic. */
  static discover({ ip, username = 'elegoo', password, transport = 'tcp', timeoutMs = 5000, port = 1883 }) {
    return new Promise((resolve, reject) => {
      const url = transport === 'ws' ? `ws://${ip}:${port === 1883 ? 9001 : port}/` : `mqtt://${ip}:${port}`;
      const c = mqtt.connect(url, {
        clientId: `cc2_disc_${rid(4)}`, username, password, protocolVersion: 4, reconnectPeriod: 0, connectTimeout: 5000,
        ...(transport === 'ws' ? { wsOptions: { protocols: ['mqttv3.1'] } } : {}),
      });
      const done = (err, id) => { clearTimeout(t); c.end(true); err ? reject(err) : resolve(id); };
      const t = setTimeout(() => done(new HttpError(504, 'Timed out waiting for printer traffic')), timeoutMs);
      c.on('connect', () => c.subscribe(DISCOVERY_TOPICS, { qos: 0 }));
      c.on('message', (topic) => { const id = printerIdFromTopic(topic); if (id) done(null, id); });
      c.on('error', (e) => done(new HttpError(502, `MQTT connect failed: ${e.message}`)));
    });
  }

  async _connect() {
    if (!this.running) return;
    try {
      if (!this.cfg.printerId) {
        this.cfg.printerId = await PrinterManager.discover({
          ip: this.cfg.ip, username: this.cfg.mqttUsername, password: this.cfg.password,
          transport: this.cfg.transport, timeoutMs: 8000,
        });
        log.info('discovered printer id', this.cfg.printerId);
        await this.cfg.onDiscovered?.(this.cfg.printerId);
      }
    } catch (e) {
      log.warn('discovery failed:', e.message);
      return this._scheduleReconnect();
    }
    if (!this.running) return;

    const clientId = `cc2_${rid(6)}`;
    const t = topics(this.cfg.printerId, clientId);
    this.t = t;
    this.clientId = clientId;
    log.info(`connecting ${this._url()} as ${clientId}`);
    const c = mqtt.connect(this._url(), this._opts(clientId));
    this.client = c;
    this.registered = false;

    c.on('connect', () => {
      c.subscribe([t.registerResponse, t.response], { qos: 1 });
      c.subscribe(t.status, { qos: 0 });
      c.publish(t.register, JSON.stringify({ client_id: clientId, request_id: `${clientId}_req` }), { qos: 1 });
      this._arm();
    });
    c.on('message', (topic, payload) => this._onMessage(t, topic, payload));
    c.on('error', (e) => log.warn('mqtt error:', e.message));
    c.on('close', () => {
      if (this.client !== c) return;
      this._onDown('connection closed');
    });
  }

  _arm() {
    for (const x of this.timers) clearTimeout(x), clearInterval(x);
    this.timers = [];
    this.lastFrame = Date.now();
    this.lastStatusPush = Date.now();
    // registration deadline
    this.timers.push(setTimeout(() => { if (!this.registered) this._kill('registration timeout'); }, 10_000));
    // heartbeat + watchdog
    this.timers.push(setInterval(() => {
      if (!this.registered) return;
      this.client?.publish(this.t.request, JSON.stringify({ type: 'PING' }), { qos: 0 });
      if (Date.now() - this.lastFrame > 30_000) return this._kill('receive watchdog (30s)');
      if (Date.now() - this.lastStatusPush > 60_000) {
        this.lastStatusPush = Date.now();
        this._send(M.GET_FULL_STATUS).catch(() => {});
      }
    }, 10_000));
  }

  _kill(reason) {
    log.warn('dropping link:', reason);
    this.client?.end(true);
  }

  _onDown(reason) {
    log.warn('link down:', reason);
    for (const x of this.timers) clearTimeout(x), clearInterval(x);
    this.timers = [];
    this.registered = false;
    this.client = null;
    this._failPending(new HttpError(503, 'Printer disconnected'));
    this.state.setConnected(false);
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (!this.running) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30);
    log.info(`reconnecting in ${wait}s`);
    this.timers.push(setTimeout(() => this._connect(), wait * 1000));
  }

  _failPending(err) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  async _onMessage(t, topic, payload) {
    this.lastFrame = Date.now();
    let msg;
    const text = payload.toString('utf8');
    try { msg = JSON.parse(text); } catch { return; }
    // LOG_LEVEL=debug prints raw printer traffic (needed to diagnose status mapping on real hardware)
    if (msg.type !== 'PING' && msg.type !== 'PONG') log.debug('rx', topic, text.length > 4000 ? `${text.slice(0, 4000)}…` : text);

    if (topic === t.registerResponse) {
      if (msg.error === 'ok') {
        this.registered = true;
        this.backoff = 2;
        this.state.setConnected(true);
        log.info('registered with printer');
        for (const q of this.preReg.splice(0)) this._publish(q.id, q.method, q.params);
        this._send(M.GET_DEVICE_INFO, {}).then((d) => {
          this.state.deviceInfo = d;
          this.emit('deviceInfo', d);
          this.state.emit('change');
        }).catch(() => {});
        this._send(M.GET_FULL_STATUS).then((d) => this.state.seed(d?.status ?? d)).catch((e) => log.warn('full status failed', e.message));
        this._send(M.GET_AMS_INFO, {}).then((d) => { this.state.canvas = d?.canvas_info ?? d; this.state.emit('change'); }).catch(() => {});
      } else {
        log.error('registration rejected:', msg.error);
        this.emit('authError', msg.error);
        this._kill(`registration rejected: ${msg.error}`);
      }
      return;
    }

    if (topic === t.status) {
      if (msg.type === 'PING' || msg.type === 'PONG') return;
      if (msg.method === M.STATUS_PUSH && msg.result) {
        this.lastStatusPush = Date.now();
        this.state.mergeDelta(msg.result);
        this._maybeThumb();
      }
      return;
    }

    if (topic === t.response && msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      const r = msg.result ?? {};
      const code = r.error_code ?? 0;
      if (code !== 0) {
        p.reject(Object.assign(new HttpError(502, `Printer rejected method ${msg.method ?? p.method} (error_code ${code})`, 'PRINTER_ERROR'), { printerCode: code }));
      } else {
        p.resolve(r);
      }
    }
  }

  _maybeThumb() {
    const f = this.state.full.print_status?.filename;
    if (!f || this.state.thumbnails.has(f) || this._thumbFor === f) return;
    if (!['printing', 'paused'].includes(this.state.printState)) return;
    this._thumbFor = f;
    this.getThumbnail(f).catch(() => setTimeout(() => { this._thumbFor = null; }, 30_000));
  }

  _publish(id, method, params) {
    const body = params === undefined ? { id, method } : { id, method, params };
    this.client?.publish(this.t.request, JSON.stringify(body), { qos: 1 });
  }

  /** Send a request and await the correlated response. Queues (bounded) until registered. */
  _send(method, params, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
      if (!this.running || !this.client) return reject(new HttpError(503, 'Printer is not connected', 'NOT_CONNECTED'));
      const id = this.rpcSeq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpError(504, `Printer did not answer method ${method}`, 'RPC_TIMEOUT'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      if (!this.registered) {
        if (this.preReg.length >= 12) {
          this.pending.delete(id); clearTimeout(timer);
          return reject(new HttpError(503, 'Printer link busy, try again'));
        }
        this.preReg.push({ id, method, params });
      } else {
        this._publish(id, method, params);
      }
    });
  }

  requireReady() {
    if (!this.state.connected) throw new HttpError(503, 'Printer is not connected', 'NOT_CONNECTED');
  }

  // ---- commands (all await a real ack) ------------------------------------------------
  async pause() { this.requireReady(); return this._send(M.PAUSE_PRINT, undefined, 8000); }
  async resume() { this.requireReady(); return this._send(M.RESUME_PRINT, undefined, 8000); }
  async stopPrint() { this.requireReady(); return this._send(M.STOP_PRINT, undefined, 8000); }
  async setTemperature({ nozzle, bed }) {
    this.requireReady();
    // The CC2 takes one heater per request.
    if (nozzle !== undefined) await this._send(M.SET_TEMPERATURE, { extruder: nozzle }, 8000);
    if (bed !== undefined) await this._send(M.SET_TEMPERATURE, { heater_bed: bed }, 8000);
  }

  /** Put a G-code file on the printer (chunked HTTP upload). */
  async receiveFile({ filePath, filename, onProgress }) {
    if (!this.cfg?.ip) throw new HttpError(409, 'Printer is not configured');
    return uploadToPrinter({ ip: this.cfg.ip, token: this.cfg.password, filePath, filename, onProgress, port: this.uploadPort });
  }

  async deleteFile() { throw new HttpError(501, 'Deleting files is not supported for this printer'); }
  async sendRaw() { throw new HttpError(501, 'G-code terminal is not supported for this printer'); }
  async emergencyStop() { throw new HttpError(501, 'Emergency stop is not supported for this printer'); }

  async setLed(on) { this.requireReady(); return this._send(M.SET_LED, { power: on ? 1 : 0 }, 5000); }
  async setFan(name, speed) { this.requireReady(); return this._send(M.SET_FAN, { [name]: speed }, 5000); }
  async setSpeedMode(mode) { this.requireReady(); return this._send(M.SET_SPEED_MODE, { mode }, 5000); }
  async home(axes) { this.requireReady(); return this._send(M.HOME_AXES, { homed_axes: axes }, 20000); }
  async jog(axis, distance) { this.requireReady(); return this._send(M.JOG_AXIS, { axes: axis, distance }, 10000); }

  async startPrint({ filename, storage = 'local', plate = 'textured', timelapse = false, bedlevelForce = true, canvasId = 0, trayId = 0, slot = 0 }) {
    this.requireReady();
    if (this.state.printState !== 'idle') throw new HttpError(409, 'Printer is busy');
    await this.getThumbnail(filename, storage).catch(() => {}); // fetch before the print starts; often fails afterwards
    return this._send(M.START_PRINT, {
      filename, storage_media: storage,
      config: {
        bedlevel_force: bedlevelForce, delay_video: timelapse, print_layout: plate === 'smooth' ? 'B' : 'A',
        printer_check: true, slot_map: [{ canvas_id: canvasId, t: slot, tray_id: trayId }],
      },
    }, 15000);
  }

  async listFiles(storage = 'local', page = 1, pageSize = 50) {
    this.requireReady();
    if (this.fileListBusy) return this.fileListBusy; // one in-flight request avoids refresh stampedes
    this.fileListBusy = this._send(M.GET_FILE_LIST, { storage_media: storage, pageNumber: page, pageSize }, 15000)
      .then((r) => r.file_list ?? [])
      .finally(() => { this.fileListBusy = null; });
    return this.fileListBusy;
  }

  async getThumbnail(filename, storage = 'local') {
    const cached = this.state.thumbnails.get(filename);
    if (cached) return cached;
    this.requireReady();
    const r = await this._send(M.GET_FILE_THUMBNAIL, { storage_media: storage, file_name: filename }, 10000);
    if (r.thumbnail) {
      this.state.thumbnails.set(filename, r.thumbnail);
      if (this.state.thumbnails.size > 100) this.state.thumbnails.delete(this.state.thumbnails.keys().next().value);
      this.state.emit('change');
    }
    return r.thumbnail || '';
  }

  async fileInfo(filename, storage = 'local') { this.requireReady(); return this._send(M.GET_FILE_INFO, { storage_media: storage, file_name: filename }, 10000); }
  async printerHistory() { this.requireReady(); return this._send(M.GET_PRINT_HISTORY, undefined, 10000); }
  async refreshCanvas() { this.requireReady(); return this._send(M.GET_AMS_INFO, {}, 10000); }
  async setAutoRefill(enabled) { this.requireReady(); return this._send(M.SET_AMS_AUTO_REFILL, { auto_refill: enabled }, 5000); }
}
