"use client";

import { Badge, btn, Callout, Card, ErrorNote, Loading, MoneyInput, StatCell, StatGrid, table } from "@/components/ui/kit";
import { useUnsaved } from "@/components/ui/unsaved";
import { budgetPaceKey, budgetPaceMonth, budgetRunning, budgetTotal, cashFlowDerived, categoryKey, windowKey } from "@/lib/book/derived/cashFlow";
import { RechartsResponsive } from "@/components/charts/RechartsResponsive";
import { chartChrome } from "@/components/shell/chartPalette";
import { axisUsd, formatUsd } from "@/lib/formatMoney";
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import type { ProofRef } from "@/components/ui/proof/context";
import { derivedTarget } from "@/lib/book/derived/types";
import { compositeOf } from "@/components/ui/proof/context";
import { ProofValue } from "@/components/ui/proof/ProofValue";
import type { BudgetSettings } from "@/lib/budget/settings";
import { formatPercentRatio, NA, usd0 } from "@/lib/formatMoney";
import { useEffect, useState } from "react";
import type { Ctx } from "./CashFlowClient";
import { categoryCents, median, SPEND_CATEGORIES, totals } from "./model";
import { Bar, categoryColor, Dot } from "./parts";
import { noFigure, unswept } from "@/lib/book/proof/clearance";

const round10 = (cents: number) => Math.round(cents / 1000) * 1000;

