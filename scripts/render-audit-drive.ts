/**
 * The render audit's browser side (scripts/render-audit.ts runs it): opens one tab of one
 * page, clicks through every view it offers, and records what each draws, exactly as the
 * browser saw it. It judges nothing: render-audit.ts holds what this records to the proof
 * sweep (lib/book/proof/renderAudit.ts), fresh on every run, so a unit's recording can be
 * kept and reused while everything it was drawn from is unchanged (render-audit-cache.ts).
 * For that, this file imports nothing it runs from the app, and records every request a unit
 * made, to be asked again and compared.
 */
import type { Browser, BrowserContext, Locator, Page, Request } from "playwright-core";

/** A unit of the audit: a page's tab, or one part of one (a share of its views, when a tab is split to run on several workers). */
export type Unit = { route: string; tab: { id: string; label: string } | null; part?: { i: number; n: number } | null };
export type DrawnFigure = { key: string; shown: string; shownKind: "" | "cents" | "ratio" | "text"; perMonths: number | null; clearance: string; text: string; drawn?: string };
/** A proof drawer as drawn: the money and rates it shows and the proof the server answered (held to each other in render-audit.ts). */
export type RawDrawer = { key: string; tokens: string[]; proof: unknown; perMonths: number | null } | { key: string; none: string };
export type RawView = {
  view: string;
  figures: DrawnFigure[];
  strays: string[];
  chart?: string[];
  errors: string[];
  whatIf?: { why: string; figures: { key: string; clearance: string }[]; tokens: string[] }[];
  rawDrawers?: RawDrawer[];
};
/** A request a unit's page made, as needed to ask it again: path and query, method, the headers the answer can turn on, and a POST's body. */
export type Asked = { method: string; url: string; headers: Record<string, string>; body?: string };
/** What a unit drew; a page's own unit (part 0) also lists the page's tabs. `draws` counts every look, `repeats` those that drew nothing new. */
export type UnitRun = Unit & { views: RawView[]; ms: number; skipped?: string; tabs?: Unit[]; draws: number; repeats: number; drawers: number; settleMs?: number; collectMs?: number; rereads?: number; rereadMs?: number; drillWaits?: number; drillWaitMs?: number; asked?: Asked[]; diag?: string };

export const unitName = (u: Unit) => `${u.tab ? `${u.route} › ${u.tab.label}` : u.route}${u.part && u.part.n > 1 ? ` [${u.part.i + 1}/${u.part.n}]` : ""}`;
/** A tab's identity across runs and shards: its page, tab id and the tab's label (parts share it). */
export const tabKey = (u: Unit) => JSON.stringify([u.route, u.tab?.id ?? null, u.tab?.label ?? null]);
/** A unit's own identity: its tab and which part. */
export const unitKey = (u: Unit) => JSON.stringify([u.route, u.tab?.id ?? null, u.tab?.label ?? null, u.part && u.part.n > 1 ? `${u.part.i}/${u.part.n}` : null]);

export type DriveConfig = {
  base: string;
  /** How long any one wait may take (a view to settle, a page to open, a click to land) before it counts as hung: an error, said. Never a pace a slow machine has to keep. */
  settleMs: number;
  /** The day the server pins (APP_TODAY): the browser's clock reads it too. */
  today?: string;
  /** The lock screen was passed already (render-audit-real.ts): each page starts unlocked. */
  unlock: boolean;
  drillsPerView: number;
  drawersPerView: number;
};

