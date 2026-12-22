import { describe, expect, it } from "vitest";
import type { PlanStatement, StatementPlan } from "./book/reports/statementPlan";
import { defaultTarget, readyToDownload } from "./statementPlanView";

const target = (end: string, quarter: string | null = null) => ({ end, label: end, quarter, year: null, unlocked: { cashFlow: false, netWorth: false, tax: false } });
const s = (from: string, over: Partial<PlanStatement> = {}): PlanStatement => ({ start: from, end: from, label: from, kind: "next", readyBy: from, status: "ready", neededFrom: { netWorth: from }, settles: [], ...over });
const plan = (targets: StatementPlan["targets"], statements: PlanStatement[], stubs: { status: "ready" | "open"; from: string }[] = []) =>
  ({
    targets,
    institutions: [{ name: "Example Bank", accounts: [{ statements }] }],
    stubs: [{ stubs: stubs.map((x) => ({ date: x.from, kind: "deposited", status: x.status, neededFrom: { tax: x.from } })) }],
  }) as unknown as StatementPlan;

describe("what's ready to download", () => {
  it("counts what's out now for the target the tab opens on: the last quarter end", () => {
    const p = plan([target("2026-08-31"), target("2026-09-30", "Q3 2026"), target("2026-10-31")], [s("2026-08-05"), s("2026-09-05"), s("2026-09-06", { status: "posting" }), s("2026-10-05")], [{ status: "ready", from: "2026-09-15" }, { status: "open", from: "2026-09-29" }]);
    expect(defaultTarget(p)?.end).toBe("2026-09-30");
    expect(readyToDownload(p)).toBe(3);
  });

  it("leaves out a card cycle that may have no statement, unless the bank statements can't prove it idle", () => {
    const idle = { banks: ["Example Bank"], through: "2026-09-30", readyBy: null };
    expect(readyToDownload(plan([target("2026-09-30")], [s("2026-09-01", { ifIdle: { ...idle, onFile: false } })]))).toBe(0);
    expect(readyToDownload(plan([target("2026-09-30")], [s("2026-09-01", { ifIdle: { ...idle, onFile: true } })]))).toBe(1);
  });

  it("is nothing when everything is on file", () => {
    expect(readyToDownload(plan([], []))).toBe(0);
  });
});
