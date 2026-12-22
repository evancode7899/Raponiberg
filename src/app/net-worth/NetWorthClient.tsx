"use client";

import { RechartsResponsive } from "@/components/charts/RechartsResponsive";
import { builtDerived, netWorthDerived, recordsDerived, stretchOf } from "@/lib/book/derived/netWorth";
import { cellKey, derivedTarget } from "@/lib/book/derived/types";
import { BlockedNote, BlockedValue } from "@/components/ledger/Blocked";
import { ApiSecretField } from "@/components/ledger/LedgerBits";
import { cachedResponse, useApi, type Api } from "@/components/ledger/useApi";
import { returnsDerived } from "@/lib/book/derived/returns";
import type { PortfolioReturns } from "@/lib/book/reports/portfolioReturns";
import { chartChrome, groupColor, groupRank, useChartPalette } from "@/components/shell/chartPalette";
import { compositeOf, type ProofTarget, type ProofRef } from "@/components/ui/proof/context";
import { ProofValue } from "@/components/ui/proof/ProofValue";
import { btn, Card, EmptyState, ErrorNote, Loading, NotFigure, PageBody, Segmented, StatCell, StatGrid, table, Tabs, useTabParam } from "@/components/ui/kit";
import { netWorthRecords, roundMark } from "@/lib/book/reports/records";
import { niceAxis } from "@/lib/chartSeries";
import { axisUsd, EM_DASH, formatPercentRatio, formatUsd, NA, usd0, usdDelta } from "@/lib/formatMoney";
import type { BlockerRef } from "@/lib/book/reports/blockerRef";
import { addDays } from "@/lib/dates/isoDate";
import type { NetWorthPeriodWithBlockers as NetWorthPeriod, NetWorthReport } from "@/lib/book/reports/netWorth";
import type { NetWorthChangesReport } from "@/lib/book/reports/netWorthChanges";
import type { RollforwardReport } from "@/lib/profile/rollforwards";
import Link from "next/link";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { AccountsTab } from "./AccountsTab";
import { ChangesTab } from "./ChangesTab";
import { Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { noFigure, unswept } from "@/lib/book/proof/clearance";
import { sumOf } from "@/lib/book/proof/compose";

const TABS = ["overview", "changes", "built", "returns", "accounts"] as const;
type Granularity = "month" | "quarter" | "year";

/** `YYYY-MM-DD` -> `m/d/yy` (anything else is returned as-is). */
function mdyy(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]!.slice(2)}` : ymd;
}

export function NetWorthClient({ requiresApiSecret }: { requiresApiSecret: boolean }) {
  const api = useApi(requiresApiSecret);
  const [tab, setTab] = useTabParam(TABS, "overview");
  const [granularity, setGranularity] = useState<Granularity>("quarter");
  const [monthly, setMonthly] = useState(() => cachedResponse<NetWorthReport>("/api/dashboard/net-worth?granularity=month"));
  const [report, setReport] = useState<NetWorthReport | null>(null);
  const [rolls, setRolls] = useState(() => cachedResponse<RollforwardReport>("/api/dashboard/net-worth/accounts"));
  const [changesGranularity, setChangesGranularity] = useState<Granularity>("month");
  const [changes, setChanges] = useState(() => cachedResponse<NetWorthChangesReport>("/api/dashboard/net-worth/changes?granularity=month"));
  const [monthChanges, setMonthChanges] = useState(() => cachedResponse<NetWorthChangesReport>("/api/dashboard/net-worth/changes?granularity=month"));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api.ready) return;
    api
      .call<NetWorthReport>("/api/dashboard/net-worth?granularity=month")
      .then(setMonthly)
      .catch((e: Error) => setError(e.message));
  }, [api]);
  useEffect(() => {
    if (!api.ready || tab !== "built") return;
    if (granularity === "month" && monthly) return; // already here: `built` below uses it
    api
      .call<NetWorthReport>(`/api/dashboard/net-worth?granularity=${granularity}`)
      .then(setReport)
      .catch((e: Error) => setError(e.message));
  }, [api, granularity, tab, monthly]);
  useEffect(() => {
    if (!api.ready || tab !== "changes" || changes?.granularity === changesGranularity) return;
    api
      .call<NetWorthChangesReport>(`/api/dashboard/net-worth/changes?granularity=${changesGranularity}`)
      .then(setChanges)
      .catch((e: Error) => setError(e.message));
  }, [api, tab, changes, changesGranularity]);
  useEffect(() => {
    if (!api.ready || tab !== "accounts" || rolls) return;
    api
      .call<RollforwardReport>("/api/dashboard/net-worth/accounts")
      .then(setRolls)
      .catch((e: Error) => setError(e.message));
  }, [api, tab, rolls]);
  // Records reads the months What changed lists, whatever that tab is set to.
  useEffect(() => {
    if (!api.ready || tab !== "overview" || monthChanges) return;
    api
      .call<NetWorthChangesReport>("/api/dashboard/net-worth/changes?granularity=month")
      .then(setMonthChanges)
      .catch((e: Error) => setError(e.message));
  }, [api, tab, monthChanges]);
  // The monthly view is the report already loaded for the overview; other views are fetched.
  const built = granularity === "month" && monthly ? monthly : report;

  return (
    <>
      <Tabs
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "changes", label: "What changed" },
          { id: "built", label: "How it was built" },
          { id: "returns", label: "Investment returns" },
          { id: "accounts", label: "Account roll-forwards" },
        ]}
        value={tab}
        onChange={setTab}
      />
      <PageBody>
        <ApiSecretField api={api} />
        {error && <ErrorNote>{error}</ErrorNote>}
        {!monthly ? (
          api.ready && !error && <Loading label="Valuing every account on the same month-ends…" />
        ) : monthly.periods.length === 0 || monthly.accounts.length === 0 ? (
          <EmptyState
            title="No committed statements yet"
            action={
              <Link href="/statements" className={btn.primary}>
                Import statements
              </Link>
            }
          />
        ) : tab === "overview" ? (
          <Overview r={monthly} changes={monthChanges} />
        ) : tab === "changes" ? (
          <ChangesTab r={changes} granularity={changesGranularity} setGranularity={setChangesGranularity} />
        ) : tab === "built" ? (
          <Built r={built?.granularity === granularity ? built : null} granularity={granularity} setGranularity={setGranularity} />
        ) : tab === "returns" ? (
          <Returns r={monthly} api={api} />
        ) : rolls ? (
          <AccountsTab r={rolls} />
        ) : (
          !error && <Loading label="Rolling every investment account forward, year by year…" />
        )}
      </PageBody>
    </>
  );
}

// ---------------------------------------------------------------------------

const uniq = (bs: BlockerRef[]) => [...new Map(bs.map((b) => [b.id, b])).values()];
/** Blockers touching one account (or the whole household). */
const forAccount = (bs: BlockerRef[], id: string) => bs.filter((b) => !b.accountId || b.accountId === id);
const shown = (v: string, bs: BlockerRef[]) => (bs.length ? <BlockedValue blockers={bs} /> : v);

/** The proof of a balance at the end of a day: the statement periods that set it (book/proof/netWorthProof). */
const balanceProof = (date: string, shownCents: number, x: { accountIds?: string[]; side?: "assets" | "debts" } = {}): ProofTarget => ({
  descriptor: { report: "net-worth", metric: "balance", date, ...x },
  shownCents,
});
/** The proof of the change over whole periods: opening + what moved = closing. A part of it (saved, markets) opens the whole chain, so it passes no shownCents. */
const changeProof = (granularity: Granularity, start: string, end: string, shownCents: number | null, accountIds?: string[]): ProofTarget => ({
  descriptor: { report: "net-worth", metric: "change", granularity, start, end, ...(accountIds ? { accountIds } : {}) },
  shownCents,
});
/** Withheld figures open no proof: the page shows why instead. */

/** The last twelve months' change and its sources, as the report adds them up (and Home shows them). */
function trailing(r: NetWorthReport) {
  const t = r.summary.trailing12;
  const blockers = t?.blockers ?? [];
  const ok = t && !blockers.length;
  const driver = (figure: "saving" | "markets", shownCents: number): ProofRef => (ok ? { descriptor: { report: "dashboard", figure, start: t.start, end: t.end }, shownCents } : unswept("the last twelve months aren't proven"));
  return {
    change: t?.changeCents ?? 0,
    changeProof: ok ? changeProof("month", t.start, t.end, t.changeCents) : unswept("the last twelve months aren't proven"),
    principal: t?.principalCents ?? 0,
    principalProof: driver("saving", t?.principalCents ?? 0),
    growth: t?.growthCents ?? 0,
    growthProof: driver("markets", t?.growthCents ?? 0),
    transit: t?.otherCents ?? 0,
    blockers,
  };
}

/** Row key suffix holding a group's true balance, for the tooltip. */
const RAW = "__raw";

const isDebt = (group: string) => group === "Credit cards";

/**
 * The height a group's band gets in the stacked chart, in dollars: debts at or below zero,
 * everything else at or above. Debts and assets stack separately (see the Areas' stackId),
 * so a month when cards net to a credit draws the card band as zero on the zero line. Under
 * one stack with stackOffset="sign", Recharts files a zero with the positives, which put the
 * card band's outline on top of the asset bands in those months: a thin line jumping up.
 * The tooltip still shows the true balance; the bold net-worth line is drawn separately.
 */
function bandValue(group: string, cents: number): number {
  return (isDebt(group) ? Math.min(0, cents) : Math.max(0, cents)) / 100;
}

/** The household's records (reports/records.ts): each month in it a figure with its own proof. */
function RecordsCard({ r, changes }: { r: NetWorthReport; changes: NetWorthChangesReport }) {
  const x = useMemo(() => netWorthRecords(r, changes.periods), [r, changes]);
  const derived = useMemo(() => recordsDerived(r, changes.periods), [r, changes]);
  if (!x) return null;
  const mark = (cents: number) => <NotFigure why="a round number, not a figure of yours">{roundMark(cents)}</NotFigure>;
  const at = (p: { end: string; cents: number }) => <ProofValue proof={balanceProof(p.end, p.cents)}>{usd0(p.cents)}</ProofValue>;
  const count = (figure: string, months: number) => <ProofValue proof={derivedTarget("net-worth", derived, figure)}>{months}</ProofValue>;
  const rows: { what: string; when: ReactNode; value: ReactNode; title?: string }[] = [
    { what: "Highest month-end", when: x.high.label, value: at(x.high) },
    ...(x.longestRise ? [{ what: "Longest run of rising months", when: `${x.longestRise.from.label} to ${x.longestRise.to.label}`, value: count("record-rise", x.longestRise.months), title: "Month-ends in a row above the one before." }] : []),
    { what: "Rising run under way", when: x.currentRise ? `since ${x.currentRise.from.label}` : "", value: x.currentRise ? count("record-rise-now", x.currentRise.months) : EM_DASH },
    ...(x.bestSaved ? [{ what: "Most saved in a month", when: x.bestSaved.label, value: <ProofValue proof={{ descriptor: x.bestSaved.proofs.saved, shownCents: x.bestSaved.savedCents }}>{usd0(x.bestSaved.savedCents)}</ProofValue> }] : []),
    ...(x.bestMarkets ? [{ what: "Best month for markets", when: x.bestMarkets.label, value: <ProofValue proof={{ descriptor: x.bestMarkets.proofs.markets, shownCents: x.bestMarkets.marketsCents }}>{usd0(x.bestMarkets.marketsCents)}</ProofValue> }] : []),
    ...(x.passed
      ? [
          {
            what: "Last milestone passed",
            when: (
              <>
                {mark(x.passed.markCents)}
                {x.passed.at ? `, ${x.passed.at.label}` : ", before the first proven month"}
              </>
            ),
            value: x.passed.at ? at(x.passed.at) : NA,
          },
        ]
      : []),
    ...(x.next
      ? [
          {
            what: "Next milestone",
            when: mark(x.next.markCents),
            value: (
              <>
                <ProofValue proof={derivedTarget("net-worth", derived, "record-next")}>{usd0(x.next.gapCents)}</ProofValue> to go
              </>
            ),
          },
        ]
      : []),
  ];
  return (
    <Card title="Records" subtitle="From the unbroken run of proven months.">
      <div className={table.wrap}>
        <table className={table.table}>
          <tbody>
            {rows.map((row) => (
              <tr key={row.what} className={table.trHover}>
                <td className={table.td} title={row.title}>
                  {row.what}
                </td>
                <td className={`${table.td} text-muted`}>{row.when}</td>
                <td className={`${table.tdR} font-medium`}>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Overview({ r, changes }: { r: NetWorthReport; changes: NetWorthChangesReport | null }) {
  const chart = useChartPalette();
  const ui = chartChrome(chart);
  const [span, setSpan] = useState<"24" | "all">("all");
  const groups = useMemo(() => [...new Set(r.periods.flatMap((p) => p.byGroup.map((g) => g.group)))].sort((a, b) => groupRank(a) - groupRank(b)), [r]);
  const periods = span === "all" ? r.periods : r.periods.slice(-24);
  // A month-end that can't be proven is left out of the chart (a gap), not drawn.
  const rows = periods.map((p) => {
    const row: Record<string, number | string | null> = { label: p.label, total: null };
    if (p.blockers.length) return row;
    row.total = p.household.closingCents / 100;
    for (const g of p.byGroup) {
      row[g.group] = bandValue(g.group, g.closingCents);
      row[`${g.group}${RAW}`] = g.closingCents / 100;
    }
    return row;
  });
  // A point's proof: the month-end's net worth, or its group's accounts' balances added up.
  const groupOf = new Map(r.accounts.map((a) => [a.id, a.group]));
  const monthEndProof = (row: Record<string, unknown>, key: string): ProofRef => {
    const p = periods.find((x) => x.label === row.label);
    if (!p || p.blockers.length) return noFigure("a month-end that can't be proven");
    if (key === "total") return balanceProof(p.end, p.household.closingCents);
    const accounts = p.byAccount.filter((a) => groupOf.get(a.accountId) === key);
    return sumOf(accounts.map((a) => balanceProof(p.end, a.closingCents, { accountIds: [a.accountId] })), accounts.reduce((t, a) => t + a.closingCents, 0));
  };
  const cur = r.current.blockers;
  const flagged = periods.filter((p) => p.household.quality === "INTERPOLATED" || p.household.quality === "STALE");
  // The axis spans the stacks as drawn and the net worth line, from zero, on round ticks.
  const stack = (row: (typeof rows)[number], debts: boolean) => groups.filter((g) => isDebt(g) === debts).reduce((s, g) => s + Number(row[g] ?? 0), 0);
  const axis = niceAxis([0, ...rows.flatMap((row) => [stack(row, true), stack(row, false), row.total as number | null])], 6);
  const { assetsCents: assets, debtsCents: debts } = r.summary;
  const t12 = trailing(r);
  const mergeLabel = periods.find((p) => p.start <= r.mergeDate && r.mergeDate <= p.end)?.label;
  const byGroup = useMemo(() => {
    const m = new Map<(typeof groups)[number], NetWorthReport["accounts"]>();
    for (const a of [...r.accounts].sort((x, y) => Number(x.closed) - Number(y.closed) || y.currentCents - x.currentCents)) {
      m.set(a.group, [...(m.get(a.group) ?? []), a]);
    }
    return [...m].sort((a, b) => groups.indexOf(a[0]) - groups.indexOf(b[0]));
  }, [r, groups]);

  return (
    <>
      <BlockedNote what={`net worth as of ${mdyy(r.current.asOf)}`} blockers={cur} />
      <StatGrid cols={6}>
        <StatCell
          label="Net worth"
          value={shown(usd0(r.current.totalCents), cur)}
          proof={balanceProof(r.current.asOf, r.current.totalCents)} blockers={cur} quality={r.current.quality}
          sub={
            <>
              as of {mdyy(r.current.asOf)}
            </>
          }
        />
        <StatCell label="Assets" value={shown(usd0(assets), cur)} proof={balanceProof(r.current.asOf, assets, { side: "assets" })} blockers={cur} />
        <StatCell label="Debts" value={shown(usd0(debts), cur)} proof={balanceProof(r.current.asOf, debts, { side: "debts" })} blockers={cur} tone={!cur.length && debts < 0 ? "neg" : "neutral"} />
        <StatCell
          label="Last 12 months"
          value={shown(usdDelta(t12.change), t12.blockers)}
          proof={t12.changeProof}
          tone={t12.blockers.length ? "neutral" : t12.change >= 0 ? "pos" : "neg"}
          sub={t12.blockers.length ? undefined : t12.transit ? `incl. ${usd0(t12.transit)} in transit` : "change"}
        />
        <StatCell label="…from saving" value={shown(usdDelta(t12.principal), t12.blockers)} proof={t12.principalProof} sub="saved & contributed" />
        <StatCell label="…from markets" value={shown(usdDelta(t12.growth), t12.blockers)} proof={t12.growthProof} sub="growth, net of fees" />
      </StatGrid>

      <Card
        title="Net worth by month-end"
        subtitle={`Stacked by account type, debts below zero. Every account is valued on the same calendar month-ends: exact for bank and card accounts, spread evenly inside investment statements. Proven through ${mdyy(r.provenThrough)}; month-ends that can't be proven are left blank (see Statements › Issues).`}
        actions={
          <Segmented view
            size="xs"
            options={[
              { value: "24", label: "24 months" },
              { value: "all", label: "All" },
            ]}
            value={span}
            onChange={setSpan}
          />
        }
      >
        <div className="h-[380px] w-full min-w-0">
          <RechartsResponsive tableTitle="Net worth by month-end, by account type" cellProof={monthEndProof}>
            <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...ui.grid} />
              <XAxis dataKey="label" {...ui.xAxis} minTickGap={28} />
              <YAxis {...ui.yAxis} tickFormatter={axisUsd} domain={axis?.domain ?? ["auto", "auto"]} ticks={axis?.ticks} />
              <Tooltip
                {...ui.tooltip}
                formatter={(v, name, item) => [
                  formatUsd(Math.round(Number(name === "total" ? v : (item.payload?.[`${String(name)}${RAW}`] ?? v)))),
                  name === "total" ? "Net worth" : String(name),
                ]}
              />
              <Legend {...ui.legend} formatter={(n) => (n === "total" ? "Net worth" : n)} />
              {flagged.map((p) => (
                <ReferenceArea key={p.start} x1={p.label} x2={p.label} fill={chart.neutral} fillOpacity={0.18} strokeOpacity={0} />
              ))}
              {mergeLabel && (
                <ReferenceLine x={mergeLabel} stroke={chart.axis} strokeDasharray="4 3" label={{ value: "Finances merged", fill: chart.legend, fontSize: 11, position: "insideTopLeft" }} />
              )}
              {groups.map((g) => (
                <Area key={g} type="linear" dataKey={g} stackId={isDebt(g) ? "debts" : "assets"} stroke={groupColor(chart, g)} fill={groupColor(chart, g)} fillOpacity={0.55} strokeWidth={1} isAnimationActive={false} />
              ))}
              <Line type="linear" dataKey="total" stroke={chart.lineBalance} strokeWidth={2} dot={false} isAnimationActive={false} />
            </ComposedChart>
          </RechartsResponsive>
        </div>
      </Card>

      {changes && <RecordsCard r={r} changes={changes} />}

      <Card title="Accounts">
        <div className={table.wrap}>
          <table className={`${table.table} min-w-[40rem]`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Account</th>
                <th className={table.th}>On file</th>
                <th className={table.thR}>Balance as of {mdyy(r.current.asOf)}</th>
                <th className={table.thR}>Share</th>
              </tr>
            </thead>
            {byGroup.map(([g, list]) => {
              const group = r.summary.groups.find((x) => x.group === g);
              const sub = group?.cents ?? 0;
              const subBlockers = uniq(list.flatMap((a) => forAccount(cur, a.id)));
              return (
                <tbody key={g}>
                  <tr className="border-t border-line-strong bg-surface-2">
                    <td className={`${table.td} font-semibold`} colSpan={2}>
                      <span className="mr-2 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: groupColor(chart, g) }} aria-hidden />
                      {g}
                    </td>
                    <td className={`${table.tdR} font-semibold ${sub < 0 ? "text-neg" : ""}`}>{subBlockers.length ? shown(usd0(sub), subBlockers) : <ProofValue proof={balanceProof(r.current.asOf, sub, { accountIds: group?.accountIds ?? list.map((a) => a.id) })}>{usd0(sub)}</ProofValue>}</td>
                    <td className={`${table.tdR} text-muted`}>
                      {!cur.length && sub > 0 ? <ProofValue proof={compositeOf("share", [balanceProof(r.current.asOf, sub, { accountIds: group?.accountIds ?? list.map((a) => a.id) }), balanceProof(r.current.asOf, assets, { side: "assets" })], { ratio: sub / assets })}>{formatPercentRatio(sub / assets, 0)}</ProofValue> : ""}
                    </td>
                  </tr>
                  {list.map((a) => (
                    <tr key={a.id} className={`${table.trHover} ${a.closed ? "opacity-55" : ""}`}>
                      <td className={`${table.td} pl-6`}>
                        {a.isInvestment ? (
                          a.name
                        ) : (
                          <Link href={`/statements?tab=transactions&accountId=${a.id}`} className="hover:text-accent hover:underline">
                            {a.name}
                          </Link>
                        )}
                      </td>
                      <td className={`${table.td} num whitespace-nowrap text-xs text-muted`}>
                        {a.firstDay} → {a.closed ? `${a.lastDay} (closed)` : a.lastDay}
                      </td>
                      <td className={table.tdR}>
                        {forAccount(cur, a.id).length ? (
                          <BlockedValue blockers={forAccount(cur, a.id)} />
                        ) : (
                          <>
                            <ProofValue proof={balanceProof(r.current.asOf, a.currentCents, { accountIds: [a.id] })} quality={a.currentQuality}>{usd0(a.currentCents)}</ProofValue>
                          </>
                        )}
                      </td>
                      <td className={`${table.tdR} text-xs text-faint`}>
                        {!cur.length && a.currentCents > 0 ? <ProofValue proof={compositeOf("share", [balanceProof(r.current.asOf, a.currentCents, { accountIds: [a.id] }), balanceProof(r.current.asOf, assets, { side: "assets" })], { ratio: a.currentCents / assets })}>{formatPercentRatio(a.currentCents / assets, 1)}</ProofValue> : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------

function Built({ r, granularity, setGranularity }: { r: NetWorthReport | null; granularity: Granularity; setGranularity: (g: Granularity) => void }) {
  const chart = useChartPalette();
  const ui = chartChrome(chart);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const names = useMemo(() => new Map(r?.accounts.map((a) => [a.id, a.name]) ?? []), [r]);
  const run = useMemo(() => (r?.proven.from ? r.periods.filter((p) => p.start >= r.proven.from!) : []), [r]);
  // Blockers on periods before the proven stretch withhold only that older history.
  const olderBlockers = useMemo(() => uniq(r?.periods.filter((p) => !run.includes(p)).flatMap((p) => p.blockers) ?? []), [r, run]);
  const cumulative = useMemo(() => {
    // Running totals carry every earlier period, so they start where the proven stretch
    // does, on top of the net worth already on hand then.
    const start = (run[0]?.household.openingCents ?? 0) / 100;
    const rows: { label: string; at: number; start: number; principal: number; growth: number }[] = [];
    let principal = 0;
    let growth = 0;
    for (const p of run) {
      const h = p.household;
      principal += h.principalCents + h.newlyTrackedCents + h.transferResidualCents + h.unexplainedCents;
      growth += h.growthNetOfFeesCents;
      rows.push({ label: p.label, at: rows.length, start, principal: principal / 100, growth: growth / 100 });
    }
    return rows;
  }, [run]);

  const control = (
    <Segmented view
      options={[
        { value: "month", label: "Month" },
        { value: "quarter", label: "Quarter" },
        { value: "year", label: "Year" },
      ]}
      value={granularity}
      onChange={setGranularity}
    />
  );
  if (!r) return <Loading />;
  // Every cell beyond the balances is the period's own figure (derived/netWorth.ts builtDerived).
  const built = builtDerived(r);
  const cell = (row: string, col: string, text: ReactNode) => <ProofValue proof={derivedTarget("net-worth", built, "built", cellKey(r.granularity, row, col))}>{text}</ProofValue>;
  const cols = ["Opening", "Income", "Spending", "Other money in/out", "401(k) via payroll", "Net principal", "Growth (net of fees)", "In transit", "Closing", "Return"];
  const last = cumulative.at(-1);
  const since = run[0]?.label;
  // Evenly spaced labels counted back from the latest period, so the axis never skips one unevenly.
  const xTicks = (() => {
    const step = Math.max(1, Math.ceil(cumulative.length / 8));
    return cumulative.filter((_, i) => (cumulative.length - 1 - i) % step === 0).map((row) => row.label);
  })();
  // A point's proof: what was on hand at the start, or each period's own principal (and in transit) or growth since, added up.
  const builtCell = (row: string) => derivedTarget("net-worth", built, "built", cellKey(r.granularity, row, "household"));
  const sinceProof = (row: Record<string, unknown>, key: string): ProofRef => {
    if (key === "start") return builtCell("since:start");
    const upTo = run.slice(0, (row.at as number) + 1);
    if (key === "growth") return sumOf(upTo.map((p) => builtCell(`${p.start}:growth`)), upTo.reduce((t, p) => t + p.household.growthNetOfFeesCents, 0));
    const h = (p: NetWorthPeriod) => p.household;
    return sumOf(
      upTo.flatMap((p) => [builtCell(`${p.start}:principal`), builtCell(`${p.start}:transit`)]),
      upTo.reduce((t, p) => t + h(p).principalCents + h(p).newlyTrackedCents + h(p).transferResidualCents + h(p).unexplainedCents, 0),
    );
  };
  const seriesName = (n: unknown) => (n === "start" ? `On hand at start of ${since}` : n === "principal" ? "Saved since" : "Growth since");

  return (
    <>
      <Card
        title="Saved vs earned"
        subtitle={`Net worth already on hand${since ? ` at the start of ${since}` : ""}, plus cumulative principal since — everything saved or contributed: income minus spending, partner and untracked money, payroll and employer retirement contributions, plus balances already in accounts when they first appear — versus cumulative market growth after fees. Accumulated over the latest unbroken run of proven periods.`}
        actions={control}
      >
        <BlockedNote what={run.length ? `periods before ${since}, so totals accumulate from there` : "cumulative principal and growth"} blockers={olderBlockers} limit={3} />
        {last && (
          <div className="mb-3 flex flex-wrap gap-6 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: chart.neutral }} /> {seriesName("start")} <span className="num font-semibold text-fg">{cell("since:start", "household", formatUsd(Math.round(last.start)))}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: chart.principal }} /> Saved since <span className="num font-semibold text-fg">{cell("since:principal", "household", formatUsd(Math.round(last.principal)))}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: chart.growth }} /> Growth since <span className="num font-semibold text-fg">{cell("since:growth", "household", formatUsd(Math.round(last.growth)))}</span>
            </span>
          </div>
        )}
        <div className="h-[300px] w-full min-w-0">
          <RechartsResponsive tableTitle="Saved vs earned, period by period" cellProof={sinceProof}>
            {/* The latest label always sits on the right edge (ticks count back from it), so leave room for half of it. */}
            <ComposedChart data={cumulative} margin={{ top: 8, right: 28, left: 0, bottom: 0 }}>
              <CartesianGrid {...ui.grid} />
              <XAxis dataKey="label" {...ui.xAxis} interval={0} ticks={xTicks} />
              <YAxis {...ui.yAxis} tickFormatter={axisUsd} />
              {/* Stacked areas hand the tooltip a [low, high] pair, so read the plain value off the row. */}
              <Tooltip
                {...ui.tooltip}
                formatter={(v, n, item) => {
                  const own = (item?.payload as Record<string, number> | undefined)?.[String(n)];
                  return [formatUsd(Math.round(Number(own ?? v))), seriesName(n)];
                }}
              />
              <Area type="linear" dataKey="start" stackId="c" stroke={chart.neutral} fill={chart.neutral} fillOpacity={0.3} isAnimationActive={false} />
              <Area type="linear" dataKey="principal" stackId="c" stroke={chart.principal} fill={chart.principal} fillOpacity={0.45} isAnimationActive={false} />
              <Area type="linear" dataKey="growth" stackId="c" stroke={chart.growth} fill={chart.growth} fillOpacity={0.45} isAnimationActive={false} />
            </ComposedChart>
          </RechartsResponsive>
        </div>
      </Card>
      <Card
        title="Opening + net principal + growth = closing"
        subtitle={
          <>
            Each row ties exactly. Money moved between your own accounts nets to zero; what&apos;s left under “in transit” is money mid-move across a
            period boundary or a confirmed transfer cost. Periods that can&apos;t be proven say why. Click a row for each account.
          </>
        }
      >
        <div className={table.wrap}>
          <table className={`${table.table} min-w-[64rem] text-xs`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Period</th>
                {cols.map((c) => (
                  <th key={c} className={table.thR}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...r.periods].reverse().map((p) => {
                const h = p.household;
                const isOpen = openRow === p.start;
                if (p.blockers.length)
                  return (
                    <tr key={p.start} className={table.tr}>
                      <td className={`${table.td} whitespace-nowrap font-medium`}>{p.label}</td>
                      <td className={table.tdR} colSpan={cols.length}>
                        <BlockedValue blockers={p.blockers} /> <span className="text-xs text-muted">— {p.blockers[0]!.title}{p.blockers.length > 1 ? ` (+${p.blockers.length - 1} more)` : ""}</span>
                      </td>
                    </tr>
                  );
                return (
                  <Fragment key={p.start}>
                    <tr className={`${table.trHover} cursor-pointer ${isOpen ? "bg-surface-2" : ""}`} onClick={() => setOpenRow(isOpen ? null : p.start)}>
                      <td className={`${table.td} whitespace-nowrap font-medium`}>
                        <span className="text-faint" data-audit-drill={p.label}>{isOpen ? "▾" : "▸"}</span>{" "}
                        <ProofValue proof={changeProof(granularity, p.start, p.end, h.closingCents - h.openingCents)} drawn="words">{p.label}</ProofValue>
                      </td>
                      <td className={table.tdR}>
                        <ProofValue proof={balanceProof(addDays(p.start, -1), h.openingCents)}>{usd0(h.openingCents)}</ProofValue>
                      </td>
                      <td className={table.tdR}>{cell(`${p.start}:income`, "household", usd0(h.incomeCents))}</td>
                      <td className={table.tdR}>{cell(`${p.start}:spending`, "household", usd0(h.spendingCents))}</td>
                      <td className={table.tdR} title={h.newlyTrackedCents ? `Includes ${usd0(h.newlyTrackedCents)} already in accounts first on file this period` : undefined}>
                        {cell(`${p.start}:other`, "household", usd0(h.externalCents + h.newlyTrackedCents))}
                      </td>
                      <td className={table.tdR} title={`Employee ${usd0(h.retirementEmployeeCents)} · employer ${usd0(h.retirementEmployerCents)}`}>
                        {cell(`${p.start}:retirement`, "household", usd0(h.retirementEmployeeCents + h.retirementEmployerCents))}
                      </td>
                      <td className={`${table.tdR} font-medium`}>
                        {cell(`${p.start}:principal`, "household", usd0(h.principalCents + h.newlyTrackedCents))}
                      </td>
                      <td className={`${table.tdR} font-medium ${h.growthNetOfFeesCents < 0 ? "text-neg" : ""}`} title={`Fees ${usd0(h.feesCents)}`}>
                        {cell(`${p.start}:growth`, "household", usd0(h.growthNetOfFeesCents))}
                      </td>
                      <td className={`${table.tdR} text-muted`}>{cell(`${p.start}:transit`, "household", usd0(h.transferResidualCents + h.unexplainedCents))}</td>
                      <td className={`${table.tdR} font-semibold`}>
                        <ProofValue proof={balanceProof(p.end, h.closingCents)} quality={h.closingQuality}>{usd0(h.closingCents)}</ProofValue>
                      </td>
                      <td className={table.tdR}>{h.portfolioReturn == null ? NA : cell(`${p.start}:return`, "household", formatPercentRatio(h.portfolioReturn, 1))}</td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={cols.length + 1} className="bg-surface-2 px-3 pb-3 pt-1">
                          <table className={`${table.table} rounded border border-line bg-surface text-xs`}>
                            <thead className={table.head}>
                              <tr>
                                <th className={table.th}>Account</th>
                                <th className={table.thR}>Opening</th>
                                <th className={table.thR}>Money in/out (incl. transfers)</th>
                                <th className={table.thR}>Growth (net of fees)</th>
                                <th className={table.thR}>Fees</th>
                                <th className={table.thR}>Unexplained</th>
                                <th className={table.thR}>Closing</th>
                                <th className={table.thR}>Return</th>
                              </tr>
                            </thead>
                            <tbody>
                              {p.byAccount.map((a) => (
                                <tr key={a.accountId} className={table.tr}>
                                  <td className={table.td}>
                                    {names.get(a.accountId)}
                                  </td>
                                  <td className={table.tdR}>
                                    {a.newlyTrackedCents ? <span title="Balance already in the account when its first statement on file begins">{cell(`${p.start}:first-on-file`, a.accountId, usd0(a.newlyTrackedCents))} (first on file)</span> : <ProofValue proof={balanceProof(addDays(p.start, -1), a.openingCents, { accountIds: [a.accountId] })}>{usd0(a.openingCents)}</ProofValue>}
                                  </td>
                                  <td className={table.tdR}>
                                    {cell(`${p.start}:contributions`, a.accountId, usd0(a.contributionsCents))}
                                  </td>
                                  <td className={table.tdR}>
                                    {cell(`${p.start}:growth`, a.accountId, usd0(a.growthNetOfFeesCents))}
                                  </td>
                                  <td className={`${table.tdR} text-muted`}>{cell(`${p.start}:fees`, a.accountId, usd0(a.feesCents))}</td>
                                  <td className={`${table.tdR} text-muted`}>{cell(`${p.start}:unexplained`, a.accountId, usd0(a.unexplainedCents))}</td>
                                  <td className={`${table.tdR} font-medium`}>
                                    <ProofValue proof={balanceProof(p.end, a.closingCents, { accountIds: [a.accountId] })} quality={a.closingQuality}>{usd0(a.closingCents)}</ProofValue>
                                  </td>
                                  <td className={table.tdR}>{a.returnRatio == null ? NA : cell(`${p.start}:return`, a.accountId, formatPercentRatio(a.returnRatio, 1))}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------

function Returns({ r, api }: { r: NetWorthReport; api: Api }) {
  const chart = useChartPalette();
  const ui = chartChrome(chart);
  const names = new Map(r.accounts.map((a) => [a.id, a]));
  const investmentIds = new Set(r.accounts.filter((a) => a.isInvestment).map((a) => a.id));
  // Only blockers on investment accounts (or the whole household) touch returns.
  const blockersOf = (x: NetWorthPeriod) => x.blockers.filter((b) => !b.accountId || investmentIds.has(b.accountId));
  // Chained returns compound every period, so they run over the latest unbroken proven stretch.
  const p = r.proven.returns.portfolio;
  const older = uniq(r.periods.filter((x) => !p || x.start < p.from).flatMap(blockersOf));
  const bars = r.periods.filter((x) => x.household.portfolioReturn != null && !blockersOf(x).length).map((x) => ({ start: x.start, label: x.label, r: x.household.portfolioReturn! * 100 }));
  // Each bar is its period's own return (derived/netWorth.ts builtDerived), drawn as a percent.
  const built = builtDerived(r);
  const returnProof = (row: Record<string, unknown>) => derivedTarget("net-worth", built, "built", cellKey(r.granularity, `${row.start as string}:return`, "household"));
  const fromLabel = p && r.periods.find((x) => x.start === p.from)?.label;
  const derived = netWorthDerived(r);
  return (
    <>
      <BlockedNote what={p ? `returns before ${fromLabel}, so they're chained from there` : "chained returns"} blockers={older} limit={3} />
      <StatGrid cols={3}>
        <StatCell proof={derivedTarget("net-worth", derived, "return-total")} label={p ? `Since ${fromLabel}` : "Cumulative"} value={p ? formatPercentRatio(p.total, 1) : NA} sub="cumulative, time-weighted" tone={p && p.total < 0 ? "neg" : "neutral"} />
        <StatCell proof={derivedTarget("net-worth", derived, "return-annualized")} label="Annualized" value={p?.annualized == null ? NA : formatPercentRatio(p.annualized, 2)} sub="per year (shown after a full year)" />
        <StatCell proof={derivedTarget("net-worth", derived, "accounts-measured")} label="Accounts measured" value={String(r.proven.returns.byAccount.length)} sub="brokerage, IRAs, 401(k)s, 529, HSA" />
      </StatGrid>
      <Card
        title="Monthly portfolio return"
        subtitle={
          <>
            Time-weighted: each month&apos;s Modified Dietz return (market change net of fees over average invested capital, so deposits and transfers don&apos;t count as performance), chained together. Months with under{" "}
            <NotFigure why="the rule's threshold: below it a return is mostly rounding">$1,000</NotFigure> invested are left out.
          </>
        }
      >
        <div className="h-[260px] w-full min-w-0">
          <RechartsResponsive tableTitle="Monthly portfolio return" cellProof={returnProof}>
            <BarChart data={bars} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...ui.grid} />
              <XAxis dataKey="label" {...ui.xAxis} minTickGap={24} />
              <YAxis {...ui.yAxis} width={44} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
              <Tooltip {...ui.tooltip} formatter={(v) => [`${Number(v).toFixed(2)}%`, "Portfolio return"]} />
              <ReferenceLine y={0} stroke={chart.axisLine} />
              <Bar dataKey="r" radius={[2, 2, 0, 0]} maxBarSize={18} isAnimationActive={false}>
                {bars.map((b, i) => (
                  <Cell key={i} fill={b.r >= 0 ? chart.series[0] : chart.debt} />
                ))}
              </Bar>
            </BarChart>
          </RechartsResponsive>
        </div>
      </Card>
      <BenchmarkCard api={api} />
      <StretchCard r={r} derived={derived} />
      <Card
        title="By account"
        subtitle={
          <>
            Year-by-year roll-forwards for each account are on the{" "}
            <Link href="/net-worth?tab=accounts" className={btn.link}>
              Account roll-forwards
            </Link>{" "}
            tab.
          </>
        }
      >
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Account</th>
                <th className={table.th}>Measured</th>
                <th className={table.thR}>Cumulative</th>
                <th className={table.thR}>Annualized</th>
              </tr>
            </thead>
            <tbody>
              {[...r.proven.returns.byAccount]
                .sort((a, b) => (b.annualized ?? b.total) - (a.annualized ?? a.total))
                .map((x) => {
                  const a = names.get(x.accountId);
                  return (
                    <tr key={x.accountId} className={table.trHover}>
                      <td className={table.td}>{a?.name}</td>
                      <td className={`${table.td} num text-xs text-muted`} title={x.limited ? "Earlier periods for this account can't be proven (see Statements › Issues)" : undefined}>
                        {x.from} → {a?.lastDay}
                        {x.limited && <span className="ml-1 text-warn">(earlier history unproven)</span>}
                      </td>
                      <td className={`${table.tdR} ${x.total < 0 ? "text-neg" : ""}`}>
                        <ProofValue proof={derivedTarget("net-worth", derived, "account-return", x.accountId)}>{formatPercentRatio(x.total, 1)}</ProofValue>
                      </td>
                      <td className={table.tdR}>{x.annualized == null ? NA : <ProofValue proof={derivedTarget("net-worth", derived, "account-return-annualized", x.accountId)}>{formatPercentRatio(x.annualized, 2)}</ProofValue>}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/**
 * Investment returns › falls and where the growth came from (derived/netWorth.ts stretchOf):
 * over the portfolio's proven stretch, the deepest fall from a high and the distance below
 * the high now (time-weighted), each account's growth net of fees with its share, and the fees.
 */
function StretchCard({ r, derived }: { r: NetWorthReport; derived: ReturnType<typeof netWorthDerived> }) {
  const s = useMemo(() => stretchOf(r), [r]);
  if (!s.from || !s.drawdown) return null;
  const names = new Map(r.accounts.map((a) => [a.id, a.name]));
  const d = s.drawdown;
  const total = s.growthCents;
  const growthRef = (id: string) => derivedTarget("net-worth", derived, "growth-since", id);
  const totalRef = sumOf(s.growth.map((g) => growthRef(g.accountId)), total);
  return (
    <Card title={`Falls and growth since ${s.from}`} subtitle="Over the stretch the portfolio return chains: the deepest fall from a high and how far below its high it is now (time-weighted, so money in and out moves neither), and the growth each account added, net of fees.">
      <StatGrid cols={4}>
        <StatCell proof={d.max ? derivedTarget("net-worth", derived, "drawdown-max") : noFigure("no fall from a high yet")} label="Deepest fall" value={d.max ? formatPercentRatio(d.max.ratio, 1) : "—"} sub={d.max ? `${d.max.peak ?? "the start"} → ${d.max.trough}` : "it hasn't fallen from a high"} tone={d.max ? "neg" : "neutral"} />
        <StatCell proof={derivedTarget("net-worth", derived, "drawdown-now")} label="Below the high now" value={d.now.ratio ? formatPercentRatio(d.now.ratio, 1) : "—"} sub={d.now.ratio ? `high: ${d.now.peak ?? "the start"}` : "at a high"} />
        <StatCell proof={totalRef} label="Growth, net of fees" value={usd0(total)} sub={`${s.growth.length} accounts`} tone={total < 0 ? "neg" : "neutral"} />
        <StatCell proof={derivedTarget("net-worth", derived, "fees-since")} label="Fees taken" value={s.feesCents ? usd0(s.feesCents) : "—"} sub="advisory, plan and fund fees on statements" />
      </StatGrid>
      {s.growth.length > 1 && (
        <div className={`${table.wrap} mt-3`}>
          <table className={`${table.table} min-w-[28rem]`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Account</th>
                <th className={table.thR}>Growth, net of fees</th>
                <th className={table.thR}>Of the growth</th>
              </tr>
            </thead>
            <tbody>
              {s.growth.map((g) => (
                <tr key={g.accountId} className={table.tr}>
                  <td className={table.td}>{names.get(g.accountId)}</td>
                  <td className={`${table.tdR} ${g.cents < 0 ? "text-neg" : ""}`}>
                    <ProofValue proof={growthRef(g.accountId)}>{usd0(g.cents)}</ProofValue>
                  </td>
                  <td className={table.tdR}>{total ? <ProofValue proof={compositeOf("share", [growthRef(g.accountId), totalRef], { ratio: g.cents / total })}>{formatPercentRatio(g.cents / total, 0)}</ProofValue> : NA}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/**
 * Investment returns › against the S&P 500: the Returns tab's own comparison (one benchmark
 * engine, reports/portfolioReturns.ts and sp500Benchmark.ts), summed up: the portfolio and the
 * S&P 500 chained over the same quarters, each the very figure Investments › Returns proves.
 * Descriptive, not advice.
 */
function BenchmarkCard({ api }: { api: Api }) {
  const [ret, setRet] = useState(() => cachedResponse<PortfolioReturns>("/api/dashboard/net-worth/returns"));
  useEffect(() => {
    if (!api.ready) return;
    api.call<PortfolioReturns>("/api/dashboard/net-worth/returns").then(setRet).catch(() => {});
  }, [api]);
  const d = useMemo(() => (ret ? returnsDerived(ret) : []), [ret]);
  const w = ret?.window;
  const last = w?.points.at(-1);
  if (!w || !last) return null;
  const mine = derivedTarget("investments", d, "ret-since", "portfolio");
  const theirs = derivedTarget("investments", d, "ret-since", "sp500");
  const gap = last.portfolioCum - last.sp500Cum;
  return (
    <Card
      title="Against the S&P 500"
      subtitle={
        <>
          The S&amp;P 500 chained quarter by quarter from your own statements (an index return a plan statement prints, an S&amp;P 500 fund&apos;s prices and dividends), {w.fromLabel} through {w.toLabel}, against your portfolio&apos;s time-weighted return over the same quarters. Every quarter is on{" "}
          <Link href="/investments?tab=returns" className={btn.link}>
            Investments › Returns
          </Link>
          .
        </>
      }
    >
      <StatGrid cols={3}>
        <StatCell proof={mine} label="Your portfolio" value={formatPercentRatio(last.portfolioCum, 1)} sub={`${w.points.length} quarters chained`} tone={last.portfolioCum < 0 ? "neg" : "neutral"} />
        <StatCell proof={theirs} label="S&P 500" value={formatPercentRatio(last.sp500Cum, 1)} sub="dividends in" />
        <StatCell proof={compositeOf("diff", gap >= 0 ? [mine, theirs] : [theirs, mine], { ratio: Math.abs(gap) })} label={gap >= 0 ? "Ahead by" : "Behind by"} value={formatPercentRatio(Math.abs(gap), 1)} sub="percentage points" tone={gap >= 0 ? "pos" : "neg"} />
      </StatGrid>
    </Card>
  );
}
