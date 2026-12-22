"use client";

import { ProofValue } from "@/components/ui/proof/ProofValue";
import { Card } from "@/components/ledger/LedgerBits";
import type { PaymentAttribution, TaxProfile } from "@/lib/tax/profile";
import { sortRows, SortTh, useSort } from "@/components/ui/sort";
import { useMemo, useState } from "react";
import { cellKey, derivedTarget } from "@/lib/book/derived/types";
import { harborsOf, taxesDerived } from "@/lib/book/derived/taxes";
import { table } from "@/components/ui/kit";
import type { ProvenTaxResponse as TaxResponse } from "./TaxClient";
import { estimatesFound } from "@/lib/tax/estimateLines";
import { Callout, EstimateValue, formatDate, NumberTable, usd } from "./taxUi";

const AUTH: Record<string, string> = { FEDERAL: "IRS", CT: "Connecticut", OTHER_STATE: "Other state" };

/**
 * Tax payments and refunds found in the bank ledger, with what tax year each one is for.
 * Dates decide the default; any row can be re-attributed (saved as an override).
 */
export function TaxPayments({ r, onSave }: { r: TaxResponse; onSave: (p: TaxProfile) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { sort, toggle } = useSort();

  const setAttribution = async (txId: string, value: string) => {
    const profile = structuredClone(r.profile);
    const key = String(r.year);
    const y = profile.years[key] ?? { ...r.inputs, paymentOverrides: {} };
    const [kind, taxYear] = value.split(":");
    y.paymentOverrides = { ...y.paymentOverrides, [txId]: { kind: kind as PaymentAttribution["kind"], taxYear: Number(taxYear) } };
    profile.years[key] = y;
    setBusy(txId);
    setError(null);
    try {
      await onSave(profile);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const options = (date: string) => {
    const yr = Number(date.slice(0, 4));
    return [
      { v: `ESTIMATE:${yr}`, l: `${yr} estimated payment` },
      { v: `ESTIMATE:${yr - 1}`, l: `${yr - 1} estimated payment (Q4)` },
      { v: `BALANCE_DUE:${yr - 1}`, l: `${yr - 1} balance due / extension` },
      { v: `REFUND:${yr - 1}`, l: `${yr - 1} refund` },
      { v: `IGNORE:${yr}`, l: "Not a tax payment" },
    ];
  };

  const est = (a: "FEDERAL" | "CT") => {
    const cents = estimatesFound(r.payments, r.year, a);
    return (
      <EstimateValue year={r.year} k={`found.${a}`} cents={cents}>
        {usd(cents)}
      </EstimateValue>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {error && <Callout tone="warn">{error}</Callout>}
      <Card
        title={`Estimated payments for ${r.year}`}
        subtitle="Quarterly due dates: Apr 15, Jun 15, Sep 15, and Jan 15 of the next year (federal and Connecticut)."
      >
        <NumberTable
          columns={["Found in ledger"]}
          rows={[
            { label: "Federal (IRS)", values: [est("FEDERAL")] },
            { label: "Connecticut (DRS)", values: [est("CT")] },
          ]}
        />
      </Card>
      <HarborTracker r={r} />
      <Card
        title="Tax payments and refunds in the bank ledger"
        subtitle="Matched by payee (IRS Direct Pay/EFTPS, CT DRS, state refunds). Change what a row is for if the date-based guess is wrong."
      >
        {r.payments.length === 0 ? (
          <p className="text-sm text-muted">None found for {r.year}–{r.year + 1}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-muted">
                  <SortTh k="date" label="Date" sort={sort} toggle={toggle} className="py-1.5 pr-3 font-medium" />
                  <SortTh k="name" label="To / from" sort={sort} toggle={toggle} className="py-1.5 pr-3 font-medium" />
                  <SortTh k="amount" label="Amount" sort={sort} toggle={toggle} className="py-1.5 pr-3 text-right font-medium" />
                  <th className="py-1.5 pr-3 font-medium">Counts as</th>
                </tr>
              </thead>
              <tbody>
                {sortRows(r.payments, sort, { date: (p) => p.date, amount: (p) => p.amount, name: (p) => `${AUTH[p.authority]} ${p.payee}` }).map((p) => (
                  <tr key={p.transactionId} className="border-t border-line">
                    <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(p.date)}</td>
                    <td className="py-1.5 pr-3">
                      <div className="text-fg">{AUTH[p.authority]}</div>
                      <div className="max-w-[22rem] truncate text-xs text-muted" title={p.payee}>
                        {p.payee}
                      </div>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">
                      {/* The bank row it is: its own proof, as the statement prints it. */}
                      <ProofValue proof={{ descriptor: { report: "row", rowId: p.transactionId }, shownCents: null }}>{p.amount < 0 ? `+${usd(-p.amount)} refund` : usd(p.amount)}</ProofValue>
                    </td>
                    <td className="py-1.5 pr-3">
                      <select
                        aria-label={`What the ${formatDate(p.date)} payment is for`}
                        className="rounded-md border border-line-strong bg-surface px-2 py-1 text-xs"
                        value={`${p.attribution.kind}:${p.attribution.taxYear}`}
                        disabled={busy === p.transactionId}
                        onChange={(e) => void setAttribution(p.transactionId, e.target.value)}
                      >
                        {[...options(p.date), ...(options(p.date).some((o) => o.v === `${p.attribution.kind}:${p.attribution.taxYear}`) ? [] : [{ v: `${p.attribution.kind}:${p.attribution.taxYear}`, l: `${p.attribution.taxYear} ${p.attribution.kind.toLowerCase()}` }])].map((o) => (
                          <option key={o.v} value={o.v}>
                            {o.l}
                          </option>
                        ))}
                      </select>
                      {p.overridden && <span className="ml-1 text-[10px] uppercase text-muted">set by you</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/**
 * The safe harbor quarter by quarter (derived/taxes.ts harborsOf): by each due date, the
 * quarters of the required annual payment against withholding (a quarter at each date, by
 * law) and the estimated payments on file by then.
 */
function HarborTracker({ r }: { r: TaxResponse }) {
  const derived = useMemo(() => taxesDerived(r), [r]);
  const harbors = useMemo(() => harborsOf(r), [r]);
  const cell = (row: string, col: string, cents: number) => (Math.round(cents / 100) ? <ProofValue proof={derivedTarget("taxes", derived, "harbor", cellKey(r.year, row, col))}>{usd(cents)}</ProofValue> : "—");
  return (
    <Card
      title="Safe harbor, quarter by quarter"
      subtitle="By each due date a quarter more of the year's required payment must be in (the law's regular method). Withholding counts a quarter at each date whenever it was withheld; estimated payments count from the day they were paid."
    >
      <div className={table.wrap}>
        <table className={`${table.table} min-w-[40rem]`}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Due</th>
              <th className={table.thR}>Required by then</th>
              <th className={table.thR}>Withholding</th>
              <th className={table.thR}>Estimates paid</th>
              <th className={table.thR}>Short</th>
            </tr>
          </thead>
          {harbors.map((a) => (
            <tbody key={a.id}>
              <tr>
                <th colSpan={5} className={`${table.td} text-left text-xs font-semibold uppercase tracking-wide text-muted`}>
                  {a.name}
                </th>
              </tr>
              {a.quarters.map((q) => {
                const row = `${a.id}:${q.quarter}`;
                return (
                  <tr key={row} className={`${table.tr} ${q.past ? "" : "text-muted"}`}>
                    <td className={table.td}>
                      Q{q.quarter} · {formatDate(q.date)}
                    </td>
                    <td className={table.tdR}>{cell(row, "required", q.requiredCents)}</td>
                    <td className={table.tdR}>{cell(row, "withheld", q.withheldCents)}</td>
                    <td className={table.tdR}>{cell(row, "estimates", q.estimatesCents)}</td>
                    <td className={`${table.tdR} ${q.shortCents ? "text-neg" : ""}`}>{cell(row, "short", q.shortCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </Card>
  );
}
