import { describe, it, expect } from 'vitest';
import {
  extractRetryAfterMs,
  ModelCooldownTracker,
  RateLimitFallbackController,
} from '../../src/utils/RateLimitFallback';

describe('extractRetryAfterMs', () => {
  it('parses delta-seconds from Headers-like objects and plain records', () => {
    const headersMap = new Headers({ 'retry-after': '12' });
    expect(extractRetryAfterMs({ headers: headersMap })).toBe(12_000);

    expect(extractRetryAfterMs({ headers: { 'Retry-After': '2.5' } })).toBe(2_500);
    expect(extractRetryAfterMs({ headers: { 'retry-after': '0' } })).toBeUndefined();
    expect(extractRetryAfterMs({})).toBeUndefined();
    expect(extractRetryAfterMs(null)).toBeUndefined();
  });

  it('parses HTTP-date values relative to now', () => {
    const now = Date.parse('2026-12-03T06:00:00Z');
    expect(
      extractRetryAfterMs({ headers: { 'retry-after': 'Thu, 03 Dec 2026 06:00:45 GMT' } }, now),
    ).toBe(45_000);
  });
});

describe('RateLimitFallbackController', () => {
  it('backs off exponentially (60s -> 120s) and locks for session after 3rd 429', () => {
    const controller = new RateLimitFallbackController(60_000, 3);
    const t0 = 1_000_000;

    expect(controller.isInCooldown(t0)).toBe(false);
    expect(controller.hasActiveFailures()).toBe(false);

    // 1st 429 -> 60s
    const r1 = controller.recordRateLimit(t0);
    expect(r1).toEqual({
      consecutiveCount: 1,
      maxRetries: 3,
      stickySession: false,
      cooldownMs: 60_000,
    });
    expect(controller.hasActiveFailures()).toBe(true);
    expect(controller.isInCooldown(t0 + 59_999)).toBe(true);
    expect(controller.isInCooldown(t0 + 60_000)).toBe(false);

    // 2nd 429 -> 120s
    const t1 = t0 + 60_000;
    const r2 = controller.recordRateLimit(t1);
    expect(r2).toEqual({
      consecutiveCount: 2,
      maxRetries: 3,
      stickySession: false,
      cooldownMs: 120_000,
    });
    expect(controller.isInCooldown(t1 + 119_999)).toBe(true);
    expect(controller.isInCooldown(t1 + 120_000)).toBe(false);

    // 3rd 429 -> sticky session lock
    const t2 = t1 + 120_000;
    const r3 = controller.recordRateLimit(t2);
    expect(r3).toEqual({
      consecutiveCount: 3,
      maxRetries: 3,
      stickySession: true,
      cooldownMs: Number.POSITIVE_INFINITY,
    });
    expect(controller.isInCooldown(t2 + 86_400_000)).toBe(true);
  });

  it('clears cooldown and failure counter on reset()', () => {
    const controller = new RateLimitFallbackController();
    const t0 = 1_000_000;

    controller.recordRateLimit(t0);
    expect(controller.hasActiveFailures()).toBe(true);
    expect(controller.isInCooldown(t0 + 1000)).toBe(true);

    controller.reset();
    expect(controller.hasActiveFailures()).toBe(false);
    expect(controller.isInCooldown(t0 + 1000)).toBe(false);

    const next = controller.recordRateLimit(t0 + 2000);
    expect(next.consecutiveCount).toBe(1);
    expect(next.cooldownMs).toBe(60_000);
  });

  it('uses retryAfterMs when provided and locks immediately for long windows', () => {
    const controller = new RateLimitFallbackController(60_000, 3, 15 * 60_000);
    const t0 = 1_000_000;

    // Short retry-after (10s) overrides default 60s
    const r1 = controller.recordRateLimit(t0, 10_000);
    expect(r1).toEqual({
      consecutiveCount: 1,
      maxRetries: 3,
      stickySession: false,
      cooldownMs: 10_000,
    });
    expect(controller.isInCooldown(t0 + 9_999)).toBe(true);
    expect(controller.isInCooldown(t0 + 10_000)).toBe(false);

    // Long retry-after (1 hour >= 15m threshold) locks session immediately
    const r2 = controller.recordRateLimit(t0 + 10_000, 3_600_000);
    expect(r2.stickySession).toBe(true);
    expect(r2.cooldownMs).toBe(Number.POSITIVE_INFINITY);
    expect(controller.isInCooldown(t0 + 86_400_000)).toBe(true);
  });
});

describe('ModelCooldownTracker', () => {
  it('skips rate-limited models until their cooldown expires and reports shortest remaining', () => {
    const tracker = new ModelCooldownTracker(60_000);
    const models = ['model-a', 'model-b', 'model-c'];
    const t0 = 1_000_000;

    tracker.markRateLimited('model-a', 15_000, t0);
    expect(tracker.isInCooldown('model-a', t0 + 14_999)).toBe(true);
    expect(tracker.pickAvailableModel(models, 0, t0 + 5_000)).toEqual({
      model: 'model-b',
      index: 1,
    });

    tracker.markRateLimited('model-b', 30_000, t0);
    tracker.markRateLimited('model-c', 45_000, t0);
    expect(tracker.pickAvailableModel(models, 0, t0 + 5_000)).toBeNull();
    expect(tracker.getShortestRemainingMs(models, t0 + 5_000)).toBe(10_000);

    // After 15s, model-a becomes available again
    expect(tracker.pickAvailableModel(models, 0, t0 + 15_000)).toEqual({
      model: 'model-a',
      index: 0,
    });
  });
});
