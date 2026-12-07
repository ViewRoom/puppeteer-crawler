import { setTimeout } from "node:timers/promises";
import type { SiteConfig } from "../../adapters/config.js";
import type { Log } from "../../domain/models.js";
import {
  errorMessage,
  NetworkRequestError,
  SiteUnavailableError,
  throwIfAborted,
} from "../../domain/errors.js";

/** One guard per source: workers share rate limits and a single recovery probe. */
export class SiteRequestGuard {
  private nextRequestAt = 0;
  private failures = 0;
  private generation = 0;
  private recovery?: Promise<void>;
  private unavailable?: SiteUnavailableError;
  private readonly active = new Set<Promise<unknown>>();

  constructor(
    private readonly request: SiteConfig["request"],
    private readonly logger?: Log,
  ) {}

  private async throttle(signal: AbortSignal): Promise<void> {
    const startAt = Math.max(Date.now(), this.nextRequestAt);
    this.nextRequestAt = startAt + this.request.intervalMs;
    await setTimeout(Math.max(0, startAt - Date.now()), undefined, { signal });
    throwIfAborted(signal);
  }

  async run<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (;;) {
      throwIfAborted(signal);
      if (this.unavailable) throw this.unavailable;
      if (this.recovery) await this.recovery;
      const generation = this.generation;
      await this.throttle(signal);
      // A request waiting for its rate limit must also observe a newly opened circuit.
      if (this.recovery || generation !== this.generation) continue;
      const running = Promise.resolve().then(operation);
      this.active.add(running);
      try {
        let result: T;
        try {
          result = await running;
        } finally {
          this.active.delete(running);
        }
        if (generation === this.generation) this.failures = 0;
        return result;
      } catch (error) {
        throwIfAborted(signal);
        if (!(error instanceof NetworkRequestError)) throw error;
        if (this.unavailable) throw this.unavailable;
        if (this.recovery) {
          await this.recovery;
          continue;
        }
        // Ignore late failures from requests admitted before a successful probe.
        if (generation !== this.generation) continue;
        if (++this.failures < this.request.circuitBreaker.failureThreshold)
          throw error;

        this.generation++;
        const recovered = this.probe(operation, signal, error);
        this.recovery = recovered.then(() => undefined);
        // The initiating caller awaits recovered; peers await recovery.
        void this.recovery.catch(() => undefined);
        try {
          return await recovered;
        } finally {
          this.recovery = undefined;
        }
      }
    }
  }

  private async probe<T>(
    operation: () => Promise<T>,
    signal: AbortSignal,
    initialError: NetworkRequestError,
  ): Promise<T> {
    const { cooldownMs, maxProbeAttempts } = this.request.circuitBreaker;
    let lastError: unknown = initialError;
    for (let attempt = 1; attempt <= maxProbeAttempts; attempt++) {
      this.logger?.warn(
        { attempt, cooldownMs, error: errorMessage(lastError) },
        "站点连接连续失败，暂停请求并等待冷却探测",
      );
      await setTimeout(cooldownMs, undefined, { signal });
      await Promise.allSettled([...this.active]);
      await this.throttle(signal);
      this.logger?.info({ attempt }, "开始站点恢复探测");
      try {
        const result = await operation();
        this.failures = 0;
        this.generation++;
        this.logger?.info({ attempt }, "站点连接已恢复，继续采集");
        return result;
      } catch (error) {
        throwIfAborted(signal);
        if (!(error instanceof NetworkRequestError)) throw error;
        lastError = error;
      }
    }
    this.unavailable = new SiteUnavailableError(lastError, maxProbeAttempts);
    throw this.unavailable;
  }
}
