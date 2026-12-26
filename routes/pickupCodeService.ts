import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

// Crockford-inspired unambiguous uppercase alphabet (no O/0 or I/1/L to avoid manual entry typos)
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function getPickupEncryptionKey(): Buffer {
  const secret =
    process.env.PICKUP_CODE_SECRET ||
    process.env.LOGIN_OTP_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'oda-market-pickup-code-fallback-dev-key';
  return crypto.createHash('sha256').update(`oda_pickup:${secret}`).digest();
}

export function normalizePickupCodeInput(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

export function formatPickupCodeDisplay(normalized: string): string {
  const clean = normalizePickupCodeInput(normalized);
  if (clean.length === 11 && clean.startsWith('PKP')) {
    return `PKP-${clean.slice(3, 7)}-${clean.slice(7, 11)}`;
  }
  if (clean.length === 8) {
    return `PKP-${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
  }
  return clean;
}

export function maskPickupCodeForAudit(raw: string): string {
  const clean = normalizePickupCodeInput(raw);
  if (!clean) return '***';
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 3)}****${clean.slice(-3)}`;
}

export function generateRawPickupCode(): string {
  const bytes = crypto.randomBytes(8);
  let body = '';
  for (let i = 0; i < 8; i++) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `PKP-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

function getPickupHashSecret(): string {
  return (
    process.env.PICKUP_CODE_SECRET ||
    process.env.LOGIN_OTP_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'oda-market-pickup-code-fallback-dev-key'
  );
}

export function computeLookupCodeHash(codeInput: string): string {
  const normalized = normalizePickupCodeInput(codeInput);
  return crypto
    .createHmac('sha256', `oda_pickup_lookup:${getPickupHashSecret()}`)
    .update(normalized)
    .digest('hex');
}

export function createPickupCodeRecord(): {
  plainCode: string;
  normalizedCode: string;
  salt: string;
  hash: string;
  ciphertext: string;
} {
  const plainCode = generateRawPickupCode();
  const normalizedCode = normalizePickupCodeInput(plainCode);
  const randomSalt = crypto.randomBytes(16).toString('hex');
  const saltedDigest = crypto
    .createHash('sha256')
    .update(`${randomSalt}:${normalizedCode}`)
    .digest('hex');
  const salt = `${randomSalt}:${saltedDigest}`;
  const hash = computeLookupCodeHash(normalizedCode);
  const ciphertext = encryptPickupCode(plainCode);
  return { plainCode, normalizedCode, salt, hash, ciphertext };
}

export function hashPickupCode(_salt: string, codeInput: string): string {
  return computeLookupCodeHash(codeInput);
}

export function encryptPickupCode(plainCode: string): string {
  const key = getPickupEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainCode, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPickupCode(ciphertext: string | null | undefined): string | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, encHex] = parts;
    const key = getPickupEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encHex, 'hex')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function verifyPickupCodeTimingSafe(
  submittedCode: string,
  salt: string | null | undefined,
  expectedHash: string | null | undefined
): boolean {
  if (!submittedCode || !expectedHash) return false;
  const normalized = normalizePickupCodeInput(submittedCode);
  const candidateLookup = computeLookupCodeHash(normalized);
  const candidateBuf = Buffer.from(candidateLookup, 'utf8');
  const expectedBuf = Buffer.from(String(expectedHash), 'utf8');
  if (candidateBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
    return false;
  }
  if (salt && salt.includes(':')) {
    const [randomSalt, expectedSalted] = salt.split(':');
    if (randomSalt && expectedSalted) {
      const candidateSalted = crypto
        .createHash('sha256')
        .update(`${randomSalt}:${normalized}`)
        .digest('hex');
      const sBuf1 = Buffer.from(candidateSalted, 'utf8');
      const sBuf2 = Buffer.from(expectedSalted, 'utf8');
      if (sBuf1.length !== sBuf2.length || !crypto.timingSafeEqual(sBuf1, sBuf2)) {
        return false;
      }
    }
  }
  return true;
}

export function maskPhoneNumber(rawPhone?: string | null): string {
  const phone = String(rawPhone || '').trim();
  if (!phone) return 'Not provided';
  const digits = phone.replace(/\D/g, '');
  if (digits.length >= 9) {
    const tail = digits.slice(-3);
    if (digits.startsWith('254') && digits.length >= 12) {
      return `+254 ${digits[3]}** ***${tail}`;
    }
    if (digits.startsWith('0') && digits.length >= 10) {
      return `${digits.slice(0, 2)}** ***${tail}`;
    }
    return `${digits.slice(0, 3)}***${tail}`;
  }
  if (phone.length <= 4) return '****';
  return `${phone.slice(0, 2)}***${phone.slice(-2)}`;
}

export function safeParseOrderNotes(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object') return { ...raw };
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

export function extractOrderPickupMeta(order: any): {
  pickupPointId: string | null;
  hash: string | null;
  salt: string | null;
  ciphertext: string | null;
  issuedAt: string | null;
  usedAt: string | null;
  invalidatedAt: string | null;
  collectionStatus: string | null;
  collectedAt: string | null;
} {
  const notes = safeParseOrderNotes(order?.notes);
  const meta = notes?._pickup_meta || {};
  return {
    pickupPointId: order?.pickup_point_id || notes?.pickupPointId || meta?.pickup_point_id || null,
    hash: order?.pickup_code_hash || meta?.hash || null,
    salt: order?.pickup_code_salt || meta?.salt || null,
    ciphertext: order?.pickup_code_ciphertext || meta?.ciphertext || null,
    issuedAt: order?.pickup_code_issued_at || meta?.issued_at || null,
    usedAt: order?.pickup_code_used_at || meta?.used_at || null,
    invalidatedAt: order?.pickup_code_invalidated_at || meta?.invalidated_at || null,
    collectionStatus: order?.pickup_collection_status || meta?.collection_status || null,
    collectedAt: order?.collected_at || meta?.collected_at || null,
  };
}

export function isMissingPickupColumnError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || err.details || err.hint || '').toLowerCase();
  const code = String(err.code || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    msg.includes('pickup_code_hash') ||
    msg.includes('pickup_collection_status') ||
    msg.includes('pickup_point_id') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

/**
 * Ensures an order has a cryptographically secure, unique pickup verification code once paid.
 * Reuses the existing active code for idempotent email resends.
 * Returns null if order is unpaid, cancelled, refunded, or already collected/invalidated.
 */
export async function ensureOrderPickupVerificationCode(
  supabase: SupabaseClient,
  order: any
): Promise<{ pickupCode: string | null; issuedAt?: string | null }> {
  if (!order?.id) return { pickupCode: null };

  const statusLower = String(order.status || '').toLowerCase().trim();
  const paymentLower = String(order.payment_status || '').toLowerCase().trim();
  const meta = extractOrderPickupMeta(order);

  const isPaid =
    paymentLower === 'success' ||
    ['processing', 'paid', 'confirmed', 'ready_for_pickup', 'packed', 'ready', 'out_for_delivery', 'shipped', 'delivered'].includes(statusLower);

  if (!isPaid || paymentLower === 'failed' || paymentLower === 'abandoned') {
    return { pickupCode: null };
  }

  if (
    statusLower === 'cancelled' ||
    statusLower === 'refunded' ||
    meta.collectionStatus === 'cancelled' ||
    meta.collectionStatus === 'collected' ||
    statusLower === 'delivered' ||
    Boolean(meta.collectedAt) ||
    Boolean(meta.usedAt) ||
    Boolean(meta.invalidatedAt)
  ) {
    return { pickupCode: null };
  }

  // Return existing active code if present and decryptable
  if (meta.hash && meta.salt && meta.ciphertext) {
    const existingPlain = decryptPickupCode(meta.ciphertext);
    if (existingPlain) {
      return { pickupCode: existingPlain, issuedAt: meta.issuedAt };
    }
  }

  const created = createPickupCodeRecord();
  const nowIso = new Date().toISOString();

  // Merge non-plaintext cryptographic metadata into orders.notes as resilient fallback too
  const parsedNotes = safeParseOrderNotes(order.notes);
  const nextNotes = {
    ...parsedNotes,
    _pickup_meta: {
      ...(parsedNotes._pickup_meta || {}),
      hash: created.hash,
      salt: created.salt,
      ciphertext: created.ciphertext,
      issued_at: nowIso,
      collection_status:
        meta.collectionStatus ||
        (parsedNotes.sub_status === 'ready_for_pickup' || parsedNotes.sub_status === 'ready'
          ? 'ready_for_collection'
          : 'not_ready')
    }
  };

  const { error: colErr } = await supabase
    .from('orders')
    .update({
      pickup_code_hash: created.hash,
      pickup_code_salt: created.salt,
      pickup_code_ciphertext: created.ciphertext,
      pickup_code_issued_at: nowIso,
      pickup_collection_status: nextNotes._pickup_meta.collection_status,
      notes: JSON.stringify(nextNotes),
      updated_at: nowIso
    })
    .eq('id', order.id)
    .is('collected_at', null);

  if (colErr && isMissingPickupColumnError(colErr)) {
    await supabase
      .from('orders')
      .update({
        notes: JSON.stringify(nextNotes),
        updated_at: nowIso
      })
      .eq('id', order.id);
  }

  return { pickupCode: created.plainCode, issuedAt: nowIso };
}

// ============================================================================
// THIRD-PARTY REPRESENTATIVE IDENTITY & EMAIL AUTHORIZATION CRYPTO HELPERS
// ============================================================================

function getThirdPartyIdentityKey(): Buffer {
  const secret =
    process.env.THIRD_PARTY_ID_SECRET ||
    process.env.PICKUP_CODE_SECRET ||
    process.env.LOGIN_OTP_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'oda-market-third-party-id-fallback-dev-key';
  return crypto.createHash('sha256').update(`oda_third_party_id:${secret}`).digest();
}

export function maskIdentificationNumber(rawId?: string | null): string | null {
  const clean = String(rawId || '').trim().replace(/\s+/g, '');
  if (!clean) return null;
  if (clean.length <= 4) {
    return `${'*'.repeat(Math.max(2, clean.length - 1))}${clean.slice(-1)}`;
  }
  return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

export function encryptSensitiveIdentityValue(rawValue?: string | null): string | null {
  const clean = String(rawValue || '').trim();
  if (!clean) return null;
  const key = getThirdPartyIdentityKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSensitiveIdentityValue(ciphertext?: string | null): string | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, encHex] = parts;
    const key = getThirdPartyIdentityKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encHex, 'hex')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function computeSensitiveIdentityHash(rawValue?: string | null): string | null {
  const clean = String(rawValue || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!clean) return null;
  return crypto
    .createHmac('sha256', `oda_third_party_hash:${getPickupHashSecret()}`)
    .update(clean)
    .digest('hex');
}

export function computeAuthorizationTokenHash(rawToken: string): string {
  return crypto
    .createHmac('sha256', `oda_third_party_auth_token:${getPickupHashSecret()}`)
    .update(String(rawToken || '').trim())
    .digest('hex');
}

export function createThirdPartyAuthorizationToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = computeAuthorizationTokenHash(rawToken);
  return { rawToken, tokenHash };
}

