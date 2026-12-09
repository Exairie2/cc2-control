import { EventEmitter } from 'node:events';

/** In-memory Marlin: answers "ok" per line, tracks temps/position, can inject errors. */
export class FakeMarlin extends EventEmitter {
  constructor({ resetOnOpen = false, respondFromBaud = 0 } = {}) {
    super();
    this.baud = 0;
    this.respondFromBaud = respondFromBaud;
    this.received = [];
    this.nozzle = { t: 21, target: 0 };
    this.bed = { t: 20, target: 0 };
    this.pos = { x: 0, y: 0, z: 0 };
    this.isOpen = false;
    this.latency = 0;
    this.holdOk = false;
    this.pending = [];
    void resetOnOpen;
  }

  open(cb) { this.isOpen = true; setImmediate(() => cb(null)); }
  close(cb) { this.isOpen = false; setImmediate(() => { this.emit('close'); cb?.(); }); }
  emitLine(s) { setTimeout(() => this.emit('data', Buffer.from(`${s}\n`)), this.latency); }

  write(data) {
    for (const line of String(data).split('\n').filter(Boolean)) {
      this.received.push(line);
      if (this.respondFromBaud && this.baud !== this.respondFromBaud) continue; // garbage at wrong baud: stay silent
      if (/^M112/.test(line)) { this.emitLine('Error:Printer halted. kill() called!'); continue; }
      const reply = this._handle(line);
      if (this.holdOk) { this.pending.push(reply); continue; }
      this._reply(reply);
    }
    return true;
  }

  _reply(lines) { for (const l of lines) this.emitLine(l); }
  releaseOk() { this.holdOk = false; for (const r of this.pending.splice(0)) this._reply(r); }

  _handle(line) {
    let m;
    if (/^M105/.test(line)) return [`ok T:${this.nozzle.t.toFixed(1)} /${this.nozzle.target.toFixed(1)} B:${this.bed.t.toFixed(1)} /${this.bed.target.toFixed(1)} @:0 B@:0`];
    if (/^M114/.test(line)) return [`X:${this.pos.x.toFixed(2)} Y:${this.pos.y.toFixed(2)} Z:${this.pos.z.toFixed(2)} E:0.00 Count X:0 Y:0 Z:0`, 'ok'];
    if (/^M115/.test(line)) return ['FIRMWARE_NAME:Marlin 2.0.9 (Github) SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Kobra 2 Neo EXTRUDER_COUNT:1', 'ok'];
    if ((m = line.match(/^M104 S(\d+)/))) { this.nozzle.target = Number(m[1]); this.nozzle.t = Number(m[1]); return ['ok']; }
    if ((m = line.match(/^M140 S(\d+)/))) { this.bed.target = Number(m[1]); this.bed.t = Number(m[1]); return ['ok']; }
    if (/^G28/.test(line)) { this.pos = { x: 0, y: 0, z: 0 }; return ['ok']; }
    return ['ok'];
  }
}
