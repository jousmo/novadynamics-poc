import { createCipheriv, createDecipheriv, createSecretKey, randomBytes, type KeyObject } from 'node:crypto';

/**
 * AES-256-GCM for the audit log (Constitution IV, research.md R10).
 * - random 96-bit IV per record, 128-bit authentication tag
 * - AAD binds each ciphertext to its audit entry id (no swapping between entries)
 * - the key is kept as a KeyObject and never logged
 */

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64 = /^[\d+/a-z]*={0,2}$/i;

export interface EncryptedPayload {
  readonly iv: string;
  readonly authTag: string;
  readonly ciphertext: string;
}

export class EncryptionKeyError extends Error {
  override readonly name = 'EncryptionKeyError';
}

export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';
}

const isBase64 = (value: string): boolean => value.length % 4 === 0 && BASE64.test(value);

/**
 * Validates `AUDIT_ENCRYPTION_KEY`: canonical base64 that decodes to exactly 32 bytes.
 * Error messages never include the provided value.
 */
export function parseEncryptionKey(value: string | undefined): KeyObject {
  const candidate = value?.trim() ?? '';
  if (candidate === '') {
    throw new EncryptionKeyError('AUDIT_ENCRYPTION_KEY is required (32 random bytes, base64)');
  }
  if (!isBase64(candidate)) {
    throw new EncryptionKeyError('AUDIT_ENCRYPTION_KEY must be valid base64');
  }

  const raw = Buffer.from(candidate, 'base64');
  try {
    if (raw.toString('base64') !== candidate) {
      throw new EncryptionKeyError('AUDIT_ENCRYPTION_KEY must be canonical base64');
    }
    if (raw.length !== KEY_BYTES) {
      throw new EncryptionKeyError(
        `AUDIT_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes (got ${raw.length})`,
      );
    }
    return createSecretKey(raw);
  } finally {
    raw.fill(0);
  }
}

export function encrypt(plaintext: string, key: KeyObject, aad: string): EncryptedPayload {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  return {
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function decodeField(value: unknown, field: string, expectedBytes?: number): Buffer {
  if (typeof value !== 'string' || !isBase64(value)) {
    throw new DecryptionError(`Invalid ${field}: expected base64`);
  }
  const bytes = Buffer.from(value, 'base64');
  if (expectedBytes !== undefined && bytes.length !== expectedBytes) {
    throw new DecryptionError(`Invalid ${field}: expected ${expectedBytes} bytes`);
  }
  return bytes;
}

export function decrypt(payload: EncryptedPayload, key: KeyObject, aad: string): string {
  const iv = decodeField(payload.iv, 'iv', IV_BYTES);
  const authTag = decodeField(payload.authTag, 'authTag', AUTH_TAG_BYTES);
  const ciphertext = decodeField(payload.ciphertext, 'ciphertext');

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new DecryptionError('Decryption failed: the entry was tampered with, or the key or AAD is wrong');
  }
}
