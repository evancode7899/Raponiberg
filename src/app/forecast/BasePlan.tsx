"use client";

import { WhatIf } from "@/components/ui/kit";
import type { Forecast, ForecastPlan } from "@/lib/forecast/forecast";
import type { OutlookSeeds, ResolvedPerson } from "@/lib/profile/basePay";
import { runScenario, type ScenarioRun } from "@/lib/scenarios/engine";
import { personChange, type BuyHome, type PersonChange, type Scenario, type ScenarioModel } from "@/lib/scenarios/types";
import { taxYearParams } from "@/lib/tax/params";
import { useMemo, useState } from "react";
import { addMonths, Editor, ModelEditor } from "./Editor";
import { Dollars, money, monthLabel, tiny } from "./planUi";

/**
 * The base case: the plan the forecast runs on, and so every page that looks ahead (FIRE,
 * Goals, Home budget, Taxes). Three views of one plan: what happens when (the timeline, read
 * first), pay year by year (type a year's salary or bonus; blank keeps the plan's), and the
 * life events themselves (children, a partner stopping, a home, one-offs). Typed
 * assumptions, not proven figures: the region is a what-if; the forecast it drives is proven
 * from it below.
 */
export function BasePlan({
  plan,
  onChange,
  drivers,
  seeds,
  people,
  facts,
  buy,
}: {
  plan: { base: Scenario; model: ScenarioModel };
  onChange: (p: { base: Scenario; model: ScenarioModel }) => void;
  /** The forecast on the drivers alone, which the base case is laid on. */
  drivers: Omit<Forecast, "drivers" | "basePlan">;
  seeds: OutlookSeeds;
  people: ResolvedPerson[];
  facts: ForecastPlan["facts"];
  buy: Omit<BuyHome, "at">;
}) {
  const firstKey = addMonths(drivers.startKey, 1);
  const run = useMemo(
    () => runScenario({ forecast: { ...drivers, drivers: null, basePlan: null }, seeds, facts, model: plan.model, params: taxYearParams(seeds.taxYear) }, plan.base),
    [drivers, seeds, facts, plan.model, plan.base],
  );
  const setBase = (base: Scenario) => onChange({ ...plan, base });
  const [tab, setTab] = useState<"years" | "events" | "model">("years");

  return (
    <section aria-label="Base case" className="rounded-lg border border-line bg-surface shadow-[var(--shadow)]">
      <div className="flex flex-wrap items-baseline gap-2 border-b border-line px-3 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Base case</span>
        <span className="truncate text-[11px] text-faint">your plan from {monthLabel(firstKey)}: every page that looks ahead runs on it</span>
        <span className="ml-auto inline-flex rounded border border-line-strong p-0.5" role="tablist" aria-label="Base case view">
          {(
            [
              ["years", "Pay by year"],
              ["events", "Life events"],
              ["model", "Model choices"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={`rounded-[3px] px-2 py-0.5 text-[11px] font-medium ${tab === id ? "bg-accent text-accent-fg" : "text-muted hover:text-fg"}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <WhatIf why="The base case: your plan, typed" className="grid min-w-0 gap-0 xl:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <Timeline s={plan.base} people={people} run={run} />
        <div className="min-w-0 border-t border-line xl:border-l xl:border-t-0">
          {tab === "years" ? (
            <YearByYear s={plan.base} onChange={setBase} people={people} run={run} startYear={drivers.plan.start.year} />
          ) : tab === "events" ? (
            <Editor s={plan.base} onChange={setBase} people={people} plan={drivers.plan} run={run} buy={buy} firstKey={firstKey} />
          ) : (
            <ModelEditor model={plan.model} onChange={(model) => onChange({ ...plan, model })} run={run} />
          )}
        </div>
      </WhatIf>
    </section>
  );
}

/** What happens when, in date order: each dated change the plan makes. */
export function timelineOf(s: Scenario, people: Pick<ResolvedPerson, "personId" | "name">[]): { key: string; text: string }[] {
  const name = (id: string) => people.find((p) => p.personId === id)?.name ?? "Someone";
  const out: { key: string; text: string }[] = [];
  for (const c of s.people) {
    const who = name(c.personId);
    if (c.jobChange) out.push({ key: c.jobChange.from, text: `${who}: new job at ${money(c.jobChange.salary)}` });
    if (c.partTime) out.push({ key: c.partTime.from, text: `${who}: part-time, ${Math.round(c.partTime.share * 100)}% of pay` });
    if (c.stop) out.push({ key: c.stop.from, text: `${who} stops working${c.stop.endsCare ? " (childcare stops)" : ""}` });
    for (const y of c.byYear) {
      const bits = [y.salary != null ? `salary ${money(y.salary)}` : null, y.bonus != null ? `bonus ${money(y.bonus)}` : null].filter(Boolean);
      out.push({ key: `${y.year}-01`, text: `${who}: ${bits.join(", ")} in ${y.year}` });
    }
  }
  for (const c of s.children.added) out.push({ key: c.born, text: `${c.label} born` });
  const b = s.housing.buy;
  if (b) out.push({ key: b.at, text: `Buy a home: ${money(b.price)} (${money(Math.round(b.price * (b.downPct + b.closingPct)))} cash)` });
  for (const o of s.spending.oneOffs) out.push({ key: o.at, text: `${o.label || "One-off"}: ${money(o.amount)}` });
  return out.sort((x, y) => x.key.localeCompare(y.key));
}

function Timeline({ s, people, run }: { s: Scenario; people: ResolvedPerson[]; run: ScenarioRun }) {
  const items = timelineOf(s, people);
  return (
    <div className="min-w-0 px-3 py-2">
      <div className="mb-1 text-[11px] font-semibold text-fg-2">What happens when</div>
      {items.length ? (
        <ol className="flex flex-col gap-0.5 text-[12px]">
          {items.map((e, i) => (
            <li key={i} className="flex gap-2">
              <span className="num w-[4.6rem] shrink-0 text-muted">{monthLabel(e.key)}</span>
              <span className="min-w-0 text-fg-2">{e.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-[12px] text-muted">Nothing scheduled: the forecast runs on the drivers alone. Type a year&apos;s pay, or add a child, a home or a partner stopping under Life events.</p>
      )}
      <p className="mt-2 text-[11px] text-faint">FI year on this plan: {run.fiYear ?? "not within 60 years"}</p>
    </div>
  );
}

/** Pay year by year, per adult: the plan's figure greyed, a typed one in place of it. */
function YearByYear({ s, onChange, people, run, startYear }: { s: Scenario; onChange: (s: Scenario) => void; people: ResolvedPerson[]; run: ScenarioRun; startYear: number }) {
  const [span, setSpan] = useState(15);
  const years = Array.from({ length: span }, (_, i) => startYear + i);
  const change = (id: string): PersonChange => s.people.find((c) => c.personId === id) ?? personChange(id);
  const setYear = (id: string, year: number, patch: { salary?: number | null; bonus?: number | null }) => {
    const c = change(id);
    const cur = c.byYear.find((y) => y.year === year) ?? { year, salary: null, bonus: null };
    const next = { ...cur, ...patch };
    const byYear = [...c.byYear.filter((y) => y.year !== year), ...(next.salary != null || next.bonus != null ? [next] : [])].sort((a, b) => a.year - b.year);
    onChange({ ...s, people: [...s.people.filter((x) => x.personId !== id), { ...c, byYear }] });
  };
  const planned = (id: string, year: number) => run.pay.find((p) => p.personId === id)?.years.find((y) => y.year === year);
  const typed = (id: string, year: number) => change(id).byYear.find((y) => y.year === year);
  return (
    <div className="app-scroll max-h-[26rem] overflow-auto">
      <table className="w-full min-w-0 border-collapse text-[12px]">
        <caption className="sr-only">Pay by year</caption>
        <thead className="sticky top-0 z-[1] bg-surface-2 text-[11px] text-muted">
          <tr>
            <th scope="col" className="px-2 py-1 text-left font-medium">
              Year
            </th>
            {people.map((p) => (
              <th key={p.personId} scope="colgroup" colSpan={2} className="px-2 py-1 text-left font-medium">
                {p.name}
              </th>
            ))}
            <th scope="col" className="px-2 py-1 text-right font-medium">
              Household
            </th>
          </tr>
          <tr className="text-[10px]">
            <th />
            {people.flatMap((p) => [
              <th key={`${p.personId}-s`} scope="col" className="px-2 pb-1 text-left font-normal">
                Base salary
              </th>,
              <th key={`${p.personId}-b`} scope="col" className="px-2 pb-1 text-left font-normal">
                Bonus paid
              </th>,
            ])}
            <th scope="col" className="px-2 pb-1 text-right font-normal">
              Salary + bonus
            </th>
          </tr>
        </thead>
        <tbody>
          {years.map((year) => {
            const total = run.householdPay.get(year) ?? 0;
            return (
              <tr key={year} className="border-t border-line">
                <th scope="row" className="num px-2 py-0.5 text-left font-medium text-fg-2">
                  {year}
                </th>
                {people.flatMap((p) => {
                  const y = planned(p.personId, year);
                  const t = typed(p.personId, year);
                  return [
                    <td key={`${p.personId}-s`} className="px-1 py-0.5">
                      <Dollars label={`${p.name}: base salary in ${year}`} value={t?.salary ?? null} placeholder={y?.salary ?? null} onChange={(salary) => setYear(p.personId, year, { salary })} />
                    </td>,
                    <td key={`${p.personId}-b`} className="px-1 py-0.5">
                      <Dollars label={`${p.name}: bonuses paid in ${year}`} value={t?.bonus ?? null} placeholder={y?.bonus ?? null} onChange={(bonus) => setYear(p.personId, year, { bonus })} />
                    </td>,
                  ];
                })}
                <td className="num px-2 py-0.5 text-right text-fg-2">{money(total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-2 border-t border-line px-2 py-1 text-[11px] text-muted">
        <span>Blank: the plan&apos;s figure (greyed), from the drivers and the life events. A typed salary holds from that January; later years raise from it.</span>
        {span < 40 && (
          <button type="button" className={`${tiny} ml-auto shrink-0`} onClick={() => setSpan((n) => n + 10)}>
            + 10 years
          </button>
        )}
      </div>
    </div>
  );
}

