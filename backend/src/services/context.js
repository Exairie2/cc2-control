import { encryptSecret } from '../auth/crypto.js';
import { Printer } from '../db/models/index.js';
import { PrinterManager } from '../printer/manager.js';

/** Holds the (single) printer config and its live manager. */
export class AppContext {
  constructor() {
    this.manager = new PrinterManager();
    this.printer = null;
  }

  async load() {
    this.printer = (await Printer.findOne().sort({ createdAt: 1 })) || null;
    return this.printer;
  }

  async startLink() {
    if (!this.printer) return;
    const cfg = PrinterManager.fromDoc(this.printer);
    cfg.onDiscovered = async (id) => {
      this.printer.printerId = id;
      await this.printer.save();
    };
    cfg.clientIdHint = this.printer.clientId;
    await this.manager.start(cfg);
  }

  async savePrinter(input) {
    const doc = this.printer || new Printer();
    const changedLink = ['ip', 'mqttUsername', 'transport'].some((k) => input[k] !== undefined && input[k] !== doc[k])
      || input.password !== undefined;
    for (const k of ['name', 'ip', 'mqttUsername', 'transport', 'cameraEnabled', 'cameraPort']) {
      if (input[k] !== undefined) doc[k] = input[k];
    }
    if (input.printerId !== undefined) doc.printerId = input.printerId;
    if (changedLink && input.printerId === undefined) doc.printerId = ''; // re-discover on a new device
    if (input.password) doc.mqttPasswordEnc = encryptSecret(input.password);
    if (input.printDefaults) doc.printDefaults = { ...doc.printDefaults?.toObject?.(), ...input.printDefaults };
    await doc.save();
    this.printer = doc;
    if (changedLink || !this.manager.running) await this.startLink();
    return doc;
  }

  publicPrinter() {
    const p = this.printer;
    if (!p) return null;
    return {
      id: String(p._id), name: p.name, ip: p.ip, printerId: p.printerId, mqttUsername: p.mqttUsername,
      transport: p.transport, hasPassword: Boolean(p.mqttPasswordEnc), cameraEnabled: p.cameraEnabled,
      cameraPort: p.cameraPort, printDefaults: p.printDefaults, model: p.model, serial: p.serial, firmware: p.firmware,
    };
  }
}
