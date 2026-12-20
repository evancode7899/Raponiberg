import { NextResponse } from "next/server";
import type { ImportProgress } from "./importFiles.ts";

/**
 * An import's answer as it happens: a line of JSON per step ({ progress }), then
 * { done: <the result> } or { error }. Closing or reloading the page only stops the lines:
 * the import itself runs to its end.
 */
export function importStream<T>(run: (onProgress: (p: ImportProgress) => void) => Promise<T>): NextResponse {
  const enc = new TextEncoder();
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      const line = (x: unknown) => {
        if (open) c.enqueue(enc.encode(JSON.stringify(x) + "\n"));
      };
      try {
        line({ done: await run((p) => line({ progress: p })) });
      } catch (e) {
        console.error("Import failed:", e);
        line({ error: e instanceof Error ? e.message : "Import failed" });
      }
      if (open) c.close();
    },
    cancel() {
      open = false;
    },
  });
  return new NextResponse(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
