export class CrawlError extends Error {
  constructor(
    message: string,
    public readonly retryable = true,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CrawlError";
  }
}

export class NotFoundError extends Error {}
export class ConflictError extends Error {}

export function errorMessage(error: unknown): string {
  const seen = new Set<unknown>();
  function describe(value: unknown, depth: number): string {
    if (!(value instanceof Error)) return String(value);
    if (seen.has(value) || depth > 5) return "";
    seen.add(value);
    const code = (value as Error & { code?: string }).code;
    const details = [code ? `[${code}] ${value.message}` : value.message];
    if (value.cause) details.push(describe(value.cause, depth + 1));
    if (value instanceof AggregateError)
      details.push(...value.errors.map((child) => describe(child, depth + 1)));
    return details.filter(Boolean).join(": ");
  }
  return describe(error, 0);
}

export class NetworkRequestError extends CrawlError {
  constructor(
    public readonly url: string,
    public readonly elapsedMs: number,
    cause: unknown,
  ) {
    super(`网络请求失败: ${url} (耗时 ${elapsedMs}ms)`, true, { cause });
    this.name = "NetworkRequestError";
  }
}

export class SiteUnavailableError extends CrawlError {
  constructor(cause: unknown, probes: number) {
    super(
      `站点连接持续失败，${probes} 次冷却探测后仍未恢复，任务已自动暂停；请待站点恢复后补采失败及未完成章节`,
      false,
      { cause },
    );
    this.name = "SiteUnavailableError";
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}
