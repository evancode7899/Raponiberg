"use client";

import { RechartsResponsive } from "@/components/charts/RechartsResponsive";
import { Card } from "@/components/ledger/LedgerBits";
import { chartChrome, useChartPalette } from "@/components/shell/chartPalette";
import { Segmented } from "@/components/ui/kit";
import { formatUsd } from "@/lib/formatMoney";
import type { AnnualProfileReport } from "@/lib/profile/buildAnnualProfile";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import type { Col } from "./AnnualStatement";
import { axisUsd, usd } from "./profileUi";
import { ProofValue } from "@/components/ui/proof/ProofValue";
import { compositeOf, sumOf, type ProofRef } from "@/components/ui/proof/context";
import type { AnnualBridgeLine, AnnualCashLine } from "@/lib/book/proof/annualProof";
import { estimateFigures } from "./estimate";
import { noFigure } from "@/lib/book/proof/clearance";
import type { ProofDescriptor } from "@/lib/book/proof";

/** A column's closing net worth: the year's, or the estimate's for Dec 31. */
const closeOf = (c: Col): ProofDescriptor | null =>
  c.y ? { report: "annual", figure: "net-worth", year: c.y.year, line: "net-worth" } : c.est ? { report: "planning", page: "annual-estimate", line: "net-worth" } : null;
/** What moved net worth over the column: its bridge's total. */
const movedOf = (c: Col): ProofDescriptor | null =>
  c.y ? { report: "annual", figure: "bridge", year: c.y.year, line: "total" } : c.est ? { report: "planning", page: "annual-estimate", line: "bridge:total" } : null;
/** The opening (Jan 1) of a column: its closing less everything that moved it. */
function openProof(c: Col, cents: number): ProofRef {
  const close = closeOf(c);
  const moved = movedOf(c);
  return close && moved ? compositeOf("diff", [{ descriptor: close, shownCents: null }, { descriptor: moved, shownCents: null }], { cents }) : noFigure("no proven start");
}
const closeProof = (c: Col, cents: number): ProofRef => {
  const d = closeOf(c);
  return d ? { descriptor: d, shownCents: cents } : noFigure("no proven close");
};

/** The statement line a step is: a cash line, or one of the bridge to net worth. */
type LineKey = { cash: AnnualCashLine } | { bridge: AnnualBridgeLine };
type Step = { name: string; full: string; kind: "up" | "down" | "total"; delta: number; range: [number, number]; running: number; label: string; line: LineKey };
type Flow = { label: string; full: string; cents: number; line: LineKey };
/** A column's statement lines: pay down to what was saved, then everything else that moved net worth. */
type Lines = { flows: Flow[]; saved: number; moved: Flow[]; total: number; open: number | null; close: number | null };

const LTD = "ltd";

/**
 * A step's proof: its line of the statement (a year's, as AnnualStatement draws it), the
 * estimate's line, or life to date's years of that line added up. The statement states the
 * cash lines as amounts (spending positive); the step draws what they did to net worth.
 */
function stepProof(s: Step, col: Col | null, years: readonly Col[]): ProofRef {
  const of = (c: Col): { proof: ProofRef; cents: number } | null => {
    if (c.y) {
      if ("bridge" in s.line) return !c.y.bridge ? null : { proof: { descriptor: { report: "annual", figure: "bridge", year: c.y.year, line: s.line.bridge }, shownCents: c.y.bridge[s.line.bridge] }, cents: c.y.bridge[s.line.bridge] };
      const w = c.y.cash?.waterfall;
      if (!w) return null;
      const cents = CASH_CENTS[s.line.cash]!(w);
      return { proof: { descriptor: { report: "annual", figure: "cash", year: c.y.year, line: s.line.cash }, shownCents: cents }, cents };
    }
    if (c.est) {
      const line = "bridge" in s.line ? `bridge:${s.line.bridge}` : s.line.cash;
      const v = estimateFigures(c.est)[line];
      if (!v || !("cents" in v)) return null;
      return { proof: { descriptor: { report: "planning", page: "annual-estimate", line }, shownCents: v.cents }, cents: v.cents };
    }
    return null;
  };
  if (col) return of(col)?.proof ?? noFigure("the column has no such line");
  const parts = years.map(of);
  if (parts.some((p) => !p)) return noFigure("a year has no such line");
  return sumOf(parts.map((p) => p!.proof), parts.reduce((t, p) => t + p!.cents, 0));
}
/** A cash line's amount as the statement's proof states it. */
const CASH_CENTS: Partial<Record<AnnualCashLine, (w: NonNullable<NonNullable<Col["y"]>["cash"]>["waterfall"]) => number>> = {
  gross: (w) => w.grossCash,
  "taxes-deductions": (w) => w.withholding + w.additionalTaxes - w.refunds + w.otherDeductions,
  employer: (w) => w.employer,
  "partner-kept": (w) => w.partnerKept,
  living: (w) => w.living,
  "one-offs": (w) => w.nonRecurring,
};

