import { EventEmitter } from 'node:events';
import path from 'node:path';
import { encryptSecret } from '../auth/crypto.js';
import { env } from '../config/env.js';
import { Printer } from '../db/models/index.js';
import { MarlinDriver } from '../printer/marlin.js';
import { PrinterManager } from '../printer/manager.js';
import { HttpError } from '../util/errors.js';
import { logger } from '../util/log.js';

const log = logger('registry');

/**
 * All configured printers (CC2 over MQTT, Marlin over USB serial), each with its own driver.
 * Emits: 'change'(id), 'event'(id, ev), 'terminal'(id, line), 'job'(id, job), 'list'().
 */
export class PrinterRegistry extends EventEmitter {
  constructor({ dataDir = env.dataDir } = {}) {
    super();
    this.dataDir = dataDir;
    this.entries = new Map(); // id -> { id, doc, driver, printDefaults() }
  }

  _makeDriver(doc) {
    return doc.kind === 'marlin' ? new MarlinDriver({ dataDir: this.dataDir }) : new PrinterManager();
  }

  _attach(doc) {
    const id = String(doc._id);
    const driver = this._makeDriver(doc);
    const entry = {
      id, doc, driver,
      printDefaults: () => doc.printDefaults?.toObject?.() ?? doc.printDefaults ?? {},
    };
    driver.state.on('change', () => this.emit('change', id));
    driver.on('event', (e) => this.emit('event', id, e));
    driver.on('terminal', (t) => this.emit('terminal', id, t));
    driver.on('job', (j) => this.emit('job', id, j));
    this.entries.set(id, entry);
    return entry;
  }

  async load() {
    const docs = await Printer.find().sort({ createdAt: 1 });
    for (const d of docs) this._attach(d);
    return docs.length;
  }

  async startAll() {
    for (const e of this.entries.values()) await this._startLink(e).catch((err) => log.warn('start failed', e.id, err.message));
  }

  async stopAll() {
    await Promise.all([...this.entries.values()].map((e) => e.driver.stop().catch(() => {})));
  }

  async _startLink(entry) {
    const { doc, driver } = entry;
    if (doc.kind === 'marlin') {
      await driver.start({
        id: entry.id, serialPort: doc.serialPort, baudRate: doc.baudRate,
        cancelGcode: doc.cancelGcode, pauseGcode: doc.pauseGcode, resumeGcode: doc.resumeGcode,
      });
      return;
    }
    const cfg = PrinterManager.fromDoc(doc);
    cfg.onDiscovered = async (pid) => { doc.printerId = pid; await doc.save(); };
    await driver.start(cfg);
  }

  list() { return [...this.entries.values()]; }
  primary() { return this.list()[0] ?? null; }
  get(id) { return this.entries.get(String(id)) ?? null; }

  /** Pick the printer for a request: X-Printer-Id header or ?printer=, else the first one. */
  resolve(req) {
    const id = req?.headers?.['x-printer-id'] || req?.query?.printer;
    if (id) {
      const e = this.get(id);
      if (!e) throw new HttpError(404, 'Unknown printer');
      return e;
    }
    const p = this.primary();
    if (!p) throw new HttpError(409, 'No printer configured yet', 'NO_PRINTER');
    return p;
  }

  async upsert(id, input) {
    let entry = id ? this.get(id) : null;
    if (id && !entry) throw new HttpError(404, 'Unknown printer');
    const doc = entry ? entry.doc : new Printer({ kind: input.kind || 'cc2' });
    let relink = !entry;

    const set = (k, v) => { if (v !== undefined && doc[k] !== v) { doc[k] = v; return true; } return false; };
    for (const k of ['name', 'cameraEnabled', 'cameraPort', 'cameraUrl']) set(k, input[k]);
    if (doc.kind === 'cc2') {
      for (const k of ['ip', 'mqttUsername', 'transport']) relink = set(k, input[k]) || relink;
      if (input.password) { doc.mqttPasswordEnc = encryptSecret(input.password); relink = true; }
      if (relink && doc.printerId && !input.printerId) doc.printerId = ''; // re-discover on a new device
    } else {
      for (const k of ['serialPort', 'baudRate']) relink = set(k, input[k]) || relink;
      for (const k of ['cancelGcode', 'pauseGcode', 'resumeGcode']) set(k, input[k]);
    }
    if (input.printDefaults) doc.printDefaults = { ...(doc.printDefaults?.toObject?.() ?? {}), ...input.printDefaults };
    await doc.save();

    if (!entry) entry = this._attach(doc);
    if (doc.kind === 'marlin' && !relink) {
      entry.driver.updateConfig({ cancelGcode: doc.cancelGcode, pauseGcode: doc.pauseGcode, resumeGcode: doc.resumeGcode });
    }
    if (relink || !entry.driver.running) await this._startLink(entry);
    this.emit('list');
    return entry;
  }

  async remove(id) {
    const entry = this.get(id);
    if (!entry) throw new HttpError(404, 'Unknown printer');
    await entry.driver.stop().catch(() => {});
    await entry.doc.deleteOne();
    this.entries.delete(entry.id);
    this.emit('list');
  }

  /** Never includes secrets. */
  publicPrinter(entry) {
    const { doc, driver } = entry;
    const s = driver.state;
    const base = {
      id: entry.id, kind: doc.kind || 'cc2', name: doc.name, cameraEnabled: doc.cameraEnabled, cameraPort: doc.cameraPort,
      cameraUrl: doc.cameraUrl || '', printDefaults: doc.printDefaults, caps: s.caps,
      connected: s.connected, phase: s.phase, running: driver.running,
    };
    if (doc.kind === 'marlin') {
      return { ...base, serialPort: doc.serialPort, baudRate: doc.baudRate, cancelGcode: doc.cancelGcode, pauseGcode: doc.pauseGcode, resumeGcode: doc.resumeGcode };
    }
    return { ...base, ip: doc.ip, printerId: doc.printerId, mqttUsername: doc.mqttUsername, transport: doc.transport, hasPassword: Boolean(doc.mqttPasswordEnc),
      model: doc.model, serial: doc.serial, firmware: doc.firmware };
  }

  publicList() { return this.list().map((e) => this.publicPrinter(e)); }

  filesDir(id) { return path.join(this.dataDir, 'files', String(id)); }
}
