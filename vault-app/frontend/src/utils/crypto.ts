/**
 * Client-side encryption utilities for password-protected Vault notes.
 *
 * Security Model:
 * - General Vault notes are plaintext Markdown files.
 * - Password-protected notes encrypt their Markdown/HTML body client-side via Web Crypto API
 *   (PBKDF2-HMAC-SHA256 + AES-256-GCM with per-note AAD).
 * - The backend never receives the note password or plaintext of a locked note.
 * - Note metadata (title, tags, aliases, parent_id, note_type) remains unencrypted in YAML
 *   frontmatter so hierarchy, graph structure, and title-based navigation continue to work.
 * - Limitation: JavaScript/browser memory cannot be reliably zeroized after GC; closing the tab
 *   or relocking drops all CryptoKey and plaintext references.
 */

export const ENCRYPTION_V1_PREFIX = '<!-- VAULT_ENCRYPTED_v1:';
export const ENCRYPTION_V2_PREFIX = '<!-- VAULT_ENCRYPTED_v2:';
export const ENCRYPTION_SUFFIX = ' -->';

export const V1_PBKDF2_ITERATIONS = 100_000;
export const V2_PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 100_000;
export const MAX_PBKDF2_ITERATIONS = 5_000_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const MIN_GCM_CIPHERTEXT_BYTES = 16; // 128-bit GCM auth tag minimum

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }
  return c;
}

function bufferToHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBuffer(hex: string, expectedBytes?: number): Uint8Array {
  if (typeof hex !== 'string') {
    throw new Error('Invalid hex input: expected string.');
  }
  const clean = hex.trim();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Malformed hexadecimal encoding.');
  }
  const byteLen = clean.length / 2;
  if (expectedBytes !== undefined && byteLen !== expectedBytes) {
    throw new Error(`Invalid hex length: expected ${expectedBytes} bytes, got ${byteLen}.`);
  }
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < clean.length; i += 2) {
    bytes[i / 2] = parseInt(clean.substring(i, i + 2), 16);
  }
  return bytes;
}

export function generateSalt(): string {
  const salt = new Uint8Array(SALT_BYTES);
  getWebCrypto().getRandomValues(salt);
  return bufferToHex(salt);
}

export function generateNonce(): Uint8Array {
  const iv = new Uint8Array(IV_BYTES);
  getWebCrypto().getRandomValues(iv);
  return iv;
}

function buildAad(noteId: string): Uint8Array {
  return new TextEncoder().encode(`vault:v2:${noteId}`);
}

export async function deriveSessionKey(
  password: string,
  saltHex: string,
  iterations: number = V2_PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  if (!password) {
    throw new Error('Password cannot be empty.');
  }
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error('Invalid KDF iteration count.');
  }
  const saltBytes = hexToBuffer(saltHex, SALT_BYTES);
  const subtle = getWebCrypto().subtle;

  const passKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  // Non-extractable AES-256-GCM key scoped to the active session
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes as unknown as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    passKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface ParsedV2Envelope {
  version: 2;
  kdf: 'pbkdf2-sha256';
  iterations: number;
  saltHex: string;
  ivHex: string;
  aadNoteId: string;
  ciphertextHex: string;
}

export interface ParsedV1Envelope {
  version: 1;
  ivHex: string;
  ciphertextHex: string;
}

export type ParsedEnvelope = ParsedV1Envelope | ParsedV2Envelope;

export function isEncryptedContent(content: string): boolean {
  if (!content) return false;
  const trimmed = content.trim();
  const isV1 = trimmed.startsWith(ENCRYPTION_V1_PREFIX) && trimmed.endsWith(ENCRYPTION_SUFFIX);
  const isV2 = trimmed.startsWith(ENCRYPTION_V2_PREFIX) && trimmed.endsWith(ENCRYPTION_SUFFIX);
  return isV1 || isV2;
}

export function isLegacyV1Encrypted(content: string): boolean {
  if (!content) return false;
  const trimmed = content.trim();
  return trimmed.startsWith(ENCRYPTION_V1_PREFIX) && trimmed.endsWith(ENCRYPTION_SUFFIX);
}