const compact = (dollars: number, signed: boolean) => `${signed ? (dollars < 0 ? "−" : "+") : dollars < 0 ? "−" : ""}${axisUsd(Math.abs(dollars))}`;

/** A column's lines, or (no column) life to date's, which the report sums. */
function lines(c: Col | null, r: AnnualProfileReport, partner: string | null): Lines | null {
  const ltd = c ? null : r.lifeToDate;
  const w = ltd ? ltd.waterfall : c?.y?.cash?.waterfall;
  const b = ltd ? ltd.bridge : c?.y ? c.y.bridge : c?.est?.bridge;
  if (!b) return null;
  let flows: Flow[];
  if (w) {
    flows = [
      { label: "Income", full: "Gross income", cents: w.grossCash, line: { cash: "gross" } },
      { label: "Taxes", full: "Taxes & deductions", cents: -(w.withholding + w.additionalTaxes - w.refunds + w.otherDeductions), line: { cash: "taxes-deductions" } },
      { label: "Employer", full: "Employer retirement & HSA", cents: w.employer, line: { cash: "employer" } },
      { label: `${partner ?? "Partner"} kept`, full: `${partner ?? "Partner"}'s pay kept in own accounts`, cents: -w.partnerKept, line: { cash: "partner-kept" } },
      { label: "Living", full: "Living expenses", cents: -w.living, line: { cash: "living" } },
      { label: "One-offs", full: "One-off expenses", cents: -w.nonRecurring, line: { cash: "one-offs" } },
    ];
  } else if (c?.est) {
    const f = c.est.flows;
    flows = [
      { label: "Income", full: "Gross income", cents: (f.salary ?? 0) + (f.bonus ?? 0) + (f.otherIncome ?? 0), line: { cash: "gross" } },
      { label: "Taxes", full: "Taxes & deductions", cents: -(f.taxes ?? 0), line: { cash: "taxes-deductions" } },
      { label: "Employer", full: "Employer retirement & HSA", cents: f.employer ?? 0, line: { cash: "employer" } },
      { label: `${partner ?? "Partner"} kept`, full: `${partner ?? "Partner"}'s pay kept in own accounts`, cents: -c.est.partnerKept, line: { cash: "partner-kept" } },
      { label: "Living", full: "Living expenses", cents: -((f.living ?? 0) + (f.bonusSpent ?? 0)), line: { cash: "living" } },
      { label: "One-offs", full: "One-off expenses", cents: -(f.oneOffs ?? 0), line: { cash: "one-offs" } },
    ];
  } else return null;
  const moved: Flow[] = [
    { label: "Growth", full: "Investment growth, net of fees", cents: b.investmentGrowth, line: { bridge: "investmentGrowth" } },
    { label: "Outside", full: "Outside money", cents: b.outsideMoney, line: { bridge: "outsideMoney" } },
    { label: "First on file", full: "Balances first on file", cents: b.newlyTracked, line: { bridge: "newlyTracked" } },
    { label: "In transit", full: "Transfers in transit", cents: b.inTransit, line: { bridge: "inTransit" } },
    { label: "Timing", full: "Timing: statements vs. paychecks", cents: b.unexplainedSavings, line: { bridge: "unexplainedSavings" } },
  ];
  const close = ltd ? ltd.close : c?.y ? (c.y.netWorth?.netWorth ?? null) : (c?.est?.flows.close?.netWorth ?? null);
  return { flows, saved: b.cashSaved, moved, total: b.total, open: ltd ? ltd.open : close != null ? close - b.total : null, close };
}

/** Statement lines as waterfall steps. */
function steps(l: Lines): Step[] {
  const out: Step[] = [];
  let run = 0;
  const add = (s: Flow) => {
    // Leave out steps under $50 (a zero partner line, no one-offs): they'd be slivers.
    if (Math.abs(s.cents) < 50_00) return;
    const from = run;
    run += s.cents / 100;
    out.push({ name: s.label, full: s.full, kind: s.cents >= 0 ? "up" : "down", delta: s.cents / 100, range: [Math.min(from, run), Math.max(from, run)], running: run, label: compact(s.cents / 100, true), line: s.line });
  };
  const total = (name: string, full: string, cents: number, line: LineKey) => {
    run = cents / 100;
    out.push({ name, full, kind: "total", delta: run, range: [Math.min(0, run), Math.max(0, run)], running: run, label: compact(run, false), line });
  };
  l.flows.forEach(add);
  total("Saved", "Saved incl. retirement", l.saved, { bridge: "cashSaved" });
  l.moved.forEach(add);
  total("Change", "Change in net worth", l.total, { bridge: "total" });
  return out;
}

/**
 * One year's (or life to date's) change in net worth as a waterfall: gross income stepped down
 * through taxes, employer money and spending to what was saved, then growth, outside money and
 * timing up to the change in net worth. Every bar is a line of the statement above, or its sum.
 */
