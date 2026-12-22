import { PrismaClient } from "@prisma/client";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commitDocument } from "./commitDocument";
import { importStatementFiles, outdatedReading, scanStatementsFolder, type ImportProgress } from "./importFiles";
import { fileHashes, forgetHashes } from "../statements/fileHashes";
import { hashFile } from "../statements/hashFile";
import type { ParsedDocument } from "./types";

// Made-up documents: a "PDF" whose text is its own bytes, read as a supporting document.
const docOf = (title: string): ParsedDocument =>
  ({ institution: "Example Bank", kind: "SUPPORTING", title, parserId: "supporting-document", parserVersion: 1, periodStart: null, periodEnd: null, sections: [], warnings: [] }) as unknown as ParsedDocument;

vi.mock("../statements/extractPdfText.ts", () => ({ extractPdfText: async (b: Buffer) => b.toString("latin1") }));
vi.mock("./parsers/index.ts", () => ({
  PARSER_VERSIONS: {},
  parseStatementText: (text: string) => ({ ok: true, parserId: "supporting-document", doc: docOf(text) }),
}));
const refresh = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../ledger/maintenance.ts", () => ({ refreshDerived: refresh }));

const dir = mkdtempSync(path.join(os.tmpdir(), "import-files-"));
const folder = path.join(dir, "inbox");
let db: PrismaClient;

beforeAll(async () => {
  process.env.DATA_DIR = path.join(dir, "data");
  vi.stubEnv("NEXT_BUILD_DIR", path.join(dir, "build"));
  db = new PrismaClient({ log: [], datasources: { db: { url: `file:${path.join(dir, "test.db").replace(/\\/g, "/")}?connection_limit=1` } } });
  const migrations = path.resolve("prisma/migrations");
  for (const m of readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const sql = readFileSync(path.join(migrations, m, "migration.sql"), "utf8").replace(/^--.*$/gm, "");
    for (const statement of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
  }
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  delete process.env.DATA_DIR;
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  refresh.mockClear();
  await db.sourceDocument.deleteMany();
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const n of ["a", "b", "c"]) writeFileSync(path.join(folder, `${n}.pdf`), `%PDF-1 ${n}`);
});

const reasons = (r: Awaited<ReturnType<typeof importStatementFiles>>) => r.outcomes.map((o) => (o.ok ? "OK" : o.reason));

