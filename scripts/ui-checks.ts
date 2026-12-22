/**
 * Keyboard, component and visual checks on the demo (item 63), in a real browser:
 *
 *   node scripts/ui-checks.ts <demo-url> [--update]
 *
 * scripts/demo.ts runs it with --ui-checks (CI's ui-checks job). Each check drives the app the
 * way a person would (keys, clicks) and waits for what should happen: for an element, a URL,
 * or the page idle (render-audit-drive.ts quietFor), never for so many milliseconds. The visual
 * checks hold a few steady views to the pictures in scripts/ui-baselines/, pixel by pixel within
 * a small tolerance, drawn the same way on any machine: one viewport, a device scale of 1, and
 * the app's fonts swapped for Geist (SIL Open Font License), read from the copy Next.js ships,
 * so no system font reaches a picture. --update writes the pictures afresh from this server,
 * to be committed after looking at them; every run also leaves what it drew in ui-checks-out/.
 * A missing picture is written, not failed. Every page and tab is also read for accessibility
 * faults (scripts/ui-axe.ts). Exits 1 on any failure. Demo only: it refuses any
 * other server.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { axeFaults } from "./ui-axe.ts";
import { openWorker, quietFor, quietProbe } from "./render-audit-drive.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINES = path.join(ROOT, "scripts", "ui-baselines");
/** What this run drew, by the baselines' names (CI uploads it). */
const OUT = path.join(ROOT, "ui-checks-out");
/** The one font every picture is drawn in: Geist, as Next.js ships it (installed with the lockfile's next). */
const FONT_DIR = path.join(path.dirname(createRequire(import.meta.url).resolve("next/package.json")), "dist", "next-devtools", "server", "font");
const FONTS: Record<string, string> = { "sans.woff2": "geist-latin.woff2", "mono.woff2": "geist-mono-latin.woff2" };
/** How much may differ before a view fails: a pixel differs when a channel moves by more than DELTA; the share of such pixels may be up to SHARE. */
export const DELTA = 48;
export const SHARE = 0.02;

/** Steady views: no clock, no animation, the demo's fixed data. */
export const VIEWS: { name: string; at: string; theme: "terminal" | "dark" | "light" }[] = [
  { name: "help-terminal", at: "/help", theme: "terminal" },
  { name: "settings-light", at: "/settings?tab=general", theme: "light" },
  { name: "net-worth-dark", at: "/net-worth", theme: "dark" },
];

/** How long any one wait may take before it counts as hung. Never a pace a slow machine has to keep. */
const HUNG_MS = 60_000;

/** fresh: a browser that has never seen the app (the first-run tour); the others start with it seen. */
type Check = { name: string; fresh?: boolean; run: (page: Page) => Promise<void> };

/** The command line, once the app around the page has drawn it and listens for its keys. */
const commandLine = async (page: Page) => {
  await page.locator("header [data-command-root] input").first().waitFor();
  await idle(page);
  await page.keyboard.press("Control+k");
};

/** The page idle (render-audit-drive.ts quietFor): drawn and hydrated, nothing loading or verifying, and out of work since its last change. */
const idle = (page: Page) => page.waitForFunction(quietFor, undefined, { polling: 20, timeout: HUNG_MS });

const settle = async (page: Page) => {
  await page.waitForFunction(() => document.querySelectorAll('[data-clearance="cleared"]').length > 0, null, { timeout: HUNG_MS });
  await idle(page);
};

/** The command line's highlighted suggestion reads `text`: what Enter will do. */
const highlighted = (page: Page, text: string) => page.locator('[role="option"][aria-selected="true"]', { hasText: text }).waitFor();