/** What a page draws now: every figure's data attributes and text, and money drawn outside any figure. Runs in the browser. */
function collect(scope?: string) {
  const visible = (el: Element) => (el as HTMLElement).checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  // A view that is a dialog (a chart's table) is that dialog alone: the page behind it is a view of its own.
  const root: HTMLElement = (scope ? [...document.querySelectorAll<HTMLElement>(scope)].at(-1) : null) ?? document.body;
  const figures = [...root.querySelectorAll<HTMLElement>("[data-proof-key]")].filter(visible).map((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    c.querySelectorAll("[data-proof-mark]").forEach((m) => m.remove());
    const kind = el.dataset.shownKind ?? "";
    return {
      key: el.dataset.proofKey ?? "",
      shown: el.dataset.shown ?? "",
      shownKind: (kind === "cents" || kind === "ratio" || kind === "text" ? kind : "") as "" | "cents" | "ratio" | "text",
      perMonths: el.dataset.perMonths ? Number(el.dataset.perMonths) : null,
      clearance: el.dataset.clearance ?? "",
      text: (c.textContent ?? "").trim(),
      drawn: el.dataset.drawn,
    };
  });
  // Money or a rate in a text node that no figure holds. Form fields, a chart axis's tick
  // labels (a scale, not data) and text marked data-not-figure with a reason (kit NotFigure:
  // a rule's threshold, an input you typed) aren't figures. Words that open a proof (data-drawn="words") are held in renderAudit.ts.
  const strays = new Set<string>();
  const chart = new Set<string>();
  const re = /\$\s?\d|\d(?:[.,]\d+)*\s?%/;
  const tokenRe = /[+\-−]?\(?\$\s?\d[\d,]*(?:\.\d+)?[kMB]?\)?|[+\-−]?\(?\d[\d,]*(?:\.\d+)?\s?%\)?/g;
  // What-if regions (kit WhatIf): their bare numbers aren't strays, but renderAudit.ts holds them (and the figures inside) to the ledger.
  const regions = [...root.querySelectorAll<HTMLElement>("[data-what-if]")].filter((r) => visible(r) && (scope ? true : !r.closest('[role="dialog"]')));
  const regionTokens = new Map<Element, string[]>(regions.map((r) => [r, []]));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent ?? "";
    if (!re.test(t)) continue;
    const el = n.parentElement;
    // An open proof drawer's numbers are held to its proof's JSON (drawerTokens), not to this view; a chart tooltip is where the mouse last was.
    if (!el || el.closest('.pf-drawer:has([data-proof-clearance]), .recharts-tooltip-wrapper, [data-proof-key], [data-not-figure]:not([data-not-figure=""]), .recharts-cartesian-axis-tick-value, #recharts_measurement_span, input, textarea, select, option, script, style, noscript') || !visible(el)) continue;
    const region = el.closest("[data-what-if]");
    if (region) {
      regionTokens.get(region)?.push(...[...t.matchAll(tokenRe)].map((m) => m[0]));
      continue;
    }
    const where = (el.closest("tr, li, [class*='rounded-lg'], section") ?? el).textContent?.replace(/\s+/g, " ").trim().slice(0, 90) ?? "";
    // In a chart (SVG): a label for a figure the view draws, held to it in renderAudit.ts.
    if (el.closest("svg")) chart.add(t.replace(/\s+/g, " ").trim());
    else strays.add(`${t.replace(/\s+/g, " ").trim().slice(0, 60)}" in "${where}`);
  }
  const whatIf = regions.map((r) => ({
    why: r.dataset.whatIf || "(no reason given)",
    figures: [...r.querySelectorAll<HTMLElement>("[data-proof-key]")].filter(visible).map((f) => ({ key: f.dataset.proofKey ?? "", clearance: f.dataset.clearance ?? "" })),
    tokens: regionTokens.get(r) ?? [],
  }));
  return { figures, strays: [...strays], chart: [...chart], whatIf };
}

/** Money and rates a proof drawer (the dialog the figure opened) draws. Runs in the browser. */
function drawerTokens(): string[] {
  const d = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  if (!d) return [];
  const re = /[+\-−]?\(?\$\s?\d[\d,]*(?:\.\d+)?[kMB]?\)?|[+\-−]?\(?\d[\d,]*(?:\.\d+)?\s?%\)?/g;
  return [...((d as HTMLElement).innerText ?? "").matchAll(re)].map((m) => m[0]);
}

/**
 * What quietProbe keeps in the page, in the browser's own clock (`now`), never the pinned one.
 * `idle`: the latest moment after which the page drew a frame and ran out of work; `ask` looks again.
 */
type Probe = { fetching: number; changed: number; idle: number; now: () => number; ask: () => void; real: boolean };

/**
 * Installed in every document before the app's own scripts: notes the last time anything the
 * audit reads changed (a node added or removed, text, or an attribute a figure, control or
 * loading state carries), how many fetches the page has open, and when the page last ran out of
 * work: asked after a change, it draws a frame (so what waits on layout has run: a chart's
 * ResizeObserver) and then a background task, which Chrome runs only when no other task is
 * queued, so no render, effect or answer was waiting. settle() waits on those signals, never on
 * a quiet gap of so many milliseconds: a main thread blocked on a loaded runner is not out of
 * work, however long it stays blocked.
 *
 * Not requestIdleCallback: Chrome can leave it uncalled for a minute on a page with nothing to
 * draw. And installed before Playwright's clock (context.clock), which swaps the page's timing
 * functions for its own (its requestIdleCallback is a timer of 50 ms or less that fires while the
 * page is still busy): the probe keeps the browser's. `real` says it got them; quietFor refuses
 * to answer without.
 */
