import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

// Sessions are encrypted at rest: AES-256-GCM with a key derived from SESSION_ENCRYPTION_KEY. The
// Redis key is the associated data, so a value copied to another key does not decrypt.

const FORMAT = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** An AES-256 key for sealing session data; derive it with deriveSessionKey. */
export interface SessionKey {
  readonly bytes: Buffer;
}

/** HKDF-SHA256 from the configured secret; the project name is the salt. */
export function deriveSessionKey(secret: string, projectName: string): SessionKey {
  return {
    bytes: Buffer.from(hkdfSync('sha256', secret, projectName, 'web-session-encryption/v1', 32)),
  };
}

/** `v1.<iv>.<ciphertext and tag>`, base64url. */
export function seal(key: SessionKey, plaintext: string, associatedData: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key.bytes, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(associatedData, 'utf8'));
  const body = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${FORMAT}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

/** The plaintext, or undefined for anything that was not sealed with this key and data. */
export function unseal(
  key: SessionKey,
  sealed: string,
  associatedData: string,
): string | undefined {
  const [format, ivText, bodyText, ...rest] = sealed.split('.');
  if (format !== FORMAT || ivText === undefined || bodyText === undefined || rest.length > 0) {
    return undefined;
  }
  const iv = Buffer.from(ivText, 'base64url');
  const body = Buffer.from(bodyText, 'base64url');
  if (iv.length !== IV_BYTES || body.length < TAG_BYTES) return undefined;
  try {
    const decipher = createDecipheriv(ALGORITHM, key.bytes, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(associatedData, 'utf8'));
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(body.subarray(0, body.length - TAG_BYTES)),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } catch {
    return undefined;
  }
}
