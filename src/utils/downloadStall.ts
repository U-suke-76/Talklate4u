/**
 * Detects stalled model downloads when progress stops arriving for a given duration.
 */

export const DEFAULT_STALL_TIMEOUT_MS = 30_000;

export class DownloadStallError extends Error {
  public readonly retryable = true;
  public readonly writer: boolean;

  constructor(writer = false) {
    super('Model download stalled (network timeout).');
    this.name = 'DownloadStallError';
    this.writer = writer;
  }
}

export function stallTimeoutOf(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) {
    return DEFAULT_STALL_TIMEOUT_MS;
  }
  return value;
}

export interface StallWatchdog {
  touch(): void;
  stop(): void;
  readonly promise: Promise<never>;
}

/**
 * Watchdog timer that rejects if `touch()` is not called before `milliseconds` elapse.
 */
export function createStallWatchdog(
  milliseconds: number = DEFAULT_STALL_TIMEOUT_MS,
  onTimeout?: () => void,
): StallWatchdog {
  const timeoutMs = stallTimeoutOf(milliseconds);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectFn: ((err: DownloadStallError) => void) | undefined;
  let stopped = false;

  const arm = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      if (stopped) return;
      stopped = true;
      onTimeout?.();
      rejectFn?.(new DownloadStallError(false));
    }, timeoutMs);
  };

  const promise = new Promise<never>((_resolve, reject) => {
    rejectFn = reject;
    arm();
  });

  // Prevent unhandled rejection warnings when the load settles first.
  promise.catch(() => undefined);

  return {
    touch() {
      arm();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    promise,
  };
}
