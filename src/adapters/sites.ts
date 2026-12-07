import { siteSchema } from "./config.js";

export const builtinSites = [
  {
    name: "bingfengxs",
    transport: "http",
    baseUrls: ["http://www.bingfengxs.com/"],
    catalogUrls: ["http://www.bingfengxs.com/198/198226/"],
    selectors: {
      novelTitle: ".ml_title h1",
      chapterList: ".ml_main dd a",
      chapterContent: ".yd_text2",
      remove: ["#center_tip", "script", "style", "ins"],
    },
    request: {
      timeoutMs: 30000,
      retries: 3,
      retryDelayMs: 1000,
      intervalMs: 1000,
    },
    concurrency: 2,
  },
  {
    name: "xuanhuange",
    transport: "http",
    baseUrls: ["http://www.xuanhuange.info/"],
    catalogUrls: ["http://www.xuanhuange.info/files/article/html/81/81054/"],
    selectors: {
      novelTitle: "#bookinfo .booktitle h1",
      chapterList: "#readerlist > ul > li > a",
      chapterContent: "#content",
      remove: [
        'a[href^="/files/article/html/"][href$="/"]',
        "script",
        "style",
        "ins",
      ],
      removeText: ["随机推荐："],
    },
    request: {
      timeoutMs: 30000,
      connectTimeoutMs: 30000,
      retries: 3,
      retryDelayMs: 10000,
      intervalMs: 5000,
      circuitBreaker: {
        failureThreshold: 5,
        cooldownMs: 120000,
        maxProbeAttempts: 3,
      },
    },
    concurrency: 1,
  },
  {
    name: "deqixs",
    baseUrls: ["https://www.deqixs.com/"],
    catalogUrls: ["https://www.deqixs.com/xiaoshuo/250/"],
    selectors: {
      novelTitle: "h1 > a",
      chapterList: "#list > ul > li > a",
      chapterContent: ".container > .con",
    },
    pagination: {
      catalog: { selector: "#pages > a.gr", maxPages: 1000 },
      content: {
        selector: "div.prenext > span:nth-child(3) > a",
        text: "下一页",
        maxPages: 100,
      },
    },
    request: { timeoutMs: 10_000, retries: 4 },
    concurrency: 2,
  },
  {
    name: "xuanyge",
    baseUrls: ["http://www.xuanyge.org/"],
    catalogUrls: ["http://www.xuanyge.org/files/article/html/187/187765/"],
    selectors: {
      novelTitle: "#bookinfo > div.bookright > div.booktitle > h1",
      chapterList: ".all-chapter .listmain dl dd a",
      chapterContent: "#chaptercontent",
    },
  },
  {
    name: "owlook",
    baseUrls: ["https://owlook.com.cn/"],
    catalogUrls: [
      "https://owlook.com.cn/chapter?url=http://www.ibiqugu.net/70/70109/&novels_name=%E6%B2%A1%E9%92%B1%E4%BF%AE%E4%BB%80%E4%B9%88%E4%BB%99%EF%BC%9F",
    ],
    selectors: {
      novelTitle: "#info h1",
      chapterList: "#list dl dd a",
      chapterContent: ".show-content",
      remove: ["script", "style", "ins", "iframe", ".adsbygoogle"],
    },
    request: { intervalMs: 5000, retryDelayMs: 10000 },
    concurrency: 1,
  },
].map((site) => siteSchema.parse(site));
