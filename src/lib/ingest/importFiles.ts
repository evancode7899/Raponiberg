import type { PrismaClient } from "@prisma/client";
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, isDemo } from "../dataDir.ts";
import { refreshDerived, type MaintenanceReport } from "../ledger/maintenance.ts";
import { extractPdfText } from "../statements/extractPdfText.ts";
import { pdfsUnder } from "../statements/folderWalk.ts";
import { fileHashes } from "../statements/fileHashes.ts";
import { hashFile } from "../statements/hashFile.ts";
import { commitDocument, type CommitResult } from "./commitDocument.ts";
import { householdPatterns } from "../household/householdFile.ts";
import { insuranceKind } from "../insurance/parse.ts";
import { insuranceHashes } from "../insurance/store.ts";
import { eobCoverage, planDocument } from "../medical/parse.ts";
import { medicalHashes } from "../medical/store.ts";
import { PARSER_VERSIONS, parseStatementText } from "./parsers/index.ts";
import type { ParsedDocument } from "./types.ts";

export type FileOutcome =
  | { fileName: string; ok: true; result: Extract<CommitResult, { ok: true }> }
  | { fileName: string; ok: false; reason: string; message: string };

export type ImportFile = { fileName: string; bytes: Buffer };

/** How an import is getting on, file by file: read, then committed in order, then the ledger refreshed once. */
export type ImportProgress =
  /** Another import is running: this one starts when it ends. */
  | { step: "waiting" }
  | { step: "reading"; fileName: string; index: number; of: number }
  | { step: "committing"; fileName: string; index: number; of: number }
  | { step: "done"; fileName: string; ok: boolean; reason?: string }
  | { step: "refreshing" };

/**
 * Commit order: statements before summaries, then by period end (start breaks ties), so a
 * quarter-end statement lands after the monthly statements inside its quarter.
 */
export function commitOrder(a: ParsedDocument, b: ParsedDocument): number {
  const rank = (d: ParsedDocument) => (d.kind === "PERIOD_SUMMARY" ? 1 : 0);
  return (
    rank(a) - rank(b) ||
    (a.periodEnd ?? "").localeCompare(b.periodEnd ?? "") ||
    (a.periodStart ?? "").localeCompare(b.periodStart ?? "")
  );
}

export type ImportOptions = { review?: boolean; onProgress?: (p: ImportProgress) => void };
export type ImportResult = { outcomes: FileOutcome[]; maintenance: MaintenanceReport | null };

// One import at a time per process (kept on globalThis so a dev-server reload shares it).
// Two at once, such as a folder scan started again while the first still runs, would read
// the same PDFs twice and race each other to commit them.
const g = globalThis as unknown as { __statementImport?: { last: Promise<unknown>; pending: number } };

function oneImportAtATime<T>(fn: () => Promise<T>, onProgress?: (p: ImportProgress) => void): Promise<T> {
  const queue = (g.__statementImport ??= { last: Promise.resolve(), pending: 0 });
  if (queue.pending > 0) onProgress?.({ step: "waiting" });
  queue.pending++;
  const next = queue.last.then(fn).finally(() => {
    queue.pending--;
  });
  queue.last = next.catch(() => undefined);
  return next;
}

/** Imports these files once any import already running has finished (see importFiles). */
export function importStatementFiles(db: PrismaClient, files: ImportFile[], opts: ImportOptions = {}): Promise<ImportResult> {
  return oneImportAtATime(() => importFiles(db, files, opts), opts.onProgress);
}

/**
 * Finds the statements folder's new files and imports them. The folder is looked at only once
 * any import already running has finished, so what that one imported isn't read again.
 */
export function scanStatementsFolder(
  db: PrismaClient,
  opts: ImportOptions & { folder?: string } = {},
): Promise<ImportResult & { folder: string; scanned: number }> {
  return oneImportAtATime(async () => {
    const scan = await findNewFolderFiles(db, opts.folder);
    return { folder: scan.folder, scanned: scan.total, ...(await importFiles(db, scan.files, opts)) };
  }, opts.onProgress);
}

/**
 * Parses every file first, then commits statements before summaries, oldest first, so
 * reissued cards chain onto their earlier account no matter what order files arrive in.
 * Runs the ledger-wide refresh once at the end if anything changed. A file that can't be
 * committed is reported like any other outcome: the files after it still import.
 */
