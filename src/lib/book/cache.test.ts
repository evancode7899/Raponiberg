import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The loader is stubbed: these tests are about when the Book is (re)built, not what's in it.
const loadBook = vi.fn();
vi.mock("./load.ts", () => ({ loadBook: (...a: unknown[]) => loadBook(...a) }));
const { cachedBuilt, cachedReport, dataStamp, deepFreeze, ENV_FILES, getBook, keepBookWarm, stampTag, UNSTAMPED_ENV_FILES, jsonBody } = await import("./cache.ts");

const db = {} as Parameters<typeof getBook>[0];
let dir: string;
let n = 0;

beforeEach(() => {
  // A fresh cache per test (it lives on globalThis so route bundles share it).
  delete (globalThis as { __pfBookCache?: unknown }).__pfBookCache;
  dir = mkdtempSync(path.join(tmpdir(), "pf-cache-"));
  writeFileSync(path.join(dir, "finance.db"), "db");
  writeFileSync(path.join(dir, "exceptions.json"), "{}");
  vi.stubEnv("DATABASE_URL", `file:${path.join(dir, "finance.db")}`);
  vi.stubEnv("INTEGRITY_EXCEPTIONS_FILE", path.join(dir, "exceptions.json"));
  loadBook.mockReset();
  loadBook.mockImplementation(async () => ({ id: ++n, rows: [{ amountCents: 1 }] }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// mtime resolution can be coarse; writing different content also changes the size.
const touch = (file: string, text: string) => writeFileSync(path.join(dir, file), text);

describe("Book cache", () => {
  it("builds once while nothing changes, and concurrent callers share the build", async () => {
    const [a, b] = await Promise.all([getBook(db), getBook(db)]);
    const c = await getBook(db);
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(loadBook).toHaveBeenCalledTimes(1);
  });

  it("rebuilds after the database or a watched JSON file changes", async () => {
    const first = await getBook(db);
    touch("finance.db", "db plus a write");
    const second = await getBook(db);
    expect(second).not.toBe(first);
    touch("exceptions.json", '{"exceptions":[]}');
    const third = await getBook(db);
    expect(third).not.toBe(second);
    touch("finance.db-wal", "wal");
    expect(await getBook(db)).not.toBe(third);
    expect(loadBook).toHaveBeenCalledTimes(4);
  });

  it("doesn't keep a failed build", async () => {
    loadBook.mockRejectedValueOnce(new Error("locked"));
    await expect(getBook(db)).rejects.toThrow("locked");
    await expect(getBook(db)).resolves.toBeTruthy();
    expect(loadBook).toHaveBeenCalledTimes(2);
  });

  it("hands out a frozen Book", async () => {
    const book = (await getBook(db)) as unknown as { rows: { amountCents: number }[] };
    expect(() => book.rows.push({ amountCents: 2 })).toThrow();
    expect(() => {
      book.rows[0]!.amountCents = 5;
    }).toThrow();
  });

  it("keeps reports until the data changes", async () => {
    const build = vi.fn((b: unknown) => ({ id: (b as { id: number }).id }));
    const one = await cachedReport(db, "r", build);
    expect(await cachedReport(db, "r", build)).toBe(one);
    expect(build).toHaveBeenCalledTimes(1);
    await cachedReport(db, "other", build);
    expect(build).toHaveBeenCalledTimes(2);
    touch("finance.db", "changed");
    expect(await cachedReport(db, "r", build)).not.toBe(one);
    expect(build).toHaveBeenCalledTimes(3);
  });

  it("rebuilds in the background once the data holds still, including after it changes back", async () => {
    // Driven by a clock the test turns by hand: how many looks at the data pass never depends on the machine.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const looks = async (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(20);
        // The build a look may have started (a stub, so a few turns of the event loop) ends before the next.
        for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
      }
    };
    const stop = keepBookWarm(db, { everyMs: 20 });
    await looks(3);
    expect(loadBook).toHaveBeenCalledTimes(1);
    touch("exceptions.json", '{"changed":true}');
    await looks(5);
    expect(loadBook).toHaveBeenCalledTimes(2);
    // A request builds for a passing state; the data then returns to the warmed one.
    touch("exceptions.json", '{"briefly":1}');
    await getBook(db);
    touch("exceptions.json", '{"changed":true}');
    await looks(5);
    expect(loadBook).toHaveBeenCalledTimes(4);
    expect(await getBook(db)).toBeTruthy();
    expect(loadBook).toHaveBeenCalledTimes(4);
    stop();
  });

  it("stamps the date, so a new day builds a new Book", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-04T12:00:00") });
    expect(dataStamp().startsWith("2026-03-04")).toBe(true);
    vi.setSystemTime(new Date("2026-03-05T12:00:00"));
    expect(dataStamp().startsWith("2026-03-05")).toBe(true);
  });

  it("deepFreeze reaches into Maps", () => {
    const m = deepFreeze(new Map([["a", { x: 1 }]]));
    expect(Object.isFrozen(m.get("a"))).toBe(true);
  });
});

describe("Book cache, hardened (SSOT F)", () => {
  it("refuses writes to a frozen Book's Maps and Sets", () => {
    const b = deepFreeze({ byId: new Map([["a", 1]]), ids: new Set(["a"]) });
    expect(() => b.byId.set("b", 2)).toThrow(/frozen Map/);
    expect(() => b.byId.delete("a")).toThrow();
    expect(() => b.ids.add("b")).toThrow(/frozen Set/);
    expect(b.byId.get("a")).toBe(1);
  });

  it("tags a report with the stamp of the data it was built from, not the stamp when it's sent", async () => {
    const before = dataStamp();
    const built = await cachedBuilt(db, "r", () => ({ ok: true }));
    expect(built.stamp).toBe(before);
    touch("finance.db", "changed meanwhile");
    expect(jsonBody(built).headers.get("x-data-stamp")).toBe(stampTag(before));
  });

  it("reads the database path the way the app does (any case, spaces)", () => {
    vi.stubEnv("DATABASE_URL", `  FILE:${path.join(dir, "finance.db")}  `);
    const a = dataStamp();
    touch("finance.db", "changed again");
    expect(dataStamp()).not.toBe(a);
  });

  it("rebuilds a Book whose data changed while it was read", async () => {
    let calls = 0;
    loadBook.mockImplementation(async () => {
      calls++;
      if (calls === 1) touch("finance.db", "an import landed mid-build");
      return { id: calls, rows: [] };
    });
    const book = (await getBook(db)) as unknown as { id: number };
    expect(book.id).toBe(2);
  });

  it("watches every data file the code reads, or says no figure reads it", () => {
    const root = path.resolve(__dirname, "../..");
    const seen = new Set<string>();
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) for (const m of readFileSync(p, "utf8").matchAll(/process\.env\.([A-Z_]+_FILE)\b/g)) seen.add(m[1]!);
      }
    };
    walk(root);
    const listed = new Set([...ENV_FILES, ...UNSTAMPED_ENV_FILES]);
    expect([...seen].filter((v) => !listed.has(v)).sort()).toEqual([]);
  });
});