export function parseEncryptedEnvelope(encryptedString: string): ParsedEnvelope {
  if (typeof encryptedString !== 'string') {
    throw new Error('Invalid encrypted note payload.');
  }
  const trimmed = encryptedString.trim();

  if (trimmed.startsWith(ENCRYPTION_V2_PREFIX) && trimmed.endsWith(ENCRYPTION_SUFFIX)) {
    const inner = trimmed.slice(ENCRYPTION_V2_PREFIX.length, -ENCRYPTION_SUFFIX.length);
    const kv: Record<string, string> = {};
    for (const part of inner.split(';')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) {
        throw new Error('Malformed v2 encrypted envelope field.');
      }
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (!k || !v || k in kv) {
        throw new Error('Duplicate or empty v2 envelope field.');
      }
      kv[k] = v;
    }

    if (kv.kdf !== 'pbkdf2-sha256') {
      throw new Error(`Unsupported KDF algorithm: ${kv.kdf || 'missing'}`);
    }
    if (!/^\d+$/.test(kv.iter || '')) {
      throw new Error('Invalid KDF iteration parameter.');
    }
    const iterations = Number(kv.iter);
    if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
      throw new Error('KDF iteration count out of allowed bounds.');
    }

    // Validate hex lengths strictly
    hexToBuffer(kv.salt || '', SALT_BYTES);
    hexToBuffer(kv.iv || '', IV_BYTES);
    const ctBytes = hexToBuffer(kv.ct || '');
    if (ctBytes.length < MIN_GCM_CIPHERTEXT_BYTES) {
      throw new Error('Corrupted v2 ciphertext payload.');
    }
    const aadNoteId = kv.aad || '';
    if (!aadNoteId) {
      throw new Error('Missing authenticated note identity (aad) in v2 envelope.');
    }

    return {
      version: 2,
      kdf: 'pbkdf2-sha256',
      iterations,
      saltHex: kv.salt,
      ivHex: kv.iv,
      aadNoteId,
      ciphertextHex: kv.ct,
    };
  }

  if (trimmed.startsWith(ENCRYPTION_V1_PREFIX) && trimmed.endsWith(ENCRYPTION_SUFFIX)) {
    const inner = trimmed.slice(ENCRYPTION_V1_PREFIX.length, -ENCRYPTION_SUFFIX.length);
    const parts = inner.split(':');
    if (parts.length !== 2) {
      throw new Error('Corrupted v1 encrypted data payload.');
    }
    const [ivHex, cipherHex] = parts;
    hexToBuffer(ivHex, IV_BYTES);
    const ctBytes = hexToBuffer(cipherHex);
    if (ctBytes.length < MIN_GCM_CIPHERTEXT_BYTES) {
      throw new Error('Corrupted v1 ciphertext payload.');
    }
    return {
      version: 1,
      ivHex,
      ciphertextHex: cipherHex,
    };
  }

  throw new Error('Invalid encrypted note format.');
}

export async function encryptWithSessionKey(
  plaintext: string,
  key: CryptoKey,
  saltHex: string,
  noteId: string,
  iterations: number = V2_PBKDF2_ITERATIONS
): Promise<string> {
  if (!noteId) {
    throw new Error('Note ID is required for authenticated encryption.');
  }
  hexToBuffer(saltHex, SALT_BYTES);
  const iv = generateNonce();
  const encodedData = new TextEncoder().encode(plaintext);
  const aad = buildAad(noteId);

  const cipherBuffer = await getWebCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as unknown as ArrayBuffer,
      additionalData: aad as unknown as ArrayBuffer,
    },
    key,
    encodedData
  );

  const ivHex = bufferToHex(iv);
  const cipherHex = bufferToHex(cipherBuffer);

  return `${ENCRYPTION_V2_PREFIX}kdf=pbkdf2-sha256;iter=${iterations};salt=${saltHex};iv=${ivHex};aad=${noteId};ct=${cipherHex}${ENCRYPTION_SUFFIX}`;
}

export async function encryptNoteContent(
  plaintext: string,
  password: string,
  saltHex: string,
  noteId: string = 'default'
): Promise<{ encrypted: string; key: CryptoKey; saltHex: string; iterations: number }> {
  const key = await deriveSessionKey(password, saltHex, V2_PBKDF2_ITERATIONS);
  const encrypted = await encryptWithSessionKey(plaintext, key, saltHex, noteId, V2_PBKDF2_ITERATIONS);
  return { encrypted, key, saltHex, iterations: V2_PBKDF2_ITERATIONS };
}

