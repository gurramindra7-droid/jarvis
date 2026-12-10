import AuditEvent from '../models/AuditEvent.js';
import { clientIp } from '../utils/http.js';

/**
 * Record a security event. Never throws (auditing must not break the request), never stores content.
 * audit(req, 'doc.deleted', { type: 'document', id, label }, { meta })
 */
export async function audit(req, action, target = {}, { outcome = 'success', meta, company, actor } = {}) {
  try {
    const ctx = req?.ctx;
    await AuditEvent.create({
      company: company || ctx?.company?._id,
      actor: actor?._id || ctx?.user?._id,
      actorEmail: actor?.email || ctx?.user?.email,
      action,
      targetType: target.type,
      targetId: target.id ? String(target.id) : undefined,
      targetLabel: target.label ? String(target.label).slice(0, 200) : undefined,
      outcome,
      meta,
      ip: req ? clientIp(req) : undefined,
    });
  } catch (err) {
    console.error('[audit] failed to record', action, err.message);
  }
}