async function importFiles(db: PrismaClient, files: ImportFile[], opts: ImportOptions): Promise<ImportResult> {
  const outcomes: FileOutcome[] = [];
  const parsed: { file: ImportFile; text: string; doc: ParsedDocument }[] = [];
  const say = opts.onProgress ?? (() => {});
  // Each outcome is said as it's settled.
  const settle = (o: FileOutcome) => {
    outcomes.push(o);
    say({ step: "done", fileName: o.fileName, ok: o.ok, ...(o.ok ? {} : { reason: o.reason }) });
  };

  for (const [index, file] of files.entries()) {
    say({ step: "reading", fileName: file.fileName, index, of: files.length });
    // pdf.js works through promises alone, which never lets the server's other requests in:
    // without this pause between files, every page hangs until the last PDF is read.
    await new Promise((resolve) => setImmediate(resolve));
    if (file.bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
      settle({ fileName: file.fileName, ok: false, reason: "NOT_PDF", message: "Not a PDF file." });
      continue;
    }
    let text: string;
    try {
      text = await extractPdfText(file.bytes);
    } catch (e) {
      settle({
        fileName: file.fileName,
        ok: false,
        reason: "UNREADABLE",
        message: `Could not read PDF text: ${e instanceof Error ? e.message : "unknown error"}`,
      });
      continue;
    }
    const result = parseStatementText(text, householdPatterns());
    if (!result.ok && result.reason === "UNRECOGNIZED" && insuranceKind(text)) {
      // A policy packet or premium notice: the Insurance page reads it from the folder; it has no place in the ledger.
      settle({ fileName: file.fileName, ok: false, reason: "INSURANCE", message: "A life insurance document: it is read on the Insurance page, not imported as a statement." });
      continue;
    }
    if (!result.ok && result.reason === "UNRECOGNIZED" && (eobCoverage(text) || planDocument(text))) {
      // An insurer's Explanation of Benefits or a plan document: the Medical page reads it from the folder; it moves no money, so it has no place in the ledger.
      const what = eobCoverage(text) ? "A health insurance Explanation of Benefits" : "A health plan document";
      settle({ fileName: file.fileName, ok: false, reason: "MEDICAL", message: `${what}: it is read on the Medical page, not imported as a statement.` });
      continue;
    }
    if (!result.ok) {
      settle({
        fileName: file.fileName,
        ok: false,
        reason: result.reason,
        message:
          result.reason === "UNRECOGNIZED"
            ? "No parser recognizes this document yet. Ask Claude to hand-parse it (scripts/commitParsedStatement.ts), or add a parser for this institution."
            : `Parser ${result.parserId} failed: ${result.error}`,
      });
      continue;
    }
    parsed.push({ file, text, doc: result.doc });
  }

  parsed.sort((a, b) => commitOrder(a.doc, b.doc));

  let changed = false;
  // A new reading refused for overlapping a statement still on its own old reading: tried once more when the rest are in.
  const again: typeof parsed = [];
  for (const [index, { file, text, doc }] of parsed.entries()) await commit(index, file, text, doc, true);
  for (const { file, text, doc } of again) await commit(parsed.length - 1, file, text, doc, false);

  async function commit(index: number, file: ImportFile, text: string, doc: ParsedDocument, first: boolean) {
    say({ step: "committing", fileName: file.fileName, index, of: parsed.length });
    let result: CommitResult;
    try {
      const replaces = await outdatedReading(db, file.bytes, doc);
      result = await commitDocument(db, {
        replaces,
        doc,
        fileBytes: file.bytes,
        fileExtension: "pdf",
        originalFileName: path.basename(file.fileName),
        sourceText: text,
        autoCommit: !opts.review,
        skipRefresh: true,
      });
      if (first && replaces && !result.ok && result.reason === "OVERLAP") {
        again.push({ file, text, doc });
        return;
      }
    } catch (e) {
      console.error("Importing a statement failed:", e);
      settle({ fileName: file.fileName, ok: false, reason: "COMMIT_ERROR", message: "Could not be saved to the ledger. Scan or import it again to retry; the server log has the details." });
      return;
    }
    if (result.ok) changed = true;
    settle(
      result.ok
        ? { fileName: file.fileName, ok: true, result }
        : { fileName: file.fileName, ok: false, reason: result.reason, message: result.message },
    );
  }

  if (changed) say({ step: "refreshing" });
  const maintenance = changed ? await refreshDerived(db) : null;
  return { outcomes, maintenance };
}

/**
 * The statements folder: STATEMENTS_DIR, or "Statements" next to the app folder. The
 * demo instance only ever looks in its own data folder's inbox, never the real statements.
 */
export function statementsFolder(): string {
  if (isDemo()) return path.join(dataDir(), "inbox");
  return process.env.STATEMENTS_DIR?.trim() || path.resolve(process.cwd(), "..", "Statements");
}

/**
 * A file imported before its parser learned to read it differently (its version was
 * bumped) is read again rather than skipped as a duplicate: the id of the stored document
 * this reading replaces (CommitInput.replaces swaps the two in one step), or null. The
 * owner's decisions live in data/*.json and are applied again on the refresh.
 */