export function quietProbe() {
  const w = window as unknown as { __pfAudit?: Probe };
  if (w.__pfAudit) return;
  const native = (f: unknown) => /\[native code\]/.test(Function.prototype.toString.call(f));
  const tasks = (window as unknown as { scheduler: { postTask(f: () => void, o: { priority: "background" }): Promise<void> } }).scheduler;
  const real = native(window.requestAnimationFrame) && native(tasks.postTask) && native(performance.now);
  const frame = window.requestAnimationFrame.bind(window);
  const whenFree = tasks.postTask.bind(tasks);
  const now = performance.now.bind(performance);
  let asking = false;
  const ask = () => {
    if (asking) return;
    asking = true;
    const t = now();
    frame(() =>
      void whenFree(() => {
        asking = false;
        s.idle = t;
      }, { priority: "background" }),
    );
  };
  const s: Probe = { fetching: 0, changed: now(), idle: -1, now, ask, real };
  w.__pfAudit = s;
  // An answer still being read (its headers are in, its body isn't) is as open as its fetch.
  for (const read of ["json", "text", "arrayBuffer", "blob"] as const) {
    const was = Response.prototype[read] as (this: Response) => Promise<unknown>;
    (Response.prototype as unknown as Record<string, unknown>)[read] = function (this: Response) {
      s.fetching++;
      return was.call(this).finally(() => {
        s.fetching--;
        s.changed = now();
      });
    };
  }
  const f = window.fetch;
  window.fetch = function (this: unknown, ...a: Parameters<typeof fetch>) {
    s.fetching++;
    s.changed = now();
    return f.apply(this, a).finally(() => {
      s.fetching--;
      s.changed = now();
    });
  } as typeof fetch;
  new MutationObserver(() => {
    s.changed = now();
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-clearance", "data-shown", "data-proof-key", "data-skeleton", "data-tab-id", "aria-checked", "aria-selected", "aria-expanded", "hidden", "role", "open", "value", "disabled"],
  });
}

/**
 * True once React has hydrated what the audit reads, no fetch is open, no figure or list is
 * still loading, and the page has run out of work since the last change. Runs in the browser.
 *
 * Hydrated first: a client page's server HTML can be its tab strip and pickers with no
 * skeleton yet (its loading state is set on the client), so before its script runs it is
 * as quiet as a page with nothing to show. React DOM marks each element it has hydrated with
 * a __reactFiber$ key; an element without one is still the server's HTML, or inside a
 * Suspense boundary that hasn't hydrated.
 *
 * And drawn at all: the app's frame sends an empty page until its script has run (AppShell,
 * `locked === null`), with nothing on it to find unhydrated. Every page the app draws has its
 * #main, so a document without one isn't ready, however quiet it is.
 */
export function quietFor() {
  const s = (window as unknown as { __pfAudit?: Probe }).__pfAudit;
  if (s && !s.real) throw new Error("The idle probe was installed after Playwright's clock: its signals are the clock's, not the browser's.");
  if (!s || s.fetching > 0 || !document.getElementById("main")) return false;
  const hydrated = (el: Element) => Object.keys(el).some((k) => k.startsWith("__reactFiber$"));
  if (![...document.querySelectorAll('#main, [role="tablist"], [data-audit-view]')].every(hydrated)) return false;
  if (document.querySelector('[data-clearance="verifying"], [data-skeleton]')) return false;
  if (s.idle > s.changed) return true;
  s.ask();
  return false;
}

/** When the page last changed anything the audit reads (quietProbe), in the page's clock. Runs in the browser. */
function changedAt(): number {
  return (window as unknown as { __pfAudit?: Probe }).__pfAudit?.changed ?? 0;
}

/** Counts this moment as a change, so the page is quiet only once it has run out of work again. Returns it. Runs in the browser. */
function touch(): number {
  const s = (window as unknown as { __pfAudit?: Probe }).__pfAudit;
  return s ? (s.changed = s.now()) : 0;
}

/** True once the page has changed since `t` (a click took effect). Runs in the browser. */
function changedSince(t: number): boolean {
  return ((window as unknown as { __pfAudit?: Probe }).__pfAudit?.changed ?? 0) > t;
}