describe("importing statements", () => {
  it("runs one folder scan at a time: a second waits, then reads nothing the first imported", async () => {
    const steps: ImportProgress["step"][] = [];
    const [first, second] = await Promise.all([scanStatementsFolder(db, { folder }), scanStatementsFolder(db, { folder, onProgress: (p) => steps.push(p.step) })]);
    expect(reasons(first)).toEqual(["OK", "OK", "OK"]);
    expect(second).toMatchObject({ scanned: 3, outcomes: [], maintenance: null });
    expect(steps).toEqual(["waiting"]);
    expect(await db.sourceDocument.count()).toBe(3);
  });

  it("still runs after a scan that failed", async () => {
    const missing = scanStatementsFolder(db, { folder: path.join(dir, "nowhere") });
    const next = scanStatementsFolder(db, { folder });
    await expect(missing).rejects.toMatchObject({ code: "ENOENT" });
    expect(reasons(await next)).toEqual(["OK", "OK", "OK"]);
  });

  it("calls a document another process committed first a duplicate, not a crash", async () => {
    const input = { doc: docOf("same"), fileBytes: Buffer.from("%PDF-1 same"), fileExtension: "pdf" as const, sourceText: "same", skipRefresh: true };
    const results = await Promise.all([commitDocument(db, input), commitDocument(db, input)]);
    expect(results.map((r) => (r.ok ? "OK" : r.reason)).sort()).toEqual(["DUPLICATE_FILE", "OK"]);
  });

  it("reports a file that can't be saved, imports the rest and refreshes the ledger", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = db.$transaction.bind(db) as (...a: unknown[]) => Promise<unknown>;
    let n = 0;
    const flaky = new Proxy(db, { get: (t, k) => (k === "$transaction" ? (...a: unknown[]) => (++n === 2 ? Promise.reject(new Error("disk full")) : real(...a)) : Reflect.get(t, k)) });
    const r = await scanStatementsFolder(flaky, { folder });
    logged.mockRestore();
    expect(reasons(r)).toEqual(["OK", "COMMIT_ERROR", "OK"]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  describe("reading a statement again with an updated parser", () => {
    /** A made-up checking statement that ties out unless its closing balance is changed. */
    const statement = (version: number, start: string, end: string, closing = 15_000): ParsedDocument =>
      ({
        institution: "Example Bank", kind: "STATEMENT", title: `Statement ${end}`, parserId: "example-bank", parserVersion: version, periodStart: start, periodEnd: end, warnings: [], payStubs: [],
        sections: [
          {
            institution: "Example Bank", accountNumber: "1234", accountName: "Everyday ••1234", kind: "CHECKING", subtype: "CHECKING", periodStart: start, periodEnd: end,
            openingBalanceCents: 10_000, closingBalanceCents: closing, growthCents: 0, feesCents: 0, checks: [],
            transactions: [{ date: end, description: "MADE UP DEPOSIT", amountCents: 5_000, datePrecision: "EXACT" }],
          },
        ],
      }) as unknown as ParsedDocument;
    const bytes = (n: string) => Buffer.from(`%PDF-1 ${n}`);
    const commit = async (n: string, doc: ParsedDocument) =>
      commitDocument(db, { doc, replaces: await outdatedReading(db, bytes(n), doc), fileBytes: bytes(n), fileExtension: "pdf", sourceText: n, skipRefresh: true });
    const onFile = async () =>
      (await db.statementImport.findMany({ include: { document: true, transactions: true }, orderBy: { periodEnd: "asc" } })).map((s) => [s.document.parserVersion, s.periodStart.toISOString().slice(0, 10), s.status, s.transactions.length]);

    it("swaps the old reading for the new one", async () => {
      expect((await commit("jan", statement(1, "2026-01-01", "2026-01-31"))).ok).toBe(true);
      expect(await commit("jan", statement(1, "2026-01-01", "2026-01-31"))).toMatchObject({ ok: false, reason: "DUPLICATE_FILE" });
      expect((await commit("jan", statement(2, "2026-01-02", "2026-01-31"))).ok).toBe(true);
      expect(await onFile()).toEqual([[2, "2026-01-02", "COMMITTED", 1]]);
    });

    it("keeps the old reading when the new one is refused", async () => {
      await commit("jan", statement(1, "2026-01-01", "2026-01-31"));
      await commit("feb", statement(1, "2026-02-01", "2026-02-28"));
      const before = await onFile();
      // Read again as starting inside January.
      expect(await commit("feb", statement(2, "2026-01-30", "2026-02-28"))).toMatchObject({ ok: false, reason: "OVERLAP", message: expect.stringMatching(/earlier reading was kept/) });
      expect(await onFile()).toEqual(before);
    });

    it("keeps a reading that ties out over a new one that doesn't", async () => {
      await commit("jan", statement(1, "2026-01-01", "2026-01-31"));
      const before = await onFile();
      expect(await commit("jan", statement(2, "2026-01-01", "2026-01-31", 99_999))).toMatchObject({ ok: false, reason: "REREAD_WORSE" });
      expect(await onFile()).toEqual(before);
    });

    it("keeps the old reading when the save itself fails", async () => {
      await commit("jan", statement(1, "2026-01-01", "2026-01-31"));
      const before = await onFile();
      const bad = statement(2, "2026-01-01", "2026-01-31");
      (bad.sections[0]!.transactions[0] as { description: unknown }).description = { not: "text" };
      await expect(commit("jan", bad)).rejects.toThrow();
      expect(await onFile()).toEqual(before);
    });
  });

  describe("looking for new files", () => {
    const paths = () => ["a", "b", "c"].map((n) => path.join(folder, `${n}.pdf`));
    const cache = path.join(dir, "hashes.json");
    beforeEach(() => {
      rmSync(cache, { force: true });
      forgetHashes();
    });

    it("opens each file once, across launches, and again only when it changes", async () => {
      expect((await fileHashes(paths(), cache)).read).toBe(3);
      expect((await fileHashes(paths(), cache)).read).toBe(0);
      forgetHashes();
      expect((await fileHashes(paths(), cache)).read).toBe(0);
      writeFileSync(paths()[1]!, "%PDF-1 a longer b");
      const after = await fileHashes(paths(), cache);
      expect(after.read).toBe(1);
      expect(after.files.map((f) => f.hash)).toEqual(paths().map((p) => hashFile(readFileSync(p))));
    });

    it("notices a file swapped for one of the same size and date", async () => {
      await fileHashes(paths(), cache);
      const p = paths()[0]!;
      const { atime, mtime } = statSync(p);
      await new Promise((r) => setTimeout(r, 20));
      writeFileSync(p, "%PDF-1 z");
      utimesSync(p, atime, mtime);
      expect((await fileHashes([p], cache)).files[0]!.hash).toBe(hashFile(readFileSync(p)));
    });

    it("starts over from a damaged cache, and leaves out a file that's gone", async () => {
      writeFileSync(cache, "{ half a file");
      const r = await fileHashes([...paths(), path.join(folder, "gone.pdf")], cache);
      expect([r.read, r.files.length]).toEqual([3, 3]);
    });
  });

  it("lets other work run between files", async () => {
    let ran = false;
    setImmediate(() => (ran = true));
    let ranBeforeCommits = false;
    await scanStatementsFolder(db, { folder, onProgress: (p) => p.step === "reading" && p.index === 2 && (ranBeforeCommits = ran) });
    expect(ranBeforeCommits).toBe(true);
  });
});