export function BudgetTab({ ctx }: { ctx: Ctx }) {
  const { api, slice, chart } = ctx;
  const [saved, setSaved] = useState<BudgetSettings | null>(null);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .call<BudgetSettings>("/api/budget")
      .then((b) => {
        setSaved(b);
        setDraft(b.targets);
      })
      .catch((e: Error) => setError(e.message));
  }, [api]);

  const dirty = saved != null && JSON.stringify(draft) !== JSON.stringify(saved.targets);
  useUnsaved(dirty, "the budget", "tab");

  if (error && !saved) return <ErrorNote>{error}</ErrorNote>;
  if (!saved) return <Loading />;

  const last = slice.months.at(-1)!;
  const t = totals(slice.months);
  const rows = SPEND_CATEGORIES.map((c) => {
    const series = slice.months.map((m) => categoryCents(m, c));
    const target = draft[c] ?? null;
    const total = series.reduce((s, v) => s + v, 0);
    return {
      c,
      target,
      typical: median(series),
      total,
      avg: total / Math.max(1, series.length),
      latest: categoryCents(last, c),
      over: target == null ? 0 : series.filter((v) => v > target).length,
    };
  }).filter((r) => r.target != null || r.avg > 0);
  const budgeted = rows.reduce((s, r) => s + (r.target ?? 0), 0);
  const hasTargets = Object.keys(draft).length > 0;
  const latestTotal = rows.filter((r) => r.target != null).reduce((s, r) => s + r.latest, 0);
  // On the saved targets: unsaved edits make a recipe no sweep has seen, withheld until saved.
  const derived = dirty ? null : cashFlowDerived(ctx.report, saved.targets);
  const noTargets = noFigure("no targets set yet");
  const dp = (figure: string, key?: string) => (derived ? derivedTarget("cash-flow", derived, figure, key) : unswept("unsaved targets: save them to have the budget's figures proven"));

  const save = async () => {
    setSaving(true);
    try {
      const b = await api.call<BudgetSettings>("/api/budget", { method: "PUT", json: { ...saved, targets: draft }, base: saved });
      setSaved(b);
      setDraft(b.targets);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <StatGrid cols={4}>
        <StatCell proof={hasTargets ? dp("budget-monthly") : noTargets} label="Monthly budget" value={hasTargets ? usd0(budgeted) : NA} sub={hasTargets ? `${Object.keys(draft).length} categories with a target` : "no targets yet"} />
        <StatCell proof={hasTargets ? dp("budget-latest", windowKey(slice.months)) : noTargets}
          label={`${last.label} vs budget`}
          value={hasTargets ? usd0(latestTotal) : NA}
          tone={hasTargets ? (latestTotal > budgeted ? "neg" : "pos") : "neutral"}
          sub={
            hasTargets ? (
              <>
                {latestTotal > budgeted ? "over" : "under"} by{" "}
                <ProofValue proof={compositeOf("diff", [dp("budget-latest", windowKey(slice.months)), dp("budget-monthly")], { cents: latestTotal - budgeted })}>{usd0(Math.abs(budgeted - latestTotal))}</ProofValue>
              </>
            ) : undefined
          }
        />
        <StatCell proof={dp("typical-income", windowKey(slice.months))} label="Typical income" value={usd0(t.typicalIncome)} sub="median month in range" />
        <StatCell proof={hasTargets ? dp("budget-savings-rate", windowKey(slice.months)) : noTargets}
          label="Planned savings rate"
          value={hasTargets && t.typicalIncome > 0 ? formatPercentRatio((t.typicalIncome - budgeted) / t.typicalIncome, 0) : NA}
          sub={
            hasTargets ? (
              <>
                <ProofValue proof={compositeOf("diff", [dp("typical-income", windowKey(slice.months)), dp("budget-monthly")], { cents: t.typicalIncome - budgeted })}>{usd0(t.typicalIncome - budgeted)}</ProofValue>/mo left of a typical month
              </>
            ) : (
              "set targets to see it"
            )
          }
        />
      </StatGrid>

      {!hasTargets && (
        <Callout
          tone="info"
          title="Start from what you actually spend"
          action={
            <button type="button" className={btn.primary} onClick={() => setDraft(Object.fromEntries(rows.filter((r) => r.typical > 0).map((r) => [r.c, round10(r.typical)])))}>
              Fill with typical months
            </button>
          }
        >
          Targets are seeded from your median month in {slice.label}, rounded to the nearest ten dollars. Trim the ones you want to bring down, then save.
        </Callout>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}

      {hasTargets && !dirty && <PaceCard ctx={ctx} targets={saved.targets} dp={dp} />}

      <Card
        title="Targets by category"
        subtitle={`Bars show ${last.label}'s spending against the target (the black tick). "Months over" counts months in ${slice.label} above the target.`}
        actions={
          <>
            {hasTargets && (
              <button type="button" className={btn.ghost} onClick={() => setDraft(Object.fromEntries(rows.filter((r) => r.typical > 0).map((r) => [r.c, round10(r.typical)])))}>
                Reset to typical
              </button>
            )}
            <button type="button" className={btn.primary} disabled={!dirty || saving} onClick={save}>
              {saving ? "Saving…" : dirty ? "Save budget" : "Saved"}
            </button>
          </>
        }
      >
        <div className={table.wrap}>
          <table className={`${table.table} min-w-[56rem]`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Category</th>
                <th className={`${table.thR} w-32`}>Target / mo</th>
                <th className={`${table.th} w-[22%]`}>{last.label}</th>
                <th className={table.thR}>Spent</th>
                <th className={table.thR}>Typical</th>
                <th className={table.thR}>Average</th>
                <th className={table.thR}>Months over</th>
                <th className={table.thR}>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const ratio = r.target ? r.latest / r.target : 0;
                const scale = Math.max(r.latest, r.target ?? 0, 1);
                const status =
                  r.target == null ? null : ratio > 1 ? <Badge tone="neg">over</Badge> : ratio > 0.9 ? <Badge tone="warn">near</Badge> : <Badge tone="pos">on track</Badge>;
                return (
                  <tr key={r.c} className={table.tr}>
                    <td className={`${table.td} font-medium`}>
                      <button type="button" className="flex items-center gap-2 hover:underline" onClick={() => ctx.open({ kind: "category", category: r.c })}>
                        <Dot color={categoryColor(chart, r.c)} />
                        {r.c}
                      </button>
                    </td>
                    <td className={table.tdR}>
                      <MoneyInput
                        size="xs"
                        nullable
                        allowNegative={false}
                        cents={r.target}
                        placeholderCents={round10(r.typical)}
                        ariaLabel={`${r.c} monthly target`}
                        onChange={(v) =>
                          setDraft((d) => {
                            const n = { ...d };
                            if (v == null) delete n[r.c];
                            else n[r.c] = v;
                            return n;
                          })
                        }
                      />
                    </td>
                    <td className={table.td}>
                      <Bar ratio={r.latest / scale} color={r.target != null && ratio > 1 ? "var(--neg)" : categoryColor(chart, r.c)} marker={r.target != null ? r.target / scale : null} />
                    </td>
                    <td className={`${table.tdR} font-medium`}>
                      <ProofValue proof={ctx.proof("spending", [last], { category: r.c, shownCents: r.latest })}>{usd0(r.latest)}</ProofValue>
                    </td>
                    <td className={`${table.tdR} text-muted`}>
                      <ProofValue proof={r.total > 0 ? dp("category-typical", categoryKey(slice.months, "EXPENSE", r.c)) : noFigure("nothing spent in it in range", true)}>{usd0(r.typical)}</ProofValue>
                    </td>
                    <td className={`${table.tdR} text-muted`}>
                      <ProofValue proof={ctx.proof("spending", slice.months, { category: r.c, perMonth: true, shownCents: r.total })}>{usd0(r.avg)}</ProofValue>
                    </td>
                    <td className={table.tdR}>{r.target == null ? <span className="text-faint">{NA}</span> : `${r.over} of ${slice.months.length}`}</td>
                    <td className={table.tdR}>{status}</td>
                  </tr>
                );
              })}
              <tr className={`${table.tr} font-semibold`}>
                <td className={table.td}>Total</td>
                <td className={table.tdR}>{hasTargets ? <ProofValue proof={dp("budget-monthly")}>{usd0(budgeted)}</ProofValue> : NA}</td>
                <td className={table.td} />
                <td className={table.tdR}>
                  <ProofValue proof={ctx.proof("spending", [last], { shownCents: last.spendingCents })}>{usd0(last.spendingCents)}</ProofValue>
                </td>
                <td className={`${table.tdR} text-muted`}>
                  <ProofValue proof={dp("typical-spending", windowKey(slice.months))}>{usd0(t.typicalSpending)}</ProofValue>
                </td>
                <td className={`${table.tdR} text-muted`}>
                  <ProofValue proof={ctx.proof("spending", slice.months, { perMonth: true, shownCents: t.spending })}>{usd0(t.avgSpending)}</ProofValue>
                </td>
                <td className={table.tdR} />
                <td className={table.tdR} />
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted">Targets are a plan, saved in the app (not in the browser). They never change any figure — spending always comes from your statements.</p>
      </Card>
    </>
  );
}