export function NetWorthWaterfall({ r, cols }: { r: AnnualProfileReport; cols: Col[] }) {
  const chart = useChartPalette();
  const ui = chartChrome(chart);
  const partner = r.persons.length > 1 ? r.persons.slice(1).map((p) => p.name).join(" & ") : null;
  const usable = cols.filter((c) => lines(c, r, partner));
  // Life to date's years, as the statement's columns (the year to date, never the estimate).
  const ltd = r.lifeToDate ? { cols: cols.filter((c) => c.y && r.lifeToDate!.years.includes(c.y.year)) } : null;
  const [pick, setPick] = useState<string | null>(null);
  const col = pick === LTD && ltd ? null : (usable.find((c) => c.key === pick) ?? usable.at(-1) ?? null);
  const l = lines(col, r, partner);
  if (!l) return null;
  const s = steps(l);
  const first = ltd?.cols[0];
  const last = ltd?.cols.at(-1);
  const head = col ? col.head : `Life to date · ${first!.head}–${last!.head}`;
  const endOf = (c: Col) => (c.est ? "estimated for Dec 31" : c.y?.isCurrent ? `on ${c.y.netWorthAsOf}` : col ? "on Dec 31" : `on Dec 31, ${c.y!.year}`);
  const color = (k: Step["kind"]) => (k === "up" ? chart.income : k === "down" ? chart.spending : chart.neutral);
  return (
    <Card
      title={`What moved net worth · ${head}`}
      subtitle={
        l.open != null && l.close != null ? (
          <>
            <ProofValue proof={openProof(col ?? first!, l.open)}>{usd(l.open)}</ProofValue> on Jan 1{col ? "" : `, ${first!.y!.year}`} →{" "}
            <ProofValue proof={closeProof(col ?? last!, l.close)}>{usd(l.close)}</ProofValue> {endOf(col ?? last!)}.{" "}
            {col
              ? "Income steps down to what was saved, then growth and outside money step up to the change."
              : `Each line summed over ${ltd!.cols.length} years of statements${cols.some((c) => c.est) ? "; the estimate is left out" : ""}.`}
          </>
        ) : undefined
      }
      actions={
        <Segmented view
          ariaLabel="Year"
          size="xs"
          value={col?.key ?? LTD}
          onChange={setPick}
          options={[...usable.map((c) => ({ value: c.key, label: c.head })), ...(ltd ? [{ value: LTD, label: "Life to date", title: `${first!.head}–${last!.head}, each line summed` }] : [])]}
        />
      }
    >
      <div className="h-[340px] w-full min-w-0" role="group" aria-label={`Waterfall of ${head}: ${s.map((x) => `${x.full} ${x.label}`).join(", ")}`}>
        <RechartsResponsive tableTitle={`What moved net worth, ${head}`} cellValue={(row) => (row as Step).delta} cellProof={(row) => stepProof(row as Step, col, ltd?.cols ?? [])}>
          <BarChart data={s} margin={{ top: 20, right: 8, left: 8, bottom: 4 }} barCategoryGap="18%">
            <CartesianGrid {...ui.grid} />
            <XAxis dataKey="name" {...ui.xAxis} interval={0} tick={{ ...ui.xAxis.tick, fontSize: 10.5 }} />
            <YAxis {...ui.yAxis} tickFormatter={axisUsd} />
            <ReferenceLine y={0} stroke={chart.axisLine} />
            <Tooltip
              {...ui.tooltip}
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as Step | undefined) : undefined;
                if (!d) return null;
                return (
                  <div style={ui.tooltip.contentStyle}>
                    <div style={ui.tooltip.labelStyle}>{d.full}</div>
                    <div className="num">{d.kind === "total" ? formatUsd(Math.round(d.delta)) : `${d.delta < 0 ? "−" : "+"}${formatUsd(Math.round(Math.abs(d.delta)))}`}</div>
                    {d.kind !== "total" && <div className="num opacity-70">running total {formatUsd(Math.round(d.running))}</div>}
                  </div>
                );
              }}
            />
            <Bar dataKey="range" isAnimationActive={false} radius={3}>
              {s.map((x, i) => (
                <Cell key={i} fill={color(x.kind)} fillOpacity={col?.est && x.kind !== "total" ? 0.8 : 1} />
              ))}
              {/* Value labels collide on a phone: there the tooltip carries them. */}
              <LabelList dataKey="label" position="top" className="max-sm:hidden" style={{ fill: chart.axis, fontSize: 10.5 }} />
            </Bar>
          </BarChart>
        </RechartsResponsive>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
        {(
          [
            ["up", "Adds"],
            ["down", "Takes away"],
            ["total", "Saved / change in net worth"],
          ] as const
        ).map(([k, label]) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color(k) }} />
            {label}
          </span>
        ))}
      </div>
    </Card>
  );
}