/** The headers a server's answer can turn on (Next's router headers, content negotiation); never a secret, which a replay adds from its own environment. */
const KEPT_HEADERS = new Set(["accept", "content-type", "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "next-url", "next-hmr-refresh", "range"]);

/** One browser context and page a worker audits unit after unit in (the page's code and the sweep stay in its cache), and what the current unit has seen. */
export type Worker = {
  context: BrowserContext;
  page: Page;
  errors: string[];
  /** The page's open requests, and who waits for the next one to end. */
  net: { open: Set<Request>; ended: (() => void)[] };
  asked: Map<string, Asked> | null;
  /** Every path the unit's page was on (loaded, redirected or routed to in place). */
  visited: Set<string>;
  /** Writes the audit refused this unit (a saved input): the page may say it couldn't save, which is the audit's doing. */
  refused: { n: number };
  /** The unit's reads as they answered (or failed), and when: kept for the diagnostic of a view that draws nothing cleared. */
  reads: string[];
  started: number;
};

/** A worker's context: the demo's day, the lock screen passed, every row drawn, writes refused, and the quiet probe. */
export async function openWorker(browser: Browser, cfg: DriveConfig): Promise<Worker> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" });
  // Before the clock below, which swaps the browser's timing functions for its own (quietProbe keeps the real ones).
  await context.addInitScript(quietProbe);
  // The demo's day in the browser too (scripts/demo.ts DEMO_TODAY): the year a page opens on, its default range.
  if (cfg.today) await context.clock.setFixedTime(new Date(`${cfg.today}T12:00:00`));
  // The flag the lock screen sets once its password is accepted (components/shell/LockScreen.tsx).
  if (cfg.unlock) await context.addInitScript(() => sessionStorage.setItem("pf-unlocked", "1"));
  // Long tables draw only the rows in view (components/ui/DataTable.tsx); the audit reads every row a list holds.
  await context.addInitScript(() => sessionStorage.setItem("pf-draw-every-row", "1"));
  // The demo's first-run tour (components/shell/Tour.tsx) opens on a timer, 1.2 s in: a dialog that may land on top of
  // a proof drawer just opened (read instead of it) or be closed by its Escape. Seen already, as ui-checks.ts starts
  // every check but the tour's own; it draws no figure.
  await context.addInitScript(() => localStorage.setItem("pf-tour-done", "1"));
  // The audit only looks: any write (a saved input, a decision) is refused, so the data the sweep cleared is the data drawn.
  const refused = { n: 0 };
  await context.route(/\/api\//, (r) => {
    const q = r.request();
    if (q.method() === "GET" || (q.method() === "POST" && new URL(q.url()).pathname === "/api/proof")) return r.continue();
    refused.n++;
    return r.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(cfg.settleMs);
  const w: Worker = { context, page, errors: [], net: { open: new Set(), ended: [] }, asked: null, visited: new Set(), refused, reads: [], started: Date.now() };
  const origin = new URL(cfg.base).origin;
  page.on("request", (q: Request) => {
    w.net.open.add(q);
    const u = new URL(q.url());
    const allowed = q.method() === "GET" || (q.method() === "POST" && u.pathname === "/api/proof");
    if (!w.asked || u.origin !== origin || !allowed) return;
    const headers = Object.fromEntries(Object.entries(q.headers()).filter(([k]) => KEPT_HEADERS.has(k.toLowerCase())));
    const a: Asked = { method: q.method(), url: u.pathname + u.search, headers, ...(q.method() === "POST" ? { body: q.postData() ?? "" } : {}) };
    w.asked.set(JSON.stringify(a), a);
  });
  const done = (q: Request) => {
    w.net.open.delete(q);
    for (const wake of w.net.ended.splice(0)) wake();
  };
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) w.visited.add(new URL(f.url()).pathname);
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.on("pageerror", (e) => w.errors.push(`The page threw: ${e.message.split("\n")[0]}`));
  // A read the page's data came from that failed leaves the page showing an error note, not its figures: said, not drawn as an empty view.
  const read = (q: { method(): string; url(): string }) => {
    const p = new URL(q.url()).pathname;
    return p.startsWith("/api/") && (q.method() === "GET" || p === "/api/proof") ? `${q.method()} ${p}` : null;
  };
  page.on("response", (r) => {
    const what = read(r.request());
    if (what) w.reads.push(`${what} ${r.status()} @${Date.now() - w.started}ms`);
    if (what && r.status() >= 400) w.errors.push(`${what} answered ${r.status()}`);
  });
  page.on("requestfailed", (q) => {
    const what = read(q);
    if (what) w.reads.push(`${what} ${q.failure()?.errorText} @${Date.now() - w.started}ms`);
    // Aborted is the browser dropping a read the page no longer needs (it moved on), not a failure.
    if (what && q.failure()?.errorText !== "net::ERR_ABORTED") w.errors.push(`${what} failed: ${q.failure()?.errorText}`);
  });
  return w;
}

/**
 * Leaves the worker's page as a fresh context would start a unit: no page state, nothing in
 * the origin's storage but what the init scripts set, and the pointer off the page (a new
 * document picks up hover from where the last unit clicked, and a hovered title draws its
 * tooltip: components/shell/Tooltips.tsx). Only the browser's HTTP cache carries over (the
 * same bytes the server would send again).
 */
async function reset(w: Worker, cfg: DriveConfig) {
  await w.page.mouse.move(-10, -10);
  await w.page.goto(`${cfg.base}/api/app-password`, { waitUntil: "load" });
  await w.page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  // The last unit's page is gone, and whatever it was still asking for with it.
  w.net.open.clear();
  w.errors.length = 0;
  w.refused.n = 0;
  w.reads = [];
  w.started = Date.now();
}

/**
 * Waits until the view's data has loaded and the page is idle (quietFor), and every request
 * the browser made for it has finished (a body still arriving after its fetch resolved counts
 * as loading). Each wait is on an event, with settleMs as the most a view may take.
 */
async function settle(w: Worker, cfg: DriveConfig): Promise<string | null> {
  const until = Date.now() + cfg.settleMs;
  const never = `never settled in ${cfg.settleMs / 1000}s (figures still verifying, or the page kept changing)`;
  for (;;) {
    const left = until - Date.now();
    if (left <= 0) return never;
    const quiet = await w.page.waitForFunction(quietFor, undefined, { polling: 20, timeout: left }).then(
      () => null,
      (e: Error) => (e.message.includes("idle probe") ? e.message.split("\n")[0]! : never),
    );
    if (quiet) return quiet;
    if (w.net.open.size === 0) return null;
    // The next request to end, finished or failed (a refused write fails), then look again; settleMs is the most it waits.
    await new Promise<void>((wake) => {
      const cap = setTimeout(wake, Math.max(1, until - Date.now()));
      w.net.ended.push(() => {
        clearTimeout(cap);
        wake();
      });
    });
    // What just arrived may not have reached the page yet: quiet only counts from after it.
    await w.page.evaluate(touch).catch(() => {});
  }
}

/**
 * Audits one tab of one page (or one part of it) on a worker. The page's own first tab also
 * lists the others (kit Tabs: data-tab-id) as soon as it has loaded, and hands each to
 * `found`, so a page with many tabs runs on several workers at once.
 *
 * A part i of n draws the page as every part does, then keeps only its share of what it
 * would click through: the slots (the first view's drawers, each drill-down it offers, each
 * option of each control at the top) are dealt round-robin, and a slot's whole subtree goes
 * with it. Together the parts draw at least what one run would.
 */
export async function auditUnit(w: Worker, cfg: DriveConfig, unit: Unit, all: readonly string[], found: (tab: Unit) => void): Promise<UnitRun> {
  const t0 = Date.now();
  const page = w.page;
  const part = unit.part ?? { i: 0, n: 1 };
  let slot = 0;
  const mine = () => slot++ % part.n === part.i;
  await reset(w, cfg);
  w.asked = new Map();
  w.visited = new Set([unit.route]);
  const views: RawView[] = [];
  // A view drawn before (the same figures, the same strays): nothing new to drill into or explore from it.
  const seen = new Set<string>();
  // The proof drawers this unit opened, by family (report › page › figure): one of each is enough to hold the
  // drawer's drawing. Per unit, not per run, so which drawers open never depends on which worker or shard got there first.
  const drawerFamilies = new Set<string>();
  // settleMs/collectMs: where a unit's looks spend their time (waiting for the page, reading it), in RENDER_AUDIT_JSON.
  const stats = { draws: 0, repeats: 0, drawers: 0, settleMs: 0, collectMs: 0, rereads: 0, rereadMs: 0, drillWaits: 0, drillWaitMs: 0 };
  // The unit's first view with no cleared figure: what the page said and what its reads answered, for the line it prints.
  let diag: string | undefined;

  const draw = async (name: string, scope?: string): Promise<RawView & { repeat: boolean }> => {
    const t0 = Date.now();
    let unsettled = await settle(w, cfg);
    const t1 = Date.now();
    // A view that changed while it was read (a list still filling in on a slow machine) is settled and read again, until a reading holds.
    let s: ReturnType<typeof collect>;
    for (;;) {
      const before = await page.evaluate(changedAt);
      s = await page.evaluate(collect, scope);
      if (unsettled || (await page.evaluate(changedAt)) === before) break;
      if (Date.now() - t1 > cfg.settleMs) {
        unsettled = `kept changing while it was read, for ${cfg.settleMs / 1000}s`;
        break;
      }
      const r0 = Date.now();
      unsettled = await settle(w, cfg);
      stats.rereads++;
      stats.rereadMs += Date.now() - r0;
    }
    stats.settleMs += t1 - t0;
    stats.collectMs += Date.now() - t1;
    // A page showing its error note (kit ErrorNote) couldn't load what it draws, whether its read failed outright or was
    // dropped (an abort, which isn't counted above): an error, never a view that simply draws nothing. Unless the audit
    // refused a write this unit: then the note is the page saying it couldn't save (the audit only looks).
    const noted = page.locator('[data-error-note]:not([role="dialog"] *)').first();
    const note = !w.refused.n && (await noted.count())
      ? await noted.innerText({ timeout: 1000 }).then((t) => `The page shows an error: ${t.replace(/\s+/g, " ").trim().slice(0, 160)}`, () => "The page shows an error.")
      : null;
    const v: RawView = { view: name, figures: s.figures, strays: s.strays, chart: s.chart, ...(s.whatIf.length ? { whatIf: s.whatIf } : {}), errors: [...w.errors.splice(0), ...(unsettled ? [unsettled] : []), ...(note ? [note] : [])] };
    const sig = JSON.stringify([s.figures.map((f) => [f.key, f.clearance, f.text]), s.strays, s.whatIf]);
    const repeat = seen.has(sig) && !v.errors.length;
    seen.add(sig);
    if (!views.length && !diag && !s.figures.some((f) => f.clearance === "cleared")) {
      const text = await page.evaluate(() => (document.querySelector("#main") as HTMLElement | null)?.innerText ?? "").catch(() => "");
      diag = `first view drew no cleared figure (${s.figures.length} figure(s): ${[...new Set(s.figures.map((f) => f.clearance))].join(", ") || "none"}) at ${page.url()}; it said: ${text.replace(/\s+/g, " ").trim().slice(0, 240)}; reads: ${w.reads.join("; ") || "none"}`;
    }
    stats.draws++;
    if (repeat) stats.repeats++;
    if (!repeat) views.push(v);
    // The view itself (drawers() adds to it), marked when it repeats one drawn before.
    return Object.assign(v, { repeat });
  };
  const closeDialog = async () => {
    // Each Escape closes the topmost dialog: wait for it to go before pressing again.
    for (let k = 0, n = await page.locator('[role="dialog"]').count(); k < 4 && n > 0; k++) {
      await page.keyboard.press("Escape");
      await page.waitForFunction((was) => document.querySelectorAll('[role="dialog"]').length < was, n, { polling: 20, timeout: cfg.settleMs });
      n = await page.locator('[role="dialog"]').count();
    }
  };

  /** Opens a few figures' proof drawers (F6e) and records what each draws beside the proof the server answered. */
  const drawers = async (v: RawView) => {
    const picks = v.figures.filter((f) => f.clearance === "cleared" && !drawerFamilies.has(familyOf(f.key)));
    for (const f of picks.slice(0, cfg.drawersPerView)) {
      if (drawerFamilies.has(familyOf(f.key))) continue;
      drawerFamilies.add(familyOf(f.key));
      // On a chart table's view, the table's own figure: the page's copy of it sits behind the dialog.
      const within = (await page.locator("[data-chart-table-view]").count()) ? page.locator("[data-chart-table-view]").last() : page;
      const el = within.locator(`[data-clearance="cleared"][data-proof-key="${f.key.replace(/["\\]/g, "\\$&")}"]`).first();
      if (!(await el.isVisible().catch(() => false))) continue;
      stats.drawers++;
      // Caught as it's made: a click that throws mustn't leave it to reject unheard.
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/proof" && r.request().method() === "POST", { timeout: cfg.settleMs }).catch(() => null);
      await el.click();
      const res = await answer;
      if (!res) {
        v.rawDrawers = [...(v.rawDrawers ?? []), { key: f.key, none: "(the drawer asked for no proof)" }];
        await closeDialog();
        continue;
      }
      // A response whose body is already gone (the page moved on) leaves this drawer unchecked, not the page broken.
      const proof = (await res.json().catch(() => null)) as unknown;
      if (proof == null) {
        await closeDialog();
        continue;
      }
      await settle(w, cfg);
      v.rawDrawers = [...(v.rawDrawers ?? []), { key: f.key, tokens: await page.evaluate(drawerTokens), proof, perMonths: f.perMonths }];
      await closeDialog();
    }
  };

  /**
   * What each drill-down on the view opens (data-audit-drill: a month, a category, a
   * merchant) as a view of its own. One that opens a drawer is closed again; one that
   * changes the page in place (a year month by month) is stepped through with its
   * data-audit-step buttons, each step drawn, and left with its data-audit-back button.
   * `dealt`: each drill is a slot of its own (the first view's drills, split between parts).
   */
  const drills = async (name: string, dealt = false) => {
    const openers = page.locator('[data-audit-drill]:not([role="dialog"] *)');
    const n = Math.min(await openers.count(), cfg.drillsPerView);
    for (let i = 0; i < n; i++) {
      if (dealt && !mine()) continue;
      const o = openers.nth(i);
      if (!(await o.isVisible().catch(() => false))) continue;
      const label = ((await o.getAttribute("data-audit-drill")) || (await o.innerText()).slice(0, 30)).replace(/\s+/g, " ").trim();
      // The drill must take effect before the view is read: a slow page can look quiet before it reacts.
      const t = await page.evaluate(touch);
      await o.click();
      const w0 = Date.now();
      await page.waitForFunction(changedSince, t, { polling: 20, timeout: cfg.settleMs }).catch(() => {
        stats.drillWaits++;
        w.errors.push(`"${label}" was clicked and nothing on the page changed in ${cfg.settleMs / 1000}s`);
      });
      stats.drillWaitMs += Date.now() - w0;
      const back = page.locator("[data-audit-back]").first();
      // A drawer, a view in place with a way back, or a row that opens where it is: whichever came, once it settles.
      await draw(`${name} ▸ ${label}`);
      if (await back.isVisible().catch(() => false)) {
        const steps = page.locator("[data-audit-step]");
        for (let j = 0; j < (await steps.count()); j++)
          for (let k = 1; k <= 60 && (await steps.nth(j).isEnabled().catch(() => false)); k++) {
            await steps.nth(j).click();
            await draw(`${name} ▸ ${label} ▸ ${(await steps.nth(j).getAttribute("aria-label")) ?? "step"} ${k}`);
          }
        await back.click();
        await settle(w, cfg);
      } else if (await page.locator('[role="dialog"]').count()) await closeDialog();
    }
  };

  /**
   * Each chart's table (RechartsResponsive: data-chart-table), opened as a view of its own:
   * every value in it is a figure that opens its proof, or n.a. when its chart names none
   * (owner's rule, 2026-11-26), and a what-if chart's table is marked as that what-if.
   * `dealt`: each table is a slot of its own (the first view's tables, split between parts).
   */
  const tables = async (name: string, dealt = false) => {
    const openers = page.locator('[data-chart-table]:not([role="dialog"] *)');
    const n = await openers.count();
    for (let i = 0; i < n; i++) {
      if (dealt && !mine()) continue;
      const o = openers.nth(i);
      if (!(await o.count())) continue;
      const label = ((await o.getAttribute("data-chart-table")) || `chart ${i + 1}`).replace(/\s+/g, " ").trim();
      if (!(await o.isVisible().catch(() => false))) continue;
      // The button sits over the chart and shows on hover or focus: a pointer click can land on the chart's own layer, so click it as a keyboard user would.
      await o.evaluate((el) => (el as HTMLElement).click());
      // The table opens in a drawer: read it once it's there.
      await page.locator("[data-chart-table-view]").last().waitFor({ state: "visible" });
      const v = await draw(`${name} ▤ ${label}`, "[data-chart-table-view]");
      if (!v.repeat) await drawers(v);
      await closeDialog();
    }
  };

  /**
   * Clicks an option and waits for the control to show it picked. The control and the view
   * are drawn from the same state, so once it does, the new option's render has landed.
   * Without this, a slow runner can settle on the previous option's view, which then reads
   * as a repeat and the option is never audited.
   */
  const pick = async (radio: Locator) => {
    await radio.click();
    await radio
      .and(page.locator('[aria-checked="true"]'))
      .waitFor({ timeout: cfg.settleMs })
      .catch(() => {});
  };

  /**
   * Every option of each control the page marks as a view (data-audit-view), and with each
   * one, every option of the controls after it (a year, then its basis): every pair, so a
   * column only a year and a basis together show is drawn too. Drill-downs open on each
   * single change, not on every pair. A control marked data-audit-nest (kit Segmented view
   * nested) is clicked under every pair too: what it shows hangs on both pickers before it.
   * Options the control names in data-audit-view are left alone (it says why in
   * data-audit-skip-why). At the top (depth 0) each option is a slot, dealt between parts.
   */
  /** "Show more" (data-audit-more) until there is no more: every row the view can list is drawn (each page by part 0; every part clicks through to the whole list). */
  const showMore = async (name: string) => {
    const more = page.locator('[data-audit-more]:not([role="dialog"] *)').first();
    // Settled first: right after a picker changes, the list (and its button) is still being redrawn.
    await settle(w, cfg);
    for (let k = 1; k <= 100 && (await more.isVisible().catch(() => false)); k++) {
      if (part.i === 0) await draw(`${name} (page ${k})`);
      // A button the page swapped out mid-click is the end of what it can list, not a page the audit can't finish.
      if (!(await more.click().then(() => true, () => false))) break;
      await settle(w, cfg);
    }
  };

  const explore = async (name: string, from = 0, depth = 0) => {
    const controls = page.locator('[data-audit-view]:not([role="dialog"] *)');
    const count = await controls.count();
    for (let i = from; i < count; i++) {
      const c = controls.nth(i);
      if (!(await c.isVisible().catch(() => false))) continue;
      if (depth === 2 && (await c.getAttribute("data-audit-nest")) == null) continue;
      const label = (await c.getAttribute("aria-label")) || `view ${i + 1}`;
      const skip = new Set(((await c.getAttribute("data-audit-view")) ?? "").split(",").filter(Boolean));
      const show = async (opt: string) => {
        const at = `${name} · ${label}=${opt}`;
        // A picker can shorten the list again (a window, a category): every row of each view is drawn.
        await showMore(at);
        const v = await draw(at);
        if (v.repeat) return;
        await drawers(v);
        if (depth === 0) {
          await tables(at);
          await drills(at);
          await explore(at, i + 1, 1);
        } else if (depth === 1 && (await page.locator("[data-audit-nest]").count())) {
          // A page whose views pair up (a coverage, then each year of it) draws each pair's own charts: their tables too.
          await tables(at);
          await explore(at, i + 1, 2);
        }
      };
      if ((await c.evaluate((e) => e.tagName)) === "SELECT") {
        const was = await c.inputValue();
        for (const value of await c.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))) {
          if (value === was || skip.has(value)) continue;
          if (depth === 0 && !mine()) continue;
          await c.selectOption(value);
          await show(value);
        }
        await c.selectOption(was);
      } else {
        const radios = c.locator('[role="radio"]');
        const n = await radios.count();
        let on = -1;
        for (let j = 0; j < n; j++) if ((await radios.nth(j).getAttribute("aria-checked")) === "true") on = j;
        for (let j = 0; j < n; j++) {
          if (j === on || skip.has((await radios.nth(j).getAttribute("data-value")) ?? "")) continue;
          if (depth === 0 && !mine()) continue;
          await pick(radios.nth(j));
          await show((await radios.nth(j).innerText()).trim());
        }
        if (on >= 0) await pick(radios.nth(on));
      }
      await settle(w, cfg);
    }
  };

  const visit = async (name: string) => {
    await showMore(name);
    // Every part draws the first view (so a later view repeating it is known); its drawers are one slot.
    const v = await draw(name);
    if (mine()) await drawers(v);
    await tables(name, true);
    await drills(name, true);
    await explore(name);
  };

  const name = unitName(unit);
  const tabs: Unit[] = [];
  try {
    const r = await page.goto(`${cfg.base}${unit.route}${unit.tab ? `?tab=${encodeURIComponent(unit.tab.id)}` : ""}`, { waitUntil: "load" }).catch((e: Error) => (w.errors.push(`Couldn't open: ${e.message.split("\n")[0]}`), null));
    if (r && !r.ok()) w.errors.push(`Answered ${r.status()}`);
    // Settled first: a server redirect() lands in the browser after "load".
    await settle(w, cfg);
    // An old address that redirects to a page audited in its own right is that page.
    const landed = new URL(page.url()).pathname;
    if (!unit.tab && landed !== unit.route && all.includes(landed)) return { ...unit, views: [], ms: Date.now() - t0, skipped: `redirects to ${landed}`, ...stats, asked: inputs(w) };
    if (!unit.tab && part.i === 0) {
      // The page's other tabs, listed as soon as the page has drawn its tab strip (not after this tab's own
      // views and drills), each a unit of its own for the next free worker.
      const strip = page.locator('[role="tablist"] [role="tab"][data-tab-id]');
      for (let i = 0; i < (await strip.count()); i++) {
        if ((await strip.nth(i).getAttribute("aria-selected")) === "true") continue;
        const id = (await strip.nth(i).getAttribute("data-tab-id"))!;
        const tab = { route: unit.route, tab: { id, label: (await strip.nth(i).innerText()).replace(/\d+$/, "").trim() } };
        tabs.push(tab);
        found(tab);
      }
    }
    await visit(name);
    // Tabs of the page's own (one per car, one per policy): each drawn as a view of this unit.
    const own = page.locator('[role="tablist"] [role="tab"]:not([data-tab-id])');
    for (let i = 0; i < (await own.count()); i++) {
      if ((await own.nth(i).getAttribute("aria-selected")) === "true") continue;
      const label = (await own.nth(i).innerText()).trim();
      await own.nth(i).click();
      await visit(`${name} ▸ ${label}`);
    }
  } catch (e) {
    views.push({ view: name, figures: [], strays: [], errors: [`The audit couldn't finish the page: ${(e as Error).message.split("\n")[0]}`] });
  }
  const asked = inputs(w);
  w.asked = null;
  return { ...unit, views, ms: Date.now() - t0, ...(!unit.tab && part.i === 0 ? { tabs } : {}), ...stats, asked, ...(diag ? { diag } : {}) };
}

/** What the unit's drawing came from: every request but a link's prefetch of a page it never went to (the router reads a prefetched page only on arriving there). */
function inputs(w: Worker): Asked[] {
  const prefetch = (a: Asked) => "next-router-prefetch" in a.headers || "next-router-segment-prefetch" in a.headers;
  return [...(w.asked?.values() ?? [])].filter((a) => !prefetch(a) || w.visited.has(a.url.split("?")[0]!));
}

function familyOf(key: string) {
  try {
    const d = JSON.parse(key) as Record<string, unknown>;
    return [d.report, d.page, d.figure ?? d.metric ?? d.line ?? d.measure ?? d.op].filter((x) => typeof x === "string").join(" › ");
  } catch {
    return key;
  }
}