function expect(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

export const CHECKS: Check[] = [
  {
    // What the render audit and these checks wait on. It once took an empty page for a finished one, and (under the
    // audit's pinned clock) a 50 ms timer for an idle browser: red runs on slow runners, with nothing wrong in the app.
    name: "The audit's idle check waits out an empty page and a busy one, with the clock pinned",
    run: async (page) => {
      const base = new URL("/", (await page.goto("/api/app-password"))!.url()).origin;
      const w = await openWorker(page.context().browser()!, { base, settleMs: HUNG_MS, today: "2026-07-15", unlock: false, drillsPerView: 0, drawersPerView: 0 });
      try {
        // Empty, as the app's frame is before its script runs; then drawn, with work still queued behind it.
        const html = `<!doctype html><body><div></div><script>
          setTimeout(() => {
            const main = document.createElement("main");
            main.id = "main";
            main.__reactFiber$check = {};
            document.body.append(main);
            const queue = new MessageChannel();
            let left = 100;
            queue.port1.onmessage = () => {
              for (let i = 0, x = 0; i < 2e6; i++) x += i;
              if (left--) queue.port2.postMessage(0);
              else window.worked = true;
            };
            queue.port2.postMessage(0);
          }, 300);
        </script></body>`;
        await w.page.route("**/__idle-check", (r) => r.fulfill({ status: 200, contentType: "text/html", body: html }));
        await w.page.goto(`${base}/__idle-check`);
        await idle(w.page);
        expect(await w.page.evaluate(() => (window as unknown as { worked?: boolean }).worked === true), "it called the page ready before its work was done");
      } finally {
        await w.context.close();
      }
    },
  },
  {
    name: "? shows the keys for where you are, and Esc closes them",
    run: async (page) => {
      await page.goto("/net-worth");
      await settle(page);
      await page.locator("main").focus();
      await page.keyboard.press("Shift+?");
      await page.locator('[role="dialog"]').first().waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"]').first().waitFor({ state: "detached" });
    },
  },
  {
    name: "G then a letter jumps to a page",
    run: async (page) => {
      await page.goto("/help");
      await idle(page);
      await page.locator("main").focus();
      // Sent together: the app waits 1.5 s for the second key, and a stalled runner mustn't come between them.
      await Promise.all([page.keyboard.press("g"), page.keyboard.press("c")]);
      await page.waitForURL(/\/cash-flow/);
    },
  },
  {
    name: "Ctrl K reaches the command line, and a code goes to its page",
    run: async (page) => {
      await page.goto("/help");
      await commandLine(page);
      expect(await page.evaluate(() => document.activeElement?.tagName === "INPUT"), "the command line didn't take the keys");
      await page.keyboard.type("NW");
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/net-worth/);
    },
  },
  {
    name: "SPLIT puts a page beside this one",
    run: async (page) => {
      await page.goto("/net-worth");
      await commandLine(page);
      await page.keyboard.type("split tax");
      await highlighted(page, "beside this page");
      await page.keyboard.press("Enter");
      await page.locator('section[aria-label^="Beside"] iframe').waitFor();
      await page.keyboard.press("Control+k");
      await page.keyboard.type("split");
      await highlighted(page, "Close the split view");
      await page.keyboard.press("Enter");
      await page.locator('section[aria-label^="Beside"]').waitFor({ state: "detached" });
    },
  },
  {
    name: "A Dashboard panel says what it is (I), and the arrows move between panels",
    run: async (page) => {
      await page.goto("/");
      await settle(page);
      await page.locator("[data-panel]").first().focus();
      await page.keyboard.press("ArrowRight");
      const second = await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-panel]")[1]);
      expect(second, "ArrowRight didn't move to the next panel");
      await page.keyboard.press("i");
      await page.locator('[data-panel] [role="dialog"]').first().waitFor();
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "A figure opens its proof, which copies as text and pins",
    run: async (page) => {
      await page.goto("/net-worth");
      await settle(page);
      await page.locator('main [data-clearance="cleared"]').first().click();
      const drawer = page.locator(".pf-drawer");
      await drawer.locator("[data-proof-actions]").waitFor();
      await drawer.getByRole("button", { name: "Pin" }).click();
      expect((await drawer.getByRole("button", { name: "Unpin" }).count()) === 1, "Pin didn't pin");
      await drawer.getByRole("button", { name: "Unpin" }).click();
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
    },
  },
  {
    name: "The demo offers its tour once, and Esc ends it",
    fresh: true,
    run: async (page) => {
      await page.goto("/help");
      await page.locator('[role="dialog"][aria-label^="Tour"]').waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"][aria-label^="Tour"]').waitFor({ state: "detached" });
      await page.reload();
      // The tour says what it decided as soon as it decides (components/shell/Tour.tsx data-pf-tour).
      await page.locator("html[data-pf-tour]").waitFor({ state: "attached" });
      const decided = await page.locator("html").getAttribute("data-pf-tour");
      expect(decided === "not-offered", `the tour came back after it was ended (it says ${decided})`);
    },
  },
];

