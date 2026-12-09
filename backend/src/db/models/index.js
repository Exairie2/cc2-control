import mongoose from 'mongoose';
const { Schema, model } = mongoose;

export const User = model('User', new Schema({
  username: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'operator', 'viewer'], default: 'viewer' },
  disabled: { type: Boolean, default: false },
  lastLoginAt: Date,
}, { timestamps: true }));

export const RefreshToken = model('RefreshToken', new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  familyId: { type: String, index: true },
  tokenHash: { type: String, unique: true },
  expiresAt: { type: Date, index: { expires: 0 } },
  usedAt: Date,
  revokedAt: Date,
  userAgent: String,
  ip: String,
}, { timestamps: true }));

export const Printer = model('Printer', new Schema({
  name: { type: String, default: 'Elegoo CC2' },
  kind: { type: String, enum: ['cc2', 'marlin'], default: 'cc2' },
  // Marlin (USB serial) printers
  serialPort: { type: String, default: '' },
  baudRate: { type: Number, default: 0 }, // 0 = auto-detect
  cancelGcode: { type: String, default: 'M104 S0\nM140 S0\nM107' },
  pauseGcode: { type: String, default: '' },
  resumeGcode: { type: String, default: '' },
  cameraUrl: { type: String, default: '' },
  ip: { type: String, default: '' },
  printerId: { type: String, default: '' },
  clientId: { type: String, default: '' },
  mqttUsername: { type: String, default: 'elegoo' },
  mqttPasswordEnc: { type: String, default: '' },
  transport: { type: String, enum: ['tcp', 'ws'], default: 'tcp' },
  cameraEnabled: { type: Boolean, default: true },
  cameraPort: { type: Number, default: 8080 },
  model: String,
  serial: String,
  firmware: String,
  printDefaults: {
    plate: { type: String, enum: ['textured', 'smooth'], default: 'textured' },
    timelapse: { type: Boolean, default: false },
    bedlevelForce: { type: Boolean, default: true },
  },
}, { timestamps: true }));

export const PrintJob = model('PrintJob', new Schema({
  printerId: String,
  printerRef: { type: String, index: true },
  filename: String,
  uuid: String,
  startedAt: { type: Date, index: true },
  endedAt: Date,
  result: { type: String, enum: ['printing', 'completed', 'canceled', 'failed'], default: 'printing' },
  durationSec: Number,
  totalLayers: Number,
  lastLayer: Number,
  source: { type: String, default: 'printer' },
}, { timestamps: true }));

export const Event = model('Event', new Schema({
  printerId: String,
  printerRef: { type: String, index: true },
  ts: { type: Date, default: Date.now, index: true },
  kind: String,
  message: String,
  data: Schema.Types.Mixed,
}));

export const ApiKey = model('ApiKey', new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  printerId: { type: Schema.Types.ObjectId, ref: 'Printer' }, // which printer slicer uploads go to (default: first)
  name: String,
  prefix: { type: String, index: true },
  keyHash: { type: String, unique: true },
  scope: { type: String, enum: ['upload', 'upload+print'], default: 'upload' },
  lastUsedAt: Date,
  lastUsedIp: String,
  revokedAt: Date,
}, { timestamps: true }));

export const AuditLog = model('AuditLog', new Schema({
  ts: { type: Date, default: Date.now, index: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User' },
  username: String,
  action: String,
  target: String,
  ip: String,
  detail: Schema.Types.Mixed,
}));
