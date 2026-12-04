import { createRequire } from "node:module";
import readline from "node:readline";

const require = createRequire(new URL("../viewer/package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.CHROME || undefined,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
page.on("pageerror", error => console.error(error.message));
try {
  await page.addInitScript(() => {
    const observer = window.glassboxBenchmark = { running: false };
    window.addEventListener("glassbox:paint", ({ detail }) => {
      if (!observer.running || !detail?.id || observer.seen.has(detail.id)) return;
      observer.seen.add(detail.id);
      const now = Date.now();
      if (detail.ts) observer.observedToPaint.push(now - Date.parse(detail.ts));
      if (detail.receivedAt) observer.receivedToPaint.push(now - Date.parse(detail.receivedAt));
      if (Number.isFinite(detail.frameMs) && !observer.countedPaint) {
        observer.countedPaint = true;
        observer.paintCost.push(detail.frameMs);
        queueMicrotask(() => { observer.countedPaint = false; });
      }
    });
    observer.begin = () => {
      observer.running = true;
      observer.seen = new Set();
      observer.observedToPaint = [];
      observer.receivedToPaint = [];
      observer.paintCost = [];
      observer.animationIntervals = [];
      observer.drawIntervals = [];
      const listener = element => {
        let previous = null;
        const frames = new MutationObserver(() => {
          const now = performance.now();
          if (previous !== null) observer.drawIntervals.push(now - previous);
          previous = now;
        });
        frames.observe(element, { attributes: true, attributeFilter: ["data-frames"] });
        return frames;
      };
      const scene = document.querySelector("[data-renderer]");
      observer.frames = scene ? listener(scene) : null;
      let previous = null;
      const sample = timestamp => {
        if (!observer.running) return;
        if (previous !== null) observer.animationIntervals.push(timestamp - previous);
        previous = timestamp;
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    };
    observer.end = () => {
      observer.running = false;
      observer.frames?.disconnect();
      const stats = values => {
        const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
        if (!sorted.length) return { count: 0 };
        const percentile = rank => sorted[Math.ceil(rank * sorted.length) - 1];
        return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1) };
      };
      return {
        observedToPaintMs: stats(observer.observedToPaint),
        receivedToPaintMs: stats(observer.receivedToPaint),
        paintCostMs: stats(observer.paintCost),
        animationIntervalMs: stats(observer.animationIntervals),
        drawIntervalMs: stats(observer.drawIntervals),
        renderer: document.querySelector("[data-renderer]")?.dataset.renderer || "unknown",
        viewport: [window.innerWidth, window.innerHeight],
        visibility: document.visibilityState,
      };
    };
  });
  const response = await page.goto(process.argv[2], { waitUntil: "load" });
  if (!response?.ok()) throw new Error(`viewer failed to load: ${response?.status()}`);
  await page.locator("canvas").first().waitFor({ state: "attached" });
  await page.locator('#connection[data-state="connected"]').waitFor({ state: "attached" });
  console.log(JSON.stringify({ ready: true }));
  const input = readline.createInterface({ input: process.stdin, terminal: false });
  for await (const line of input) {
    if (line === "begin") {
      await page.evaluate(() => window.glassboxBenchmark.begin());
      console.log(JSON.stringify({ began: true }));
    } else if (line === "end") {
      const result = await page.evaluate(() => window.glassboxBenchmark.end());
      console.log(JSON.stringify({ ...result, browserVersion: browser.version() }));
      break;
    }
  }
  input.close();
} finally {
  await browser.close();
}
