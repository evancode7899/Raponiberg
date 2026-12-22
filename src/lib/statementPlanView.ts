import type { PlanLane, PlanStatement, PlanStub, StatementPlan } from "./book/reports/statementPlan.ts";

/**
 * What the statement plan asks for by one of its targets. Read by the To download tab and by
 * the Dashboard's count of what's out now, so the two always agree. Types only from the
 * report: this file goes to the browser.
 */
export const PLAN_LANES: PlanLane[] = ["netWorth", "cashFlow", "tax"];

export const neededBy = (s: PlanStatement | PlanStub, end: string) => PLAN_LANES.some((l) => (s.neededFrom[l] ?? "9999") <= end);
/** A card cycle the issuer sends no statement for when it had no activity: there may be nothing to download. */
export const mayNotIssue = (s: PlanStatement) => s.kind === "next" && s.ifIdle != null && !s.ifIdle.onFile;
/** Out now and sure to exist. */
export const downloadable = (s: PlanStatement) => s.status === "ready" && !mayNotIssue(s);

/** The target the tab opens on: the last quarter or year end to unlock, else the last month. */
export const defaultTarget = (plan: Pick<StatementPlan, "targets">) => plan.targets.filter((t) => t.quarter || t.year).at(-1) ?? plan.targets.at(-1);

/** How many statements and pay stubs are out now for the target the tab opens on. */
export function readyToDownload(plan: Pick<StatementPlan, "targets" | "institutions" | "stubs">): number {
  const end = defaultTarget(plan)?.end;
  if (!end) return 0;
  const statements = plan.institutions.flatMap((i) => i.accounts.flatMap((a) => a.statements.filter((s) => neededBy(s, end) && downloadable(s))));
  const stubs = plan.stubs.flatMap((e) => e.stubs.filter((s) => neededBy(s, end) && s.status === "ready"));
  return statements.length + stubs.length;
}
