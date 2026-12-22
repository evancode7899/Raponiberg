import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { routes } from "./app-routes.ts";

/**
 * Every page and every tab, read by axe-core for accessibility faults a rule can prove
 * (WCAG 2 A and AA: names on controls, table headers, contrast, roles). Part of the UI
 * checks (scripts/ui-checks.ts): any fault fails the run, named with where it is. It can't
 * judge what needs a person (reading order, whether a label says the right thing).
 */
const WORKERS = 4;
const WINDOW = { width: 1440, height: 900 };
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** An old address that only sends you to another page: that page is read under its own. */
const onlyRedirects = (root: string, route: string) => /import \{ redirect \} from "next\/navigation"/.test(readFileSync(path.join(root, "src", "app", route, "page.tsx"), "utf8"));

type Fault = { id: string; help: string; nodes: number; first: string };

export async function axeFaults(root: string, newContext: () => Promise<BrowserContext>, idle: (page: Page) => Promise<unknown>): Promise<{ views: number; faults: string[] }> {
  const source = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const queue: { route: string; tab: string | null }[] = routes(root)
    .filter((route) => !onlyRedirects(root, route))
    .map((route) => ({ route, tab: null }));
  const faults: string[] = [];
  let views = 0;
  let busy = 0;

  const read = async (page: Page, { route, tab }: { route: string; tab: string | null }) => {
    await page.setViewportSize(WINDOW);
    await page.goto(tab ? `${route}?tab=${encodeURIComponent(tab)}` : route);
    await idle(page);
    if (!tab) {
      const tabs = await page.evaluate(() => {
        const list = document.querySelector("#main [role=tablist]");
        return list ? [...list.querySelectorAll<HTMLElement>("[role=tab][data-tab-id]")].filter((t) => t.getAttribute("aria-selected") !== "true").map((t) => t.dataset.tabId!) : [];
      });
      queue.push(...tabs.map((id) => ({ route, tab: id })));
    }
    // The whole page on screen at once: axe can't judge the contrast of text scrolled out of sight.
    const height = await page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll("main")].map((e) => e.scrollHeight)));
    await page.setViewportSize({ ...WINDOW, height: Math.min(Math.max(WINDOW.height, height + 200), 16_000) });
    await idle(page);
    await page.evaluate(source);
    const found = await page.evaluate(async (tags): Promise<Fault[]> => {
      const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; help: string; nodes: { html: string }[] }[] }> } }).axe;
      const r = await axe.run(document, { resultTypes: ["violations"], runOnly: { type: "tag", values: tags } });
      return r.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.length, first: v.nodes[0]!.html.replace(/\s+/g, " ").slice(0, 160) }));
    }, TAGS);
    views++;
    for (const f of found) faults.push(`${route}${tab ? ` › ${tab}` : ""}: ${f.help} (${f.id}, ${f.nodes}): ${f.first}`);
  };

  const worker = async () => {
    const ctx = await newContext();
    const page = await ctx.newPage();
    // A page being read may still add its tabs to the queue.
    while (queue.length || busy) {
      const next = queue.shift();
      if (!next) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      busy++;
      try {
        await read(page, next);
      } catch (e) {
        faults.push(`${next.route}${next.tab ? ` › ${next.tab}` : ""}: couldn't be read: ${(e as Error).message.split("\n")[0]}`);
      } finally {
        busy--;
      }
    }
    await ctx.close();
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  return { views, faults: faults.sort() };
}
