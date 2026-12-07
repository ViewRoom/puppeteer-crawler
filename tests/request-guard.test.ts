import { describe, expect, it, vi } from "vitest";
import { SiteRequestGuard } from "../src/infrastructure/browser/request-guard.js";
import {
  CrawlError,
  errorMessage,
  NetworkRequestError,
  SiteUnavailableError,
} from "../src/domain/errors.js";
import { config, signal } from "./helpers.js";

const networkError = () =>
  new NetworkRequestError(
    "http://example.test/chapter",
    100,
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("连接超时"), {
        code: "UND_ERR_CONNECT_TIMEOUT",
      }),
    }),
  );

const request = {
  ...config.request,
  circuitBreaker: { failureThreshold: 2, cooldownMs: 20, maxProbeAttempts: 2 },
};

describe("站点请求故障保护", () => {
  it("连续网络失败后共享冷却与单次探测，耗尽探测后阻止后续请求", async () => {
    const opened = Promise.withResolvers<void>();
    const warnings = vi.fn(() => opened.resolve());
    const guard = new SiteRequestGuard(request, {
      info() {},
      warn: warnings,
      error() {},
    });
    const times: number[] = [];
    const operation = vi.fn(async () => {
      times.push(Date.now());
      throw networkError();
    });
    await expect(guard.run(operation, signal())).rejects.toBeInstanceOf(
      NetworkRequestError,
    );
    const owner = guard.run(operation, signal()).catch((error) => error);
    await opened.promise;
    const peerOperation = vi.fn(async () => "不应请求");
    const peer = guard.run(peerOperation, signal()).catch((error) => error);
    const [ownerError, peerError] = await Promise.all([owner, peer]);
    expect(ownerError).toBeInstanceOf(SiteUnavailableError);
    expect(peerError).toBe(ownerError);
    expect(operation).toHaveBeenCalledTimes(4);
    expect(peerOperation).not.toHaveBeenCalled();
    expect(warnings).toHaveBeenCalledTimes(2);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(18);
    expect(times[3]! - times[2]!).toBeGreaterThanOrEqual(18);
    await expect(guard.run(peerOperation, signal())).rejects.toBe(ownerError);
    expect(peerOperation).not.toHaveBeenCalled();
  });

  it("探测成功直接复用响应，释放等待请求并重置连续失败计数", async () => {
    const opened = Promise.withResolvers<void>();
    const guard = new SiteRequestGuard(request, {
      info() {},
      warn() {
        opened.resolve();
      },
      error() {},
    });
    let attempts = 0;
    const operation = vi.fn(async () => {
      if (++attempts <= 2) throw networkError();
      return "探测获得的正文";
    });
    await expect(guard.run(operation, signal())).rejects.toBeInstanceOf(
      NetworkRequestError,
    );
    const owner = guard.run(operation, signal());
    await opened.promise;
    const peerOperation = vi.fn(async () => "另一章正文");
    const peer = guard.run(peerOperation, signal());
    expect(peerOperation).not.toHaveBeenCalled();
    expect(await owner).toBe("探测获得的正文");
    expect(await peer).toBe("另一章正文");
    expect(attempts).toBe(3);
    await expect(
      guard.run(async () => {
        throw networkError();
      }, signal()),
    ).rejects.toBeInstanceOf(NetworkRequestError);
  });

  it("已排队的限速请求不能越过冷却期，旧请求成功也不会提前关闭保护", async () => {
    const slow = Promise.withResolvers<string>();
    const slowStarted = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const guard = new SiteRequestGuard(
      {
        ...request,
        intervalMs: 15,
        circuitBreaker: {
          failureThreshold: 1,
          cooldownMs: 60,
          maxProbeAttempts: 1,
        },
      },
      {
        info() {},
        warn() {
          opened.resolve();
        },
        error() {},
      },
    );
    const old = guard.run(async () => {
      slowStarted.resolve();
      return slow.promise;
    }, signal());
    await slowStarted.promise;
    let calls = 0;
    const recovery = guard.run(async () => {
      if (++calls === 1) throw networkError();
      return "已恢复";
    }, signal());
    const queuedOperation = vi.fn(async () => "排队章节");
    const queued = guard.run(queuedOperation, signal());
    await opened.promise;
    slow.resolve("较早请求成功");
    await old;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(queuedOperation).not.toHaveBeenCalled();
    expect(calls).toBe(1);
    expect(await recovery).toBe("已恢复");
    expect(await queued).toBe("排队章节");
    expect(calls).toBe(2);
  });

  it("手动中止会立即取消冷却与等待请求，不执行探测", async () => {
    const controller = new AbortController();
    const opened = Promise.withResolvers<void>();
    const guard = new SiteRequestGuard(
      {
        ...request,
        circuitBreaker: {
          failureThreshold: 1,
          cooldownMs: 120000,
          maxProbeAttempts: 3,
        },
      },
      {
        info() {},
        warn() {
          opened.resolve();
        },
        error() {},
      },
    );
    const operation = vi.fn(async () => {
      throw networkError();
    });
    const owner = guard
      .run(operation, controller.signal)
      .catch((error) => error);
    await opened.promise;
    const peerOperation = vi.fn(async () => "正文");
    const peer = guard
      .run(peerOperation, controller.signal)
      .catch((error) => error);
    controller.abort(new Error("用户暂停"));
    const errors = await Promise.all([owner, peer]);
    expect(errors.every((error) => error.name === "AbortError")).toBe(true);
    expect(operation).toHaveBeenCalledOnce();
    expect(peerOperation).not.toHaveBeenCalled();
  });

  it("可达响应重置连续失败计数，永久业务错误不启动探测", async () => {
    const warn = vi.fn();
    const guard = new SiteRequestGuard(request, {
      info() {},
      warn,
      error() {},
    });
    const fail = async () => {
      throw networkError();
    };
    await expect(guard.run(fail, signal())).rejects.toBeInstanceOf(
      NetworkRequestError,
    );
    await guard.run(async () => "响应成功", signal());
    await expect(guard.run(fail, signal())).rejects.toBeInstanceOf(
      NetworkRequestError,
    );
    const permanent = new CrawlError("HTTP 404", false);
    await expect(
      guard.run(async () => {
        throw permanent;
      }, signal()),
    ).rejects.toBe(permanent);
    expect(warn).not.toHaveBeenCalled();
  });

  it("错误信息保留嵌套和聚合错误码、地址、耗时，并处理循环 cause", () => {
    const error = networkError();
    expect(errorMessage(error)).toMatch(
      /example.test\/chapter.*100ms.*UND_ERR_CONNECT_TIMEOUT.*连接超时/,
    );
    const cause = Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    });
    const aggregate = new AggregateError([cause], "多个连接失败");
    aggregate.cause = aggregate;
    expect(errorMessage(aggregate)).toContain(
      "[ECONNREFUSED] connection refused",
    );
  });
});