export async function decryptWithSessionKey(
  encryptedString: string,
  key: CryptoKey,
  expectedNoteId?: string
): Promise<string> {
  const parsed = parseEncryptedEnvelope(encryptedString);
  if (parsed.version === 1) {
    const iv = hexToBuffer(parsed.ivHex, IV_BYTES);
    const cipherBytes = hexToBuffer(parsed.ciphertextHex);
    const decryptedBuffer = await getWebCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv as unknown as ArrayBuffer,
      },
      key,
      cipherBytes as unknown as ArrayBuffer
    );
    return new TextDecoder().decode(decryptedBuffer);
  }

  if (expectedNoteId && parsed.aadNoteId !== expectedNoteId) {
    throw new Error('Note identity mismatch (AAD verification failed).');
  }
  const iv = hexToBuffer(parsed.ivHex, IV_BYTES);
  const cipherBytes = hexToBuffer(parsed.ciphertextHex);
  const aad = buildAad(parsed.aadNoteId);

  try {
    const decryptedBuffer = await getWebCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv as unknown as ArrayBuffer,
        additionalData: aad as unknown as ArrayBuffer,
      },
      key,
      cipherBytes as unknown as ArrayBuffer
    );
    return new TextDecoder().decode(decryptedBuffer);
  } catch {
    throw new Error('Incorrect password or corrupted note data.');
  }
}

export interface DecryptResult {
  plaintext: string;
  version: 1 | 2;
  key: CryptoKey;
  saltHex: string;
  iterations: number;
}

export async function decryptNoteEnvelope(
  encryptedString: string,
  password: string,
  legacySaltHex?: string,
  expectedNoteId?: string
): Promise<DecryptResult> {
  const parsed = parseEncryptedEnvelope(encryptedString);

  if (parsed.version === 2) {
    if (expectedNoteId && parsed.aadNoteId !== expectedNoteId) {
      throw new Error('Note identity mismatch (AAD verification failed).');
    }
    const key = await deriveSessionKey(password, parsed.saltHex, parsed.iterations);
    const plaintext = await decryptWithSessionKey(encryptedString, key, expectedNoteId);
    return {
      plaintext,
      version: 2,
      key,
      saltHex: parsed.saltHex,
      iterations: parsed.iterations,
    };
  }

  // Legacy v1 decryption
  if (!legacySaltHex) {
    throw new Error('Missing legacy salt metadata for v1 encrypted note.');
  }
  const v1Key = await deriveSessionKey(password, legacySaltHex, V1_PBKDF2_ITERATIONS);
  try {
    const plaintext = await decryptWithSessionKey(encryptedString, v1Key);
    return {
      plaintext,
      version: 1,
      key: v1Key,
      saltHex: legacySaltHex,
      iterations: V1_PBKDF2_ITERATIONS,
    };
  } catch {
    throw new Error('Incorrect password or corrupted note data.');
  }
}

export async function migrateV1ToV2(
  v1EncryptedString: string,
  password: string,
  legacySaltHex: string,
  noteId: string
): Promise<{
  plaintext: string;
  v2Encrypted: string;
  key: CryptoKey;
  saltHex: string;
  iterations: number;
}> {
  const parsed = parseEncryptedEnvelope(v1EncryptedString);
  if (parsed.version !== 1) {
    throw new Error('Note is not in legacy v1 format.');
  }

  // 1. Decrypt v1
  const dec = await decryptNoteEnvelope(v1EncryptedString, password, legacySaltHex, noteId);

  // 2. Derive fresh v2 salt + non-extractable key and encrypt
  const newSaltHex = generateSalt();
  const { encrypted: v2Encrypted, key, iterations } = await encryptNoteContent(
    dec.plaintext,
    password,
    newSaltHex,
    noteId
  );

  // 3. Verify v2 round-trip before returning (never overwrite v1 unless v2 decrypts cleanly)
  const verifiedPlaintext = await decryptWithSessionKey(v2Encrypted, key, noteId);
  if (verifiedPlaintext !== dec.plaintext) {
    throw new Error('v2 migration verification failed.');
  }

  return {
    plaintext: dec.plaintext,
    v2Encrypted,
    key,
    saltHex: newSaltHex,
    iterations,
  };
}

export function evaluatePasswordStrength(password: string): {
  valid: boolean;
  score: 'weak' | 'fair' | 'strong';
  message: string;
} {
  if (!password || password.length < 10) {
    return {
      valid: false,
      score: 'weak',
      message: 'Use at least 10 characters (a passphrase is recommended).',
    };
  }
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^a-zA-Z0-9]/.test(password),
  ].filter(Boolean).length;

  if (password.length >= 14 || (password.length >= 12 && classes >= 3)) {
    return { valid: true, score: 'strong', message: 'Strong passphrase.' };
  }
  return {
    valid: true,
    score: 'fair',
    message: 'Acceptable. Longer passphrases or mixed character types improve resistance.',
  };
}
