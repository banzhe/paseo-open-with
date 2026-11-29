/** How long a host call may take before the plugin warns and tries again. */
export const CALL_TIMEOUT_MS = 15_000;
export const RETRY_MIN_MS = 1000;
export const RETRY_MAX_MS = 30_000;

export class CallTimeout extends Error {
  constructor(label: string, ms: number) {
    super(`${label} did not answer in ${ms / 1000} s`);
    this.name = "CallTimeout";
  }
}

/**
 * Rejects with CallTimeout when `promise` has not settled after `ms`.
 * Some host calls never settle (a subscription that waits for a connection
 * that the host never reports). Without a deadline the plugin waits silently.
 */
export function withDeadline<T>(label: string, promise: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CallTimeout(label, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Warns once when `promise` is slow, and again when it settles late. Returns `promise`. */
export function warnIfSlow<T>(label: string, promise: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
  const started = Date.now();
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    console.warn(`[open-with] ${label} did not answer in ${ms / 1000} s. Still waiting.`);
  }, ms);
  const settled = () => {
    clearTimeout(timer);
    if (slow) console.warn(`[open-with] ${label} answered after ${Math.round((Date.now() - started) / 1000)} s`);
  };
  promise.then(settled, settled);
  return promise;
}

/**
 * Runs `attempt` until it succeeds, with a backoff from 1 s to 30 s.
 * Warns on the first failure and tells when a later try succeeds, so a stuck
 * call shows in the console without one message every 30 s.
 */
export function retryUntilDone(
  label: string,
  attempt: () => Promise<void>,
  options: { stopped(): boolean; giveUp?(error: unknown): boolean; impact: string },
): { cancel(): void; now(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let failures = 0;
  let delay = RETRY_MIN_MS;
  const run = () => {
    timer = null;
    if (running || options.stopped()) return;
    running = true;
    attempt().then(
      () => {
        running = false;
        if (failures > 0) console.info(`[open-with] ${label} succeeded after ${failures + 1} tries`);
      },
      (error: unknown) => {
        running = false;
        if (options.stopped() || options.giveUp?.(error)) return;
        failures += 1;
        if (failures === 1) {
          console.warn(`[open-with] ${label} failed. ${options.impact} Trying again until it answers.`, error);
        }
        timer = setTimeout(run, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      },
    );
  };
  run();
  return {
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
    /** Tries at once instead of after the backoff. */
    now() {
      if (running || timer === null) return;
      clearTimeout(timer);
      delay = RETRY_MIN_MS;
      run();
    },
  };
}
