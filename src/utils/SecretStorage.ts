import type { AppConfig } from '../types/config';

export const ENCRYPTED_SECRET_PREFIX = 'enc:v1:';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Encrypts a secret string using Electron's safeStorage when available.
 * Leaves empty/undefined or already-encrypted strings unchanged.
 */
export function encryptSecret(
  value: string | undefined,
  storage?: SafeStorageLike,
): string | undefined {
  if (!value || value.startsWith(ENCRYPTED_SECRET_PREFIX)) {
    return value;
  }

  if (!storage?.isEncryptionAvailable?.()) {
    return value;
  }

  try {
    const encrypted = storage.encryptString(value);
    return `${ENCRYPTED_SECRET_PREFIX}${encrypted.toString('base64')}`;
  } catch (err) {
    console.warn('[SecretStorage] Failed to encrypt secret; falling back to plain value:', err);
    return value;
  }
}

/**
 * Decrypts a secret string prefixed with `enc:v1:`.
 * Legacy plain-text values are returned as-is for backward compatibility.
 * If decryption fails, returns an empty string so ciphertext is never sent as an API key.
 */
export function decryptSecret(
  value: string | undefined,
  storage?: SafeStorageLike,
): string | undefined {
  if (!value || !value.startsWith(ENCRYPTED_SECRET_PREFIX)) {
    return value;
  }

  if (!storage?.isEncryptionAvailable?.()) {
    console.warn('[SecretStorage] Encryption unavailable; cannot decrypt stored secret.');
    return '';
  }

  try {
    const base64Payload = value.slice(ENCRYPTED_SECRET_PREFIX.length);
    const buf = Buffer.from(base64Payload, 'base64');
    return storage.decryptString(buf);
  } catch (err) {
    console.warn('[SecretStorage] Failed to decrypt stored secret:', err);
    return '';
  }
}

export function encryptConfigSecrets(config: AppConfig, storage?: SafeStorageLike): AppConfig {
  return {
    ...config,
    llm: {
      ...config.llm,
      apiKey: encryptSecret(config.llm.apiKey, storage) ?? '',
    },
    whisper: {
      ...config.whisper,
      apiKey: encryptSecret(config.whisper.apiKey, storage),
    },
    ...(config.obs
      ? {
          obs: {
            ...config.obs,
            password: encryptSecret(config.obs.password, storage) ?? '',
          },
        }
      : {}),
  };
}

export function decryptConfigSecrets(config: AppConfig, storage?: SafeStorageLike): AppConfig {
  return {
    ...config,
    llm: {
      ...config.llm,
      apiKey: decryptSecret(config.llm.apiKey, storage) ?? '',
    },
    whisper: {
      ...config.whisper,
      apiKey: decryptSecret(config.whisper.apiKey, storage),
    },
    ...(config.obs
      ? {
          obs: {
            ...config.obs,
            password: decryptSecret(config.obs.password, storage) ?? '',
          },
        }
      : {}),
  };
}
