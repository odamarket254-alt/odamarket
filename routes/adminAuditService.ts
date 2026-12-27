import { SupabaseClient } from '@supabase/supabase-js';
import { redactSensitiveData } from '../src/lib/errorMapper.js';

export interface AuditActor {
  userId?: string | null;
  email?: string | null;
  name?: string | null;
  role?: string | null;
}

export interface AdminAuditEntryInput {
  actor?: AuditActor;
  action: string;
  module: string;
  entityType: string;
  entityId?: string | null;
  entityLabel?: string | null;
  status?: 'success' | 'denied' | 'failed';
  previousValues?: Record<string, any> | null;
  newValues?: Record<string, any> | null;
  changedFields?: string[];
  metadata?: Record<string, any>;
  ipAddress?: string | null;
  userAgent?: string | null;
  source?: string;
}

const DEFAULT_IGNORED_DIFF_KEYS = new Set([
  'updated_at',
  'created_at',
  'last_active_at',
  'password',
  'service_role_key',
  'encrypted_session',
  'otp_hash',
  'challenge_token_hash'
]);

export function sanitizeAuditPayload(
  obj: Record<string, any> | null | undefined
): Record<string, any> | null {
  if (!obj || typeof obj !== 'object') return null;
  const redacted = redactSensitiveData(obj) as Record<string, any>;
  const cleaned: Record<string, any> = {};
  for (const [k, v] of Object.entries(redacted)) {
    const lk = k.toLowerCase();
    if (
      lk.includes('secret') ||
      lk.includes('password') ||
      lk.includes('private_key') ||
      lk.includes('service_role') ||
      lk.includes('api_key') ||
      lk.includes('token_hash')
    ) {
      cleaned[k] = '[REDACTED]';
    } else {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

export function computeAuditDiff(
  previousValues: Record<string, any> | null | undefined,
  newValues: Record<string, any> | null | undefined,
  extraIgnoreKeys: string[] = []
): {
  changedFields: string[];
  prevDiff: Record<string, any> | null;
  nextDiff: Record<string, any> | null;
} {
  const prevClean = sanitizeAuditPayload(previousValues) || {};
  const nextClean = sanitizeAuditPayload(newValues) || {};
  const ignored = new Set([...DEFAULT_IGNORED_DIFF_KEYS, ...extraIgnoreKeys]);
  const allKeys = new Set([...Object.keys(prevClean), ...Object.keys(nextClean)]);

  const changedFields: string[] = [];
  const prevDiff: Record<string, any> = {};
  const nextDiff: Record<string, any> = {};

  for (const key of allKeys) {
    if (ignored.has(key)) continue;
    const oldVal = prevClean[key];
    const newVal = nextClean[key];
    if (JSON.stringify(oldVal ?? null) !== JSON.stringify(newVal ?? null)) {
      changedFields.push(key);
      if (oldVal !== undefined) prevDiff[key] = oldVal;
      if (newVal !== undefined) nextDiff[key] = newVal;
    }
  }

  return {
    changedFields,
    prevDiff: Object.keys(prevDiff).length > 0 ? prevDiff : null,
    nextDiff: Object.keys(nextDiff).length > 0 ? nextDiff : null
  };
}

export async function recordAdminAuditLog(
  supabase: SupabaseClient,
  entry: AdminAuditEntryInput
): Promise<boolean> {
  try {
    const { changedFields, prevDiff, nextDiff } =
      entry.previousValues && entry.newValues
        ? computeAuditDiff(entry.previousValues, entry.newValues)
        : {
            changedFields:
              entry.changedFields ||
              (entry.newValues ? Object.keys(entry.newValues) : []),
            prevDiff: sanitizeAuditPayload(entry.previousValues),
            nextDiff: sanitizeAuditPayload(entry.newValues)
          };

    const row = {
      actor_user_id: entry.actor?.userId || null,
      actor_email: entry.actor?.email || null,
      actor_name: entry.actor?.name || null,
      actor_role: entry.actor?.role || null,
      action: entry.action,
      module: entry.module,
      entity_type: entry.entityType,
      entity_id: entry.entityId ? String(entry.entityId) : null,
      entity_label: entry.entityLabel ? String(entry.entityLabel) : null,
      status: entry.status || 'success',
      previous_values: prevDiff,
      new_values: nextDiff,
      changed_fields: changedFields,
      metadata: sanitizeAuditPayload(entry.metadata) || {},
      ip_address: entry.ipAddress || null,
      user_agent: entry.userAgent ? String(entry.userAgent).slice(0, 300) : null,
      source: entry.source || 'api'
    };

    const { error } = await supabase.from('admin_audit_logs').insert(row);
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        return false;
      }
      console.warn('[AdminAudit] Failed to insert audit log:', error.message);
      return false;
    }
    return true;
  } catch (err: any) {
    console.warn('[AdminAudit] Exception recording audit log:', err?.message || err);
    return false;
  }
}

export function extractRequestAuditMeta(req: any): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const fwd = req?.headers?.['x-forwarded-for'];
  const rawIp =
    (typeof fwd === 'string' ? fwd.split(',')[0].trim() : null) ||
    req?.ip ||
    req?.socket?.remoteAddress ||
    null;
  const userAgent =
    typeof req?.headers?.['user-agent'] === 'string'
      ? req.headers['user-agent']
      : null;
  return { ipAddress: rawIp, userAgent };
}
