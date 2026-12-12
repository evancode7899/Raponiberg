import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * A folder holding a file with this name is left out of every scan of the statements
 * folder, with everything under it: statements kept beside the household's own that
 * belong to someone else (a relative's accounts the owner downloads for them). The
 * file's contents don't matter; an empty file will do.
 */
export const IGNORE_MARKER = ".ignore";

/** Every PDF under `dir`, recursively, skipping folders that hold an IGNORE_MARKER file. */
export function pdfsUnder(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  if (entries.some((e) => e.isFile() && e.name.toLowerCase() === IGNORE_MARKER)) return [];
  return entries.flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return pdfsUnder(p);
    return e.isFile() && /\.pdf$/i.test(e.name) ? [p] : [];
  });
}
