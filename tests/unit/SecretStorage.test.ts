import { describe, it, expect, vi } from 'vitest';
import {
  ENCRYPTED_SECRET_PREFIX,
  encryptSecret,
  decryptSecret,
  encryptConfigSecrets,
  decryptConfigSecrets,
  type SafeStorageLike,
} from '../../src/utils/SecretStorage';
import { DEFAULT_CONFIG } from '../../src/types/config';

function createFakeSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => Buffer.from(`enc:${plainText}`, 'utf-8'),
    decryptString: (encrypted: Buffer) => {
      const raw = encrypted.toString('utf-8');
      if (!raw.startsWith('enc:')) {
        throw new Error('Invalid ciphertext');
      }
      return raw.slice(4);
    },
  };
}

describe('SecretStorage', () => {
  it('round-trips encryption and decryption with enc:v1: prefix', () => {
    const storage = createFakeSafeStorage(true);
    const encrypted = encryptSecret('gsk_secret_123', storage);

    expect(encrypted).toBeDefined();
    expect(encrypted?.startsWith(ENCRYPTED_SECRET_PREFIX)).toBe(true);
    expect(encrypted).not.toContain('gsk_secret_123');
    expect(decryptSecret(encrypted, storage)).toBe('gsk_secret_123');
  });

  it('does not double-encrypt already encrypted secrets', () => {
    const storage = createFakeSafeStorage(true);
    const once = encryptSecret('sk-test', storage);
    const twice = encryptSecret(once, storage);

    expect(twice).toBe(once);
  });

  it('keeps legacy plain-text values readable and leaves empty/undefined unchanged', () => {
    const storage = createFakeSafeStorage(true);

    expect(decryptSecret('plain-api-key', storage)).toBe('plain-api-key');
    expect(encryptSecret('', storage)).toBe('');
    expect(encryptSecret(undefined, storage)).toBeUndefined();
    expect(decryptSecret('', storage)).toBe('');
    expect(decryptSecret(undefined, storage)).toBeUndefined();
  });

  it('falls back gracefully when encryption is unavailable', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unavailable = createFakeSafeStorage(false);

    expect(encryptSecret('gsk_plain', unavailable)).toBe('gsk_plain');
    expect(decryptSecret(`${ENCRYPTED_SECRET_PREFIX}AAAA`, unavailable)).toBe('');
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('returns empty string when decryption throws', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = createFakeSafeStorage(true);

    expect(
      decryptSecret(`${ENCRYPTED_SECRET_PREFIX}${Buffer.from('bad').toString('base64')}`, storage),
    ).toBe('');
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('encrypts and decrypts llm.apiKey and whisper.apiKey in AppConfig', () => {
    const storage = createFakeSafeStorage(true);
    const cfg = {
      ...DEFAULT_CONFIG,
      llm: { ...DEFAULT_CONFIG.llm, apiKey: 'gsk_llm_key' },
      whisper: { ...DEFAULT_CONFIG.whisper, apiKey: 'gsk_whisper_key' },
      obs: { ...DEFAULT_CONFIG.obs, password: 'obs_ws_password' },
    };

    const encrypted = encryptConfigSecrets(cfg, storage);
    expect(encrypted.llm.apiKey.startsWith(ENCRYPTED_SECRET_PREFIX)).toBe(true);
    expect(encrypted.whisper.apiKey?.startsWith(ENCRYPTED_SECRET_PREFIX)).toBe(true);
    expect(encrypted.obs?.password.startsWith(ENCRYPTED_SECRET_PREFIX)).toBe(true);

    const decrypted = decryptConfigSecrets(encrypted, storage);
    expect(decrypted.llm.apiKey).toBe('gsk_llm_key');
    expect(decrypted.whisper.apiKey).toBe('gsk_whisper_key');
    expect(decrypted.obs?.password).toBe('obs_ws_password');
  });
});
