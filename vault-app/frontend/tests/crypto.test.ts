import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptNoteEnvelope,
  decryptWithSessionKey,
  deriveSessionKey,
  encryptNoteContent,
  encryptWithSessionKey,
  evaluatePasswordStrength,
  generateSalt,
  hexToBuffer,
  isEncryptedContent,
  isLegacyV1Encrypted,
  migrateV1ToV2,
  parseEncryptedEnvelope,
  V1_PBKDF2_ITERATIONS,
  V2_PBKDF2_ITERATIONS,
} from '../src/utils/crypto.ts';

const STRONG_PASS = 'correct-horse-battery-staple';
const NOTE_ID = 'node_secret_123';

async function createLegacyV1Fixture(plaintext: string, password: string, saltHex: string): Promise<string> {
  const key = await deriveSessionKey(password, saltHex, V1_PBKDF2_ITERATIONS);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  const toHex = (b: ArrayBuffer | Uint8Array) =>
    Array.from(b instanceof Uint8Array ? b : new Uint8Array(b))
      .map(x => x.toString(16).padStart(2, '0'))
      .join('');
  return `<!-- VAULT_ENCRYPTED_v1:${toHex(iv)}:${toHex(ct)} -->`;
}

test('v2 encryption/decryption round-trip with non-extractable CryptoKey', async () => {
  const salt = generateSalt();
  const plaintext = '# Top Secret\nAES-256-GCM body content.';
  const { encrypted, key, iterations } = await encryptNoteContent(plaintext, STRONG_PASS, salt, NOTE_ID);

  assert.equal(iterations, V2_PBKDF2_ITERATIONS);
  assert.equal(key.extractable, false);
  assert.equal(isEncryptedContent(encrypted), true);
  assert.equal(isLegacyV1Encrypted(encrypted), false);

  const dec = await decryptNoteEnvelope(encrypted, STRONG_PASS, undefined, NOTE_ID);
  assert.equal(dec.version, 2);
  assert.equal(dec.plaintext, plaintext);

  const decWithKey = await decryptWithSessionKey(encrypted, key, NOTE_ID);
  assert.equal(decWithKey, plaintext);
});

test('fresh nonce across repeated encryptions of identical plaintext', async () => {
  const salt = generateSalt();
  const key = await deriveSessionKey(STRONG_PASS, salt, V2_PBKDF2_ITERATIONS);
  const e1 = await encryptWithSessionKey('same text', key, salt, NOTE_ID);
  const e2 = await encryptWithSessionKey('same text', key, salt, NOTE_ID);
  assert.notEqual(e1, e2);

  const p1 = parseEncryptedEnvelope(e1);
  const p2 = parseEncryptedEnvelope(e2);
  assert.equal(p1.version, 2);
  assert.equal(p2.version, 2);
  if (p1.version === 2 && p2.version === 2) {
    assert.notEqual(p1.ivHex, p2.ivHex);
  }
});

test('wrong password, modified ciphertext, AAD mismatch, and malformed inputs rejected', async () => {
  const salt = generateSalt();
  const { encrypted } = await encryptNoteContent('Sensitive', STRONG_PASS, salt, NOTE_ID);

  await assert.rejects(() => decryptNoteEnvelope(encrypted, 'wrong-password-123', undefined, NOTE_ID));
  await assert.rejects(() => decryptNoteEnvelope(encrypted, STRONG_PASS, undefined, 'different_note_id'));

  // Tamper ciphertext last hex char
  const tampered = encrypted.slice(0, -5) + (encrypted.at(-5) === 'a' ? 'b' : 'a') + ' -->';
  await assert.rejects(() => decryptNoteEnvelope(tampered, STRONG_PASS, undefined, NOTE_ID));

  // Malformed hex & out-of-bounds KDF parameters
  assert.throws(() => hexToBuffer('zzzz'));
  assert.throws(() => hexToBuffer('abc')); // odd length
  assert.throws(() =>
    parseEncryptedEnvelope(
      `<!-- VAULT_ENCRYPTED_v2:kdf=pbkdf2-sha256;iter=10;salt=${salt};iv=00112233445566778899aabb;aad=${NOTE_ID};ct=00112233445566778899aabbccddeeff -->`
    )
  );
  assert.throws(() =>
    parseEncryptedEnvelope(
      `<!-- VAULT_ENCRYPTED_v2:kdf=pbkdf2-sha256;iter=600000;salt=abcd;iv=00112233445566778899aabb;aad=${NOTE_ID};ct=00112233445566778899aabbccddeeff -->`
    )
  );
});

test('legacy v1 decryption and verified v1->v2 migration', async () => {
  const legacySalt = generateSalt();
  const plaintext = 'Legacy v1 secret note';
  const v1Payload = await createLegacyV1Fixture(plaintext, STRONG_PASS, legacySalt);

  assert.equal(isEncryptedContent(v1Payload), true);
  assert.equal(isLegacyV1Encrypted(v1Payload), true);

  // Wrong password on v1 must fail
  await assert.rejects(() => migrateV1ToV2(v1Payload, 'wrong-passphrase', legacySalt, NOTE_ID));

  // Successful migration produces valid v2 payload
  const migrated = await migrateV1ToV2(v1Payload, STRONG_PASS, legacySalt, NOTE_ID);
  assert.equal(migrated.plaintext, plaintext);
  assert.equal(isLegacyV1Encrypted(migrated.v2Encrypted), false);

  const decV2 = await decryptNoteEnvelope(migrated.v2Encrypted, STRONG_PASS, undefined, NOTE_ID);
  assert.equal(decV2.version, 2);
  assert.equal(decV2.plaintext, plaintext);
});

test('password policy rejects short passwords (<10 chars)', () => {
  assert.equal(evaluatePasswordStrength('1234').valid, false);
  assert.equal(evaluatePasswordStrength('shortpass').valid, false);
  assert.equal(evaluatePasswordStrength('long-passphrase-1').valid, true);
});
