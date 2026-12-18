import { z } from "zod";

const httpUrl = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "只支持 HTTP(S) URL");
const pagination = z
  .object({
    selector: z.string().min(1),
    text: z.string().min(1).optional(),
    maxPages: z.number().int().positive().max(100_000).default(1000),
  })
  .strict();

export const siteSchema = z
  .object({
    name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    transport: z.enum(["browser", "http"]).default("browser"),
    baseUrls: z.array(httpUrl).default([]),
    catalogUrls: z.array(httpUrl).optional(),
    selectors: z
      .object({
        novelTitle: z.string().min(1).optional(),
        novelAuthor: z.string().min(1).optional(),
        chapterList: z.string().min(1),
        chapterContent: z.string().min(1),
        remove: z.array(z.string().min(1)).default([]),
        removeText: z.array(z.string().min(1)).optional(),
      })
      .strict(),
    pagination: z
      .object({
        catalog: pagination.optional(),
        content: pagination.optional(),
      })
      .strict()
      .default({}),
    request: z
      .object({
        timeoutMs: z.number().int().positive().max(300_000).default(30_000),
        connectTimeoutMs: z
          .number()
          .int()
          .positive()
          .max(300_000)
          .default(30_000),
        retries: z.number().int().min(0).max(10).default(3),
        retryDelayMs: z.number().int().min(0).max(60_000).default(1000),
        intervalMs: z.number().int().min(0).max(60_000).default(500),
        circuitBreaker: z
          .object({
            failureThreshold: z.number().int().positive().max(100).default(5),
            cooldownMs: z
              .number()
              .int()
              .positive()
              .max(3_600_000)
              .default(120_000),
            maxProbeAttempts: z.number().int().positive().max(10).default(3),
          })
          .strict()
          .prefault({}),
      })
      .strict()
      .prefault({}),
    concurrency: z.number().int().positive().max(20).default(2),
  })
  .strict()
  .transform((site) => ({
    ...site,
    baseUrls: [
      ...new Set(site.baseUrls.map((value) => `${new URL(value).origin}/`)),
    ],
    // Older configurations stored default catalogs in baseUrls.
    catalogUrls:
      site.catalogUrls ??
      site.baseUrls.filter((value) => {
        const url = new URL(value);
        return url.pathname !== "/" || Boolean(url.search);
      }),
  }));

export type SiteConfig = z.infer<typeof siteSchema>;
