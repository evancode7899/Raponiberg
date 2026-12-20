import { PrismaClient } from "@prisma/client";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commitDocument } from "./commitDocument";
import { importStatementFiles, scanStatementsFolder, type ImportProgress } from "./importFiles";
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
  db = new PrismaClient({ log: [], datasources: { db: { url: `file:${path.join(dir, "test.db").replace(/\\/g, "/")}?connection_limit=1` } } });
  const migrations = path.resolve("prisma/migrations");
  for (const m of readdirSync(migrations, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const sql = readFileSync(path.join(migrations, m, "migration.sql"), "utf8").replace(/^--.*$/gm, "");
    for (const statement of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
  }
}, 60_000);

afterAll(async () => {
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

  it("lets other work run between files", async () => {
    let ran = false;
    setImmediate(() => (ran = true));
    let ranBeforeCommits = false;
    await scanStatementsFolder(db, { folder, onProgress: (p) => p.step === "reading" && p.index === 2 && (ranBeforeCommits = ran) });
    expect(ranBeforeCommits).toBe(true);
  });
});
