import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomic } from "../jsonStore.ts";
import { hashFile } from "./hashFile.ts";

/**
 * Each statement file's content hash, remembered by its size and when it was last changed,
 * so looking for new files opens only the ones that are new or changed (a folder of years of
 * statements is hundreds of megabytes). Kept beside the build like the proof sweep's
 * verdicts: only a shortcut, so losing it costs one full read. What's imported is hashed
 * again from its bytes (commitDocument), so a wrong entry here could never file a document
 * under another's hash.
 */
type Entry = { stamp: string; hash: string };
const FORMAT = 1;
/** Files opened at once: enough to keep the disk busy without holding the folder in memory. */
const AT_ONCE = 8;

const cacheFile = () => path.join(path.resolve(process.cwd(), process.env.NEXT_BUILD_DIR || ".next"), "cache", "statement-hashes.json");
let memo: { file: string; entries: Map<string, Entry> } | null = null;

function load(file: string): Map<string, Entry> {
  if (memo?.file === file) return memo.entries;
  let entries = new Map<string, Entry>();
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { format?: number; files?: Record<string, Entry> };
    if (kept.format === FORMAT && kept.files) entries = new Map(Object.entries(kept.files).filter(([, e]) => typeof e?.stamp === "string" && /^[0-9a-f]{64}$/.test(e.hash)));
  } catch {
    /* none kept yet, or damaged: every file is read once */
  }
  memo = { file, entries };
  return entries;
}

/** Forgets what this process remembers (tests). */
export const forgetHashes = () => void (memo = null);

/** The content hash of each file, in order: `read` says how many had to be opened. A file that vanishes meanwhile is left out. */
export async function fileHashes(paths: string[], file = cacheFile()): Promise<{ files: { path: string; hash: string }[]; read: number }> {
  const kept = load(file);
  const next = new Map<string, Entry>();
  const out: ({ path: string; hash: string } | null)[] = paths.map(() => null);
  let read = 0;
  let at = 0;
  const worker = async () => {
    for (let i = at++; i < paths.length; i = at++) {
      const p = paths[i]!;
      const s = statSync(p, { throwIfNoEntry: false });
      if (!s) continue;
      const stamp = `${s.mtimeMs}:${s.ctimeMs}:${s.size}`;
      let entry = kept.get(p);
      if (entry?.stamp !== stamp) {
        read++;
        entry = { stamp, hash: hashFile(await readFile(p)) };
      }
      next.set(p, entry);
      out[i] = { path: p, hash: entry.hash };
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, paths.length) }, worker));
  if (read || next.size !== kept.size) {
    memo = { file, entries: next };
    try {
      writeJsonAtomic(file, { format: FORMAT, files: Object.fromEntries(next) }, { indent: 0 });
    } catch {
      /* a shortcut only: remembered for this run */
    }
  }
  return { files: out.filter((f) => f !== null), read };
}
