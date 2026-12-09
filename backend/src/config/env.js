import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dataDir, { recursive: true });

// Secrets come from env; if missing they are generated once and persisted in DATA_DIR
// so a first run "just works" (Docker volume / Electron). Set them explicitly in production.
const secretsFile = path.join(dataDir, 'secrets.json');
let stored = {};
try {
  stored = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
} catch {
  /* first run */
}
let dirty = false;
function secret(name) {
  if (process.env[name]) return process.env[name];
  if (!stored[name]) {
    stored[name] = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }
  return stored[name];
}

const bool = (v, d) => (v === undefined ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

export const env = {
  port: Number(process.env.PORT || 8484),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/cc2control',
  dataDir,
  uploadTmpDir: path.join(dataDir, 'tmp'),
  appSecretKey: secret('APP_SECRET_KEY'),
  jwtAccessSecret: secret('JWT_ACCESS_SECRET'),
  jwtRefreshSecret: secret('JWT_REFRESH_SECRET'),
  accessTtlSec: Number(process.env.ACCESS_TOKEN_TTL_SEC || 15 * 60),
  refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS || 14),
  cookieSecure: bool(process.env.COOKIE_SECURE, false),
  corsOrigin: process.env.CORS_ORIGIN || '',
  frontendDir: process.env.FRONTEND_DIR || path.resolve('../frontend/dist'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 1024) * 1024 * 1024,
  logLevel: process.env.LOG_LEVEL || 'info',
  trustProxy: bool(process.env.TRUST_PROXY, false),
};

if (dirty) {
  fs.writeFileSync(secretsFile, JSON.stringify(stored, null, 2), { mode: 0o600 });
}
fs.mkdirSync(env.uploadTmpDir, { recursive: true });
