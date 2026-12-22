import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Every page the app has: each folder under src/app with a page.tsx, bar the API and dynamic segments. */
export function routes(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, url: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (!statSync(full).isDirectory()) {
        if (name === "page.tsx") out.push(url || "/");
        continue;
      }
      if (name === "api" || name.startsWith("[") || name.startsWith("_") || name.startsWith("(")) continue;
      walk(full, `${url}/${name}`);
    }
  };
  walk(path.join(root, "src", "app"), "");
  return out;
}
