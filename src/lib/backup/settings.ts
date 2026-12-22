import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * The app's settings (.env) in a backup: which folders hold the statements, tax documents
 * and receipts, and the other choices nothing else records. A snapshot holds them as
 * app-settings.json. Secrets are left out, since the backup folder is synced off the
 * machine: a restored copy starts without them, and they're set again by hand. A restore
 * only fills in what .env doesn't set (restore-backup.ts), and never puts the file in data/.
 */
export const SETTINGS_FILE = "app-settings.json";

const isSecret = (key: string) => /SECRET|PASSW|TOKEN|CREDENTIAL|PRIVATE|(^|_)KEY(_|$)/i.test(key);
const isPath = (key: string) => /_(DIR|FILE)$/.test(key);
/** Where this copy's own data is: each copy's own business. */
const OWN = new Set(["DATABASE_URL", "DATA_DIR", "BACKUP_DIR"]);

type Settings = Record<string, string>;

/** What a snapshot keeps of an .env file's text; null when it sets nothing worth keeping. */
export function savedSettings(envText: string): string | null {
  const kept = Object.entries(parseEnv(envText)).filter((e): e is [string, string] => !!e[1]?.trim() && !isSecret(e[0]));
  if (!kept.length) return null;
  return JSON.stringify(Object.fromEntries(kept.sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + "\n";
}

/** The settings a snapshot holds; {} when it has none (made before they were kept). */
export function readSavedSettings(snapshotDir: string): Settings {
  const file = path.join(snapshotDir, SETTINGS_FILE);
  if (!existsSync(file)) return {};
  const read = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(read).filter((e): e is [string, string] => /^[A-Za-z_]\w*$/.test(e[0]) && typeof e[1] === "string" && !/[\r\n"]/.test(e[1])));
}

/** `p` moved from beside the old backup folder to beside the new one, when it was in that folder. */
function moved(p: string, oldHome: string | null, newHome: string): string | null {
  if (!oldHome) return null;
  const rel = path.win32.relative(oldHome, p);
  return rel && !rel.startsWith("..") && !path.win32.isAbsolute(rel) ? path.join(newHome, ...rel.split("\\")) : null;
}

/**
 * Which saved settings to put back: only ones not set here already. A folder or file that
 * isn't at its old path (another Windows user name, another drive) is looked for beside the
 * backup folder, as it was before; one found nowhere is `missing`, to be set by hand.
 */
export function settingsToRestore(saved: Settings, set: Record<string, string | undefined>, root: string, exists: (p: string) => boolean = existsSync): { values: Settings; missing: string[] } {
  const beside = saved.BACKUP_DIR ?? saved.STATEMENTS_DIR;
  const oldHome = beside ? path.win32.dirname(beside) : null;
  const values: Settings = {};
  const missing: string[] = [];
  for (const [key, value] of Object.entries(saved)) {
    if (OWN.has(key) || isSecret(key) || set[key]?.trim()) continue;
    if (!isPath(key)) {
      values[key] = value;
      continue;
    }
    const found = [value, moved(value, oldHome, path.dirname(root))].find((p) => p != null && exists(p));
    if (found) values[key] = found;
    else missing.push(key);
  }
  return { values, missing };
}