/**
 * Budget › pace by day: spending in the budgeted categories, day by day through the last day
 * on file (the month under way, else the latest), against the budget spread evenly over the
 * month. Both end figures are derived/cashFlow.ts budgetPaceDerived's.
 */
function PaceCard({ ctx, targets, dp }: { ctx: Ctx; targets: Record<string, number>; dp: (figure: string, key?: string) => ProofRef }) {
  const at = budgetPaceMonth(ctx.report);
  if (!at) return null;
  const { m, day, days } = at;
  const ui = chartChrome(ctx.chart);
  const running = budgetRunning(m, targets);
  const budgeted = budgetTotal(targets);
  const data = running.map((cents, d) => ({ day: d + 1, spent: d < day ? cents / 100 : null, budget: Math.round((budgeted * (d + 1)) / days) / 100 }));
  const spent = running[day - 1] ?? 0;
  const plan = Math.round((budgeted * day) / days);
  const key = budgetPaceKey(m.start, day);
  return (
    <Card
      title={`Pace, ${m.label}`}
      subtitle={`Spending in the budgeted categories day by day${m.through ? `, through day ${day}` : ""}, against the budget spread evenly over the month's ${days} days.`}
    >
      <p className="mb-2 text-sm text-fg-2">
        Through day {day}: <ProofValue proof={dp("budget-pace", key)}>{usd0(spent)}</ProofValue> spent, against <ProofValue proof={dp("budget-pace-plan", key)}>{usd0(plan)}</ProofValue> of budget by then{" "}
        <span className={spent > plan ? "text-neg" : "text-pos"}>
          ({spent > plan ? "ahead of" : "behind"} the even pace by <ProofValue proof={compositeOf("diff", [dp("budget-pace", key), dp("budget-pace-plan", key)], { cents: spent - plan })}>{usd0(Math.abs(spent - plan))}</ProofValue>)
        </span>
        .
      </p>
      <div className="h-[200px] w-full min-w-0">
        <RechartsResponsive tableTitle="Spending pace, day by day" cellProof={(r, s) => dp(s === "spent" ? "budget-pace" : "budget-pace-plan", budgetPaceKey(m.start, r.day as number))}>
          <LineChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid {...ui.grid} />
            <XAxis dataKey="day" {...ui.xAxis} />
            <YAxis {...ui.yAxis} tickFormatter={axisUsd} />
            <Tooltip {...ui.tooltip} labelFormatter={(d) => `Day ${d}`} formatter={(v, name) => [formatUsd(Math.round(Number(v))), name === "spent" ? "Spent" : "Even pace"]} />
            <Line dataKey="budget" stroke={ctx.chart.axisLine} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
            <Line dataKey="spent" stroke={ctx.chart.lineBalance} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} />
          </LineChart>
        </RechartsResponsive>
      </div>
    </Card>
  );
}