/**
 * A picture of the page once it is drawn: idle (nothing loading or verifying, an idle period
 * since its last change), with the pinned fonts loaded, then idle again (a font that arrives
 * lays the page out anew).
 */
async function steadyShot(page: Page): Promise<Buffer> {
  await idle(page);
  // Both pinned faces loaded and the page drawing in them. (document.fonts.check alone says yes for a family nobody defined.)
  const why = await page.evaluate(async () => {
    const faces = [...document.fonts].filter((f) => ["UiChecksSans", "UiChecksMono"].includes(f.family.replace(/"/g, "")));
    await Promise.all(faces.map((f) => f.load().catch(() => f)));
    await document.fonts.ready;
    if (faces.length !== 2 || faces.some((f) => f.status !== "loaded")) return `pinned faces: ${faces.map((f) => `${f.family} ${f.status}`).join(", ") || "none"}`;
    const body = getComputedStyle(document.body).fontFamily;
    return body.includes("UiChecksSans") ? null : `the page draws in ${body}`;
  });
  if (why) throw new Error(`The pinned fonts aren't drawn (${why}): a picture would be drawn in the machine's own fonts.`);
  await idle(page);
  return page.screenshot();
}

/**
 * A context every check and picture runs in: one viewport, a device scale of 1, no motion,
 * the idle probe, and the app's fonts swapped for the pinned ones (served from Next.js's copy;
 * the page's own CSP is set aside so the style that swaps them applies, nothing else).
 */
async function context(browser: Browser, base: string): Promise<BrowserContext> {
  for (const f of Object.values(FONTS)) if (!existsSync(path.join(FONT_DIR, f))) throw new Error(`${path.join(FONT_DIR, f)} is missing: the UI checks pin their pictures to that font (did next move it?).`);
  const ctx = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce", bypassCSP: true });
  await ctx.route("**/__ui-checks-font/*", (r) => {
    const name = new URL(r.request().url()).pathname.split("/").pop()!;
    const file = FONTS[name];
    return file ? r.fulfill({ status: 200, contentType: "font/woff2", body: readFileSync(path.join(FONT_DIR, file)) }) : r.fulfill({ status: 404 });
  });
  // Neither is a node in the page (a <style> there is dropped when React hydrates <html>): the faces go to
  // document.fonts, the rules to an adopted style sheet.
  await ctx.addInitScript(() => {
    for (const [family, file] of [
      ["UiChecksSans", "sans"],
      ["UiChecksMono", "mono"],
    ]) {
      const face = new FontFace(family!, `url(/__ui-checks-font/${file}.woff2) format("woff2")`, { weight: "100 900" });
      document.fonts.add(face);
      void face.load().catch(() => {});
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      [
        ':root, :root * { --ui-font: "UiChecksSans" !important; --font-ui: "UiChecksSans" !important; --font-mono: "UiChecksMono" !important; }',
        'html, body, body * { font-family: "UiChecksSans" !important; }',
        'code, pre, kbd, samp, .font-mono, code *, pre *, kbd *, .font-mono * { font-family: "UiChecksMono" !important; }',
      ].join("\n"),
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  await ctx.addInitScript(quietProbe);
  ctx.setDefaultTimeout(HUNG_MS);
  return ctx;
}

/** The share of pixels that differ between two pictures of the same size, compared in the page (no image library needed). */
async function differs(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ({ a, b, delta }) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      };
      const [x, y] = await Promise.all([load(a), load(b)]);
      if (x.width !== y.width || x.height !== y.height) return 1;
      let off = 0;
      for (let i = 0; i < x.data.length; i += 4) if (Math.abs(x.data[i]! - y.data[i]!) > delta || Math.abs(x.data[i + 1]! - y.data[i + 1]!) > delta || Math.abs(x.data[i + 2]! - y.data[i + 2]!) > delta) off++;
      return off / (x.width * x.height);
    },
    { a: a.toString("base64"), b: b.toString("base64"), delta: DELTA },
  );
}

async function launch(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  const exe = process.env.RENDER_AUDIT_BROWSER?.trim();
  if (exe) return chromium.launch({ executablePath: exe, headless: true });
  return chromium.launch({ channel: "chrome", headless: true }).catch(() => chromium.launch({ channel: "msedge", headless: true }));
}

export async function uiChecks(base: string, opts: { update?: boolean } = {}): Promise<string[]> {
  const who = (await fetch(`${base}/api/app-password`).then((r) => r.json(), () => null)) as { demo?: boolean } | null;
  if (!who?.demo) throw new Error(`${base} isn't the demo: the UI checks only drive the made-up household.`);
  const failures: string[] = [];
  const browser = await launch();
  try {
    for (const c of CHECKS) {
      const ctx = await context(browser, base);
      if (!c.fresh) await ctx.addInitScript(() => localStorage.setItem("pf-tour-done", "1"));
      const page = await ctx.newPage();
      const t0 = Date.now();
      try {
        await c.run(page);
        console.log(`ok    ${c.name} (${Date.now() - t0} ms)`);
      } catch (e) {
        failures.push(`${c.name}: ${(e as Error).message.split("\n")[0]}`);
        console.log(`FAIL  ${c.name}: ${(e as Error).message.split("\n")[0]}`);
      }
      await ctx.close();
    }
    const t0 = Date.now();
    const { views, faults } = await axeFaults(
      ROOT,
      async () => {
        const ctx = await context(browser, base);
        await ctx.addInitScript(() => localStorage.setItem("pf-tour-done", "1"));
        return ctx;
      },
      idle,
    );
    failures.push(...faults.map((f) => `Accessibility: ${f}`));
    console.log(`${faults.length ? "FAIL " : "ok   "} Accessibility: ${views} pages and tabs read, ${faults.length} fault(s) (${Date.now() - t0} ms)`);
    mkdirSync(BASELINES, { recursive: true });
    mkdirSync(OUT, { recursive: true });
    for (const v of VIEWS) {
      const ctx = await context(browser, base);
      await ctx.addInitScript((theme) => {
        localStorage.setItem("pf-theme", theme);
        localStorage.setItem("pf-tour-done", "1");
      }, v.theme);
      const page = await ctx.newPage();
      await page.goto(v.at);
      if (v.at !== "/help" && !v.at.startsWith("/settings")) await settle(page);
      const shot = await steadyShot(page);
      writeFileSync(path.join(OUT, `${v.name}.png`), shot);
      const file = path.join(BASELINES, `${v.name}.png`);
      if (opts.update || !existsSync(file)) {
        writeFileSync(file, shot);
        console.log(`wrote ${path.relative(ROOT, file)}`);
      } else {
        const share = await differs(page, readFileSync(file), shot);
        const line = `${v.name}: ${(share * 100).toFixed(2)}% of pixels differ (up to ${SHARE * 100}% allowed)`;
        if (share > SHARE) failures.push(line);
        console.log(`${share > SHARE ? "FAIL " : "ok   "} ${line}`);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  return failures;
}

if (process.argv[1]?.endsWith("ui-checks.ts")) {
  const base = process.argv[2]?.replace(/\/$/, "");
  if (!base || base.startsWith("--")) {
    console.error("Usage: node scripts/ui-checks.ts <demo-url> [--update]");
    process.exit(2);
  }
  uiChecks(base, { update: process.argv.includes("--update") }).then(
    (f) => {
      if (f.length) {
        console.error(`${f.length} UI check(s) failed:\n  ${f.join("\n  ")}`);
        process.exit(1);
      }
      console.log("Every UI check passed.");
    },
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
