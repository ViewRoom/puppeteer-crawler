import { createServer, type Server } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BrowserSource } from "../src/infrastructure/browser/source.js";
import { CrawlService } from "../src/application/crawl.js";
import { Store } from "../src/infrastructure/storage/store.js";
import { siteSchema } from "../src/adapters/config.js";
import { errorMessage, NetworkRequestError } from "../src/domain/errors.js";
import { config, signal, silent } from "./helpers.js";

let server: Server;
let base: string;
let outage = true;
let firstRequests = 0;
const requests: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url || "/";
    requests.push(url);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url === "/book") {
      response.end(
        '<h1>连接故障恢复测试</h1><div class="chapters"><a href="/1">序章</a><a href="/2">第二章</a><a href="/3">第三章</a><a href="/4">第四章</a></div>',
      );
    } else if (url === "/1") {
      firstRequests++;
      response.end('<div id="content">已保存的正文</div>');
    } else if (url === "/body-timeout") {
      response.write('<div id="content">尚未完整发送');
    } else if (outage) {
      request.socket.destroy();
    } else {
      response.end('<div id="content">补采正文</div>');
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("启动测试服务器失败");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it("HTTP 断连耗尽探测后自动暂停，保留成功和未完成章节，恢复补采不重复下载", async () => {
  const store = new Store(":memory:");
  const logger = { ...silent, warn: vi.fn(), error: vi.fn() };
  const site = siteSchema.parse({
    ...config,
    transport: "http",
    concurrency: 1,
    request: {
      ...config.request,
      circuitBreaker: {
        failureThreshold: 2,
        cooldownMs: 20,
        maxProbeAttempts: 2,
      },
    },
  });
  const service = new CrawlService(store, logger);
  try {
    const result = await service.start(site, `${base}/book`, signal());
    expect(result).toMatchObject({
      status: "paused",
      succeeded: 1,
      pending: 3,
      failed: 0,
    });
    expect(result.error).toMatch(/自动暂停.*UND_ERR_SOCKET/);
    expect(requests).not.toContain("/3");
    expect(requests).not.toContain("/4");
    expect(
      logger.warn.mock.calls.some(([, message]) =>
        message.includes("冷却探测"),
      ),
    ).toBe(true);
    expect(store.items(result.id).map(({ status }) => status)).toEqual([
      "succeeded",
      "pending",
      "pending",
      "pending",
    ]);
    outage = false;
    const recovered = await service.run(result.id, signal(), true);
    expect(recovered).toMatchObject({
      status: "completed",
      succeeded: 4,
      pending: 0,
      failed: 0,
    });
    expect(firstRequests).toBe(1);
    expect(store.chapters(result.bookId)[0]?.content).toBe("已保存的正文");
  } finally {
    store.close();
  }
});

it("响应正文超时保留 URL、耗时和底层原因", async () => {
  const site = siteSchema.parse({
    ...config,
    transport: "http",
    request: { ...config.request, timeoutMs: 80 },
  });
  const source = await BrowserSource.create(site, signal());
  try {
    const error = await source
      .readChapter(`${base}/body-timeout`, signal())
      .catch((error) => error);
    expect(error).toBeInstanceOf(NetworkRequestError);
    expect(errorMessage(error)).toMatch(/body-timeout.*耗时 \d+ms.*timeout/i);
  } finally {
    await source.close();
  }
});

it("连接超时配置实际作用于 TLS 握手，不受 fetch 默认 10 秒限制", async () => {
  const sockets = new Set<import("node:net").Socket>();
  const stalled = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  stalled.listen(0, "127.0.0.1");
  await once(stalled, "listening");
  const address = stalled.address();
  if (!address || typeof address === "string")
    throw new Error("启动握手测试服务器失败");
  const site = siteSchema.parse({
    ...config,
    transport: "http",
    request: { ...config.request, timeoutMs: 2000, connectTimeoutMs: 80 },
  });
  const source = await BrowserSource.create(site, signal());
  try {
    const error = await source
      .readChapter(`https://127.0.0.1:${address.port}/chapter`, signal())
      .catch((error) => error);
    expect(error).toBeInstanceOf(NetworkRequestError);
    expect(errorMessage(error)).toContain("UND_ERR_CONNECT_TIMEOUT");
    expect(error.elapsedMs).toBeGreaterThanOrEqual(50);
    expect(error.elapsedMs).toBeLessThan(1800);
  } finally {
    await source.close();
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => stalled.close(() => resolve()));
  }
});
