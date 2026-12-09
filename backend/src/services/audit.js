import { AuditLog } from '../db/models/index.js';
export async function audit(req, action, target = '', detail = undefined) {
  try {
    await AuditLog.create({
      userId: req.user?.id, username: req.user?.username, action, target, ip: req.ip, detail,
    });
  } catch { /* auditing must never break a request */ }
}
