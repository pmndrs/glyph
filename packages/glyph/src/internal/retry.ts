/**
 * The one rule for retrying what failed: only an explicit request does. A render, an effect or a mount that meets a
 * failure reports it again, so no error path can start engines or font requests in a loop.
 */
let requests = 0;

/** Lets everything that failed before this call be attempted again, by whoever needs it next. */
export function requestRetry(): void {
  requests += 1;
}

/** Remembers one failed attempt, and whether a retry was requested since. */
export class AttemptFailure {
  #failedAt: number | undefined;

  record(): void {
    this.#failedAt = requests;
  }

  get failed(): boolean {
    return this.#failedAt !== undefined;
  }

  get retryRequested(): boolean {
    return this.#failedAt !== undefined && this.#failedAt !== requests;
  }
}
