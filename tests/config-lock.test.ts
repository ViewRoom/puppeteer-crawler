import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import {
  canonicalUrl,
  loadCustomSites,
  loadSites,
  siteSchema,
} from "../src/adapters/config.js";
import { builtinSites } from "../src/adapters/sites.js";
import { acquireRunLock } from "../src/infrastructure/storage/lock.js";
import { config } from "./helpers.js";

const dirs: string[] = [];
function directory() {
  const dir = mkdtempSync(join(tmpdir(), "crawler-config-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  dirs.length = 0;
});

it("配置默认值与 HTTP URL 校验，拒绝未知字段和越界并发", () => {
  expect(
    siteSchema.parse({
      name: "new",
      selectors: { chapterList: "a", chapterContent: "main" },
    }).request.retries,
  ).toBe(3);
  expect(() => siteSchema.parse({ ...config, concurrency: 0 })).toThrow();
  expect(() => siteSchema.parse({ ...config, typo: true })).toThrow();
  expect(() =>
    siteSchema.parse({ ...config, baseUrls: ["file:///tmp/a"] }),
  ).toThrow();
  expect(canonicalUrl("/chapter#top", "https://example.test/book")).toBe(
    "https://example.test/chapter",
  );
});

it("自定义 JSON 同名覆盖内置站点，无需修改源码", async () => {
  const path = join(directory(), "sites.json");
  writeFileSync(path, JSON.stringify({ ...config, name: "deqixs" }));
  const sites = await loadSites(path);
  expect(sites).toHaveLength(builtinSites.length);
  expect(
    sites.find((site) => site.name === "deqixs")?.selectors.chapterContent,
  ).toBe("#content");
});

it("旧配置补全连接超时及故障保护默认值，拒绝非法保护参数", () => {
  const site = siteSchema.parse({
    name: "legacy",
    selectors: { chapterList: "a", chapterContent: "main" },
  });
  expect(site.request.connectTimeoutMs).toBe(30000);
  expect(site.request.circuitBreaker).toEqual({
    failureThreshold: 5,
    cooldownMs: 120000,
    maxProbeAttempts: 3,
  });
  for (const circuitBreaker of [
    { failureThreshold: 0 },
    { cooldownMs: 0 },
    { cooldownMs: 3600001 },
    { maxProbeAttempts: 0 },
    { unknown: true },
  ]) {
    expect(() =>
      siteSchema.parse({
        ...site,
        request: { ...site.request, circuitBreaker },
      }),
    ).toThrow();
  }
  expect(() =>
    siteSchema.parse({
      ...site,
      request: { ...site.request, connectTimeoutMs: 0 },
    }),
  ).toThrow();
});

it("站点域名与默认目录分离，兼容旧目录配置且不会用首页补充空目录", () => {
  const { catalogUrls: _catalogUrls, ...legacy } = config;
  const migrated = siteSchema.parse({
    ...legacy,
    baseUrls: [
      "http://example.test/book/1/",
      "http://example.test/book/2/",
      "https://other.test/chapter?url=book",
    ],
  });
  expect(migrated.baseUrls).toEqual([
    "http://example.test/",
    "https://other.test/",
  ]);
  expect(migrated.catalogUrls).toEqual([
    "http://example.test/book/1/",
    "http://example.test/book/2/",
    "https://other.test/chapter?url=book",
  ]);
  expect(siteSchema.parse(migrated)).toEqual(migrated);
  expect(
    siteSchema.parse({ ...legacy, baseUrls: ["http://example.test/"] })
      .catalogUrls,
  ).toEqual([]);
  expect(
    siteSchema.parse({ ...migrated, catalogUrls: [] }).catalogUrls,
  ).toEqual([]);
  expect(() =>
    siteSchema.parse({ ...config, catalogUrls: ["file:///tmp/book"] }),
  ).toThrow();
});

it("玄幻阁示例与内置规则一致，拒绝空的正文清理文本", async () => {
  const sites = await loadCustomSites("examples/xuanhuange.json");
  expect(sites).toEqual([
    builtinSites.find((site) => site.name === "xuanhuange"),
  ]);
  expect(() =>
    siteSchema.parse({
      ...config,
      selectors: { ...config.selectors, removeText: [""] },
    }),
  ).toThrow();
});

it("owlook 示例与内置规则一致，使用当前无 www 域名及目录", async () => {
  const sites = await loadCustomSites("examples/owlook.json");
  const site = builtinSites.find((site) => site.name === "owlook")!;
  expect(sites).toEqual([site]);
  expect(site.baseUrls).toEqual(["https://owlook.com.cn/"]);
  const catalog = new URL(site.catalogUrls[0]!);
  expect(catalog.hostname).toBe("owlook.com.cn");
  expect(catalog.searchParams.get("novels_name")).toBe("没钱修什么仙？");
});

it("采集进程互斥且能恢复死进程留下的锁", () => {
  const path = join(directory(), "crawler.sqlite");
  const release = acquireRunLock(path);
  expect(() => acquireRunLock(path)).toThrow("已有采集进程");
  release();
  const db = new DatabaseSync(path);
  db.prepare("INSERT INTO run_lock(id, pid, token) VALUES (1, ?, 'stale')").run(
    1_000_000_000,
  );
  db.close();
  const releaseRecovered = acquireRunLock(path);
  expect(() => acquireRunLock(path)).toThrow("已有采集进程");
  releaseRecovered();
});