export async function outdatedReading(db: PrismaClient, bytes: Buffer, doc: ParsedDocument): Promise<string | null> {
  const stored = await db.sourceDocument.findUnique({ where: { fileHash: hashFile(bytes) }, select: { id: true, parserId: true, parserVersion: true } });
  return stored && stored.parserId === doc.parserId && stored.parserVersion < doc.parserVersion ? stored.id : null;
}

/**
 * PDFs in the statements folder (recursively, leaving out folders marked to be ignored, see
 * folderWalk.ts) to import: those whose exact bytes aren't
 * imported yet, and those imported by an older version of their parser (read again, see
 * outdatedReading). Only files new or changed since the last look are opened (fileHashes.ts). Life insurance documents the Insurance page has read, and EOBs the Medical page has read, are left out. Files are named by their path relative to the folder, e.g.
 * "1. Chase/2026-08.pdf".
 */
export async function findNewFolderFiles(
  db: PrismaClient,
  folder = statementsFolder(),
  opts: { outdatedOnly?: boolean } = {},
): Promise<{ folder: string; total: number; files: ImportFile[]; outdated: number }> {
  const { files: hashed } = await fileHashes(pdfsUnder(folder));
  const all = hashed.map((f) => ({ ...f, fileName: path.relative(folder, f.path).split(path.sep).join("/") }));
  const known = await db.sourceDocument.findMany({
    where: { fileHash: { in: all.map((f) => f.hash) } },
    select: { fileHash: true, parserId: true, parserVersion: true },
  });
  const stored = new Map(known.map((k) => [k.fileHash, k]));
  const insurance = insuranceHashes();
  const medical = medicalHashes();
  const isOutdated = (hash: string) => {
    const k = stored.get(hash);
    return !!k && k.parserVersion < (PARSER_VERSIONS[k.parserId] ?? k.parserVersion);
  };
  const files = all
    .filter((f) => (opts.outdatedOnly ? false : !stored.has(f.hash) && !insurance.has(f.hash) && !medical.has(f.hash)) || isOutdated(f.hash))
    .sort((a, b) => a.fileName.localeCompare(b.fileName));
  return {
    folder,
    total: all.length,
    files: await Promise.all(files.map(async (f) => ({ fileName: f.fileName, bytes: await readFile(f.path) }))),
    outdated: files.filter((f) => isOutdated(f.hash)).length,
  };
}

/** Which of these content hashes are imported documents (the Insurance and Medical pages skip them unread). */
export async function importedHashes(db: Pick<PrismaClient, "sourceDocument">, hashes: string[]): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const known = await db.sourceDocument.findMany({ where: { fileHash: { in: hashes } }, select: { fileHash: true } });
  return new Set(known.map((d) => d.fileHash));
}

/** Where these imported documents' files are stored, with each file's hash (the fund LP view reads them: lib/funds). */
export async function storedDocumentFiles(db: Pick<PrismaClient, "sourceDocument">, ids: string[]): Promise<{ id: string; fileHash: string; filePath: string }[]> {
  if (!ids.length) return [];
  return db.sourceDocument.findMany({ where: { id: { in: ids } }, select: { id: true, fileHash: true, filePath: true } });
}

/** Every stored document: who it's filed under and which reader read it (no figures). */
export async function storedDocumentIndex(db: Pick<PrismaClient, "sourceDocument">): Promise<{ id: string; parserId: string; institution: string }[]> {
  return db.sourceDocument.findMany({ select: { id: true, parserId: true, institution: true } });
}

/**
 * Re-reads the statements whose parser has changed since they were imported, from the
 * statements folder, so a parser update reaches the ledger without anyone running a
 * command. Run when the server starts; the folder scan does the same on every click.
 * With no statements folder (the demo, or before STATEMENTS_DIR is set) there is nothing to re-read.
 * A file whose new reading is refused keeps its old one (check ledger.freshness lists it) and is named in `failed`.
 */
export async function rereadOutdatedStatements(db: PrismaClient): Promise<{ reread: number; failed: { fileName: string; message: string }[] }> {
  const none = { reread: 0, failed: [] };
  if (!statSync(statementsFolder(), { throwIfNoEntry: false })?.isDirectory()) return none;
  return oneImportAtATime(async () => {
    const scan = await findNewFolderFiles(db, statementsFolder(), { outdatedOnly: true });
    if (scan.files.length === 0) return none;
    const { outcomes } = await importFiles(db, scan.files, {});
    return { reread: outcomes.filter((o) => o.ok).length, failed: outcomes.flatMap((o) => (o.ok ? [] : [{ fileName: o.fileName, message: o.message }])) };
  });
}
