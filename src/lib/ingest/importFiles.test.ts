import type { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { importStatementFiles, type ImportFile } from "./importFiles";

/** Unreadable PDFs: each is read, then refused before the database is touched. */
const broken = (name: string): ImportFile => ({ fileName: name, bytes: Buffer.from("%PDF-1.4 not really a PDF") });

describe("imports started at the same time", () => {
  it("run one after the other, and one failing doesn't stop the next", async () => {
    const db = {} as PrismaClient;
    const steps: string[] = [];
    const run = (who: string) => importStatementFiles(db, [broken(`${who}1.pdf`), broken(`${who}2.pdf`)], { onProgress: (p) => p.step !== "refreshing" && steps.push(`${p.step} ${p.fileName}`) });
    const fails = importStatementFiles(db, [broken("x.pdf")], {
      onProgress: () => {
        throw new Error("stopped");
      },
    });
    const [x, a, b] = await Promise.allSettled([fails, run("a"), run("b")]);
    expect([x.status, a.status, b.status]).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(steps).toEqual(["a", "b"].flatMap((w) => [1, 2].flatMap((n) => [`reading ${w}${n}.pdf`, `done ${w}${n}.pdf`])));
  });
});
