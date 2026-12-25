export interface RateLimitFallbackRecord {
  consecutiveCount: number;
  maxRetries: number;
  stickySession: boolean;
  cooldownMs: number;
}

type HeaderBag =
  | { get?: (name: string) => string | null | undefined }
  | Record<string, string | string[] | undefined>;

/**
 * Extracts `retry-after` duration in milliseconds from an API error's HTTP headers.
 * Supports both delta-seconds (e.g. "12", "1.5") and HTTP-date values.
 */
export function extractRetryAfterMs(err: unknown, now = Date.now()): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const headers = (err as { headers?: HeaderBag }).headers;
  if (!headers || typeof headers !== 'object') return undefined;

  let rawValue: string | undefined;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    const val = (headers as { get: (name: string) => string | null | undefined }).get(
      'retry-after',
    );
    if (typeof val === 'string') rawValue = val;
  } else {
    const record = headers as Record<string, string | string[] | undefined>;
    for (const [key, val] of Object.entries(record)) {
      if (key.toLowerCase() === 'retry-after') {
        rawValue = Array.isArray(val) ? val[0] : val;
        break;
      }
    }
  }

  if (!rawValue) return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return seconds > 0 ? Math.ceil(seconds * 1000) : undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - now;
    return diff > 0 ? diff : undefined;
  }

  return undefined;
}

/**
 * Tracks consecutive rate-limit (HTTP 429) failures and computes cooldowns
 * (using `retry-after` when available, or exponential backoff otherwise) before
 * locking to the fallback provider for the session.
 */
export class RateLimitFallbackController {
  private cooldownUntil = 0;
  private consecutive429Count = 0;

  constructor(
    private readonly baseCooldownMs = 60 * 1000,
    private readonly maxRecoveryRetries = 3,
    private readonly stickyThresholdMs = 15 * 60 * 1000,
  ) {}

  public isInCooldown(now = Date.now()): boolean {
    return now < this.cooldownUntil;
  }

  public hasActiveFailures(): boolean {
    return this.cooldownUntil > 0 || this.consecutive429Count > 0;
  }

  public recordRateLimit(now = Date.now(), retryAfterMs?: number): RateLimitFallbackRecord {
    this.consecutive429Count += 1;

    const exceedsStickyThreshold =
      retryAfterMs !== undefined && retryAfterMs >= this.stickyThresholdMs;

    if (this.consecutive429Count >= this.maxRecoveryRetries || exceedsStickyThreshold) {
      this.cooldownUntil = Number.POSITIVE_INFINITY;
      return {
        consecutiveCount: this.consecutive429Count,
        maxRetries: this.maxRecoveryRetries,
        stickySession: true,
        cooldownMs: Number.POSITIVE_INFINITY,
      };
    }

    const cooldownMs =
      retryAfterMs !== undefined && retryAfterMs > 0
        ? retryAfterMs
        : this.baseCooldownMs * Math.pow(2, this.consecutive429Count - 1);
    this.cooldownUntil = now + cooldownMs;
    return {
      consecutiveCount: this.consecutive429Count,
      maxRetries: this.maxRecoveryRetries,
      stickySession: false,
      cooldownMs,
    };
  }

  public reset(): void {
    this.cooldownUntil = 0;
    this.consecutive429Count = 0;
  }
}

/**
 * Tracks per-model rate-limit cooldowns for auto-switching between Groq models.
 */
export class ModelCooldownTracker {
  private readonly cooldowns = new Map<string, number>();

  constructor(private readonly defaultCooldownMs = 60 * 1000) {}

  public markRateLimited(modelId: string, retryAfterMs?: number, now = Date.now()): number {
    const cooldownMs =
      retryAfterMs !== undefined && retryAfterMs > 0 ? retryAfterMs : this.defaultCooldownMs;
    this.cooldowns.set(modelId, now + cooldownMs);
    return cooldownMs;
  }

  public isInCooldown(modelId: string, now = Date.now()): boolean {
    const availableAt = this.cooldowns.get(modelId);
    if (availableAt === undefined) return false;
    if (now >= availableAt) {
      this.cooldowns.delete(modelId);
      return false;
    }
    return true;
  }

  public pickAvailableModel(
    models: string[],
    startIndex: number,
    now = Date.now(),
  ): { model: string; index: number } | null {
    if (models.length === 0) return null;
    const normalizedStart = ((startIndex % models.length) + models.length) % models.length;
    for (let offset = 0; offset < models.length; offset++) {
      const index = (normalizedStart + offset) % models.length;
      const model = models[index];
      if (!this.isInCooldown(model, now)) {
        return { model, index };
      }
    }
    return null;
  }

  public getShortestRemainingMs(models: string[], now = Date.now()): number | undefined {
    let shortest: number | undefined;
    for (const model of models) {
      const availableAt = this.cooldowns.get(model);
      if (availableAt === undefined) continue;
      const remaining = availableAt - now;
      if (remaining > 0 && (shortest === undefined || remaining < shortest)) {
        shortest = remaining;
      }
    }
    return shortest;
  }

  public clear(modelId: string): void {
    this.cooldowns.delete(modelId);
  }

  public reset(): void {
    this.cooldowns.clear();
  }
}
