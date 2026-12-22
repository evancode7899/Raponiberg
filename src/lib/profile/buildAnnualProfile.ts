import type { Amount } from "../book/said.ts";
import { blockersFor, ledgerYear, netWorthAtBlockers, taxYearInProgress, yearProvenToEnd } from "../book/blockers.ts";
import { investmentIncomeByAccount } from "../book/investments.ts";
import { household, payJoins } from "../book/householdView.ts";
import type { HouseholdViewMode } from "../ledger/householdSettings.ts";
import { addDays, daysBetween } from "../dates/isoDate.ts";
import type { Book, BookStub } from "../book/load.ts";
import { personPayYear, type PersonPayYear } from "../book/pay.ts";
import { refs, type BlockerRef } from "../book/reports/blockerRef.ts";
import { buildNetWorth } from "../book/reports/netWorth.ts";
import { cashRowsIn, livingIn, livingTrail, type CashRows, type OneOffRow } from "../book/reports/living.ts";
import { taxRows } from "../book/taxPayments.ts";
import { CATEGORIES } from "../classifier/taxonomy.ts";
import type { Quality } from "../ledger/timeline.ts";
import { usd0 } from "../formatMoney.ts";
import { amountsFromLines, projectPayroll, type PayFrequency } from "../tax/facts/payroll.ts";
import { startedTaxYears, TAX_YEARS } from "../tax/params.ts";
import type { Dependent as TaxDependent } from "../tax/profile.ts";
import type { BonusYear, DeferralParts, LivingTrail, OutlookSeeds, PaycheckSeed, PayTrail, PersonSeed } from "./basePay.ts";
import {
  bucketForGroup,
  cashWaterfall,
  netWorthBridge,
  summarizeBuckets,
  sumYears,
  ZERO_BUCKETS,
  type BucketTotals,
  type Bridge,
  type CashWaterfall,
  type NetWorthSummary,
} from "./annualMath.ts";
import { savedBridge, type SavedBridge } from "./savedBridge.ts";
import { BUCKETS, type FinancialProfileSettings, type NetWorthBucket } from "./settings.ts";

/**
 * The household's financial profile, one column per calendar year, entirely from the
 * Book: pay from proven pay stubs, cash from the ledger rows, year-end net worth from the
 * statements, and the bridge between them. Each year has four sections — pay, cash,
 * year-end net worth, change in net worth — and a section that depends on anything
 * missing or failing is withheld (null) with the findings that block it. Nothing is
 * typed in by hand: the owner only tags one-off expenses (Annual report › One-off
 * expenses) and sets FIRE assumptions.
 *
 * Whose money counts is the household view's (book/householdView.ts): strictly from the
 * merge, a partner's pay counts from then, their own accounts join net worth that day, and
 * what they paid into the household's accounts before it is a credit against spending, on
 * this page as on Cash flow and Net worth; pro forma, everything counts from the start.
 */

export type PersonYear = {
  personId: string;
  name: string;
  age: number | null;
  salary: number;
  bonus: number;
  reimbursements: number;
  withholding: number;
  /** Benefit premiums, FSAs and after-tax deductions. */
  otherDeductions: number;
  /** Employee 401(k)/HSA deferrals inside gross pay (savings). */
  deferrals: number;
  /** Employer 401(k) and HSA money. */
  employer: number;
  net: number;
  /**
   * A partner's net pay that reached no household account (their own accounts, mostly
   * before the merge): kept out of the household's cash. Always 0 for the first person,
   * whose undeposited pay is a gap in the statements, not someone else's money.
   */
  keptOwn: number;
  /**
   * The first day this person's pay counts, when that's after Jan 1 (a partner's, from the
   * merge); null from Jan 1. A partner's year before the merge has no pay at all.
   */
  from: string | null;
  /** In the household at all this year (false: a partner's year before the merge, shown blank). */
  member: boolean;
  employers: string[];
  lastPayDate: string | null;
  hasPay: boolean;
  /** Why this year's pay is partial (taken from year-to-date totals only), if it is. */
  partial: string[];
  /** The amounts those partial notes print (their inferences' title amounts, lib/book/said.ts). */
  partialAmounts: Amount[];
};

export type CategoryCents = { category: string; cents: number };

export type { OneOffRow } from "../book/reports/living.ts";

export type YearCash = {
  waterfall: CashWaterfall;
  otherIncomeDetail: { interest: number; dividends: number; other: number };
  reimbursements: number;
  /** The part of saved incl. retirement that went to retirement accounts: every 401(k)/HSA deferral plus employer money. */
  toRetirement: number;
  /** Paycheck reimbursements linked to specific charges (book/reimbursements.ts): netted in those charges' categories, so left out of `reimbursements`. */
  payLinked: number;
  spending: CategoryCents[];
  /** The "other" income by category (income rows that aren't pay, interest or reimbursements). */
  otherIncomeByCategory: CategoryCents[];
  /** Tax-authority rows (taxes paid and refunds, not income or living) by the category and lane they're filed under. */
  taxRowsByCategory: { income: CategoryCents[]; spending: CategoryCents[] };
  /** How the year's living cost adds up (the forecast's LAST_YEAR / THIS_YEAR seeds' proof). */
  livingTrail: LivingTrail;
  /**
   * Income less spending the ledger books this year that Cash flow counts in another (rent
   * paid in December for January): the cash figures follow Cash flow, net worth the
   * booking day, so the bridge's timing line holds it.
   */
  timing: number;
  /** From Cash flow's saved from take-home to the waterfall's saved incl. retirement, line by line. */
  savedBridge: SavedBridge;
};

export type YearNetWorth = NetWorthSummary & {
  quality: Quality;
  /** Matched transfers that had left one account but not reached the other at year end. */
  inTransit: number;
  /** The same, by the side of the liquid / illiquid split they were going to. */
  inTransitSplit: { liquid: number; illiquid: number };
};

export type YearProfile = {
  year: number;
  label: string;
  isCurrent: boolean;
  /** Last day the year's cash figures run through. */
  asOf: string;
  /** Last day the year-end net worth is as of. */
  netWorthAsOf: string;
  /** Each section's blockers; a section with blockers is null. */
  blockers: { pay: BlockerRef[]; cash: BlockerRef[]; netWorth: BlockerRef[]; change: BlockerRef[] };
  people: PersonYear[] | null;
  cash: YearCash | null;
  netWorth: YearNetWorth | null;
  change: { cents: number; pct: number | null } | null;
  bridge: Bridge | null;
  /** The largest one-off candidates (tagged first), at most 40: a list to review, not a total. */
  oneOffCandidates: OneOffRow[];
  /** Every candidate not yet marked one-off, however many: what living cost may still hold. */
  oneOffUntagged: { count: number; cents: number };
  /** Every expense marked one-off this year, however many. */
  oneOffTagged: { count: number; cents: number };
};

export type { OutlookSeeds };

const tally = (rows: { cents: number }[]) => ({ count: rows.length, cents: rows.reduce((s, c) => s + c.cents, 0) });

export type AnnualProfileReport = {
  today: string;
  currentYear: number;
  /** When the partners' finances merged: before it, a partner's own money wasn't the household's. */
  mergeDate: string;
  /** The household view the figures were counted in (book/householdView.ts). */
  view: HouseholdViewMode;
  persons: { id: string; name: string }[];
  years: YearProfile[];
  /**
   * The year in progress from Jan 1 to the forecast's starting point (its cash figures stop
   * earlier when the cash flow isn't proven that far: `asOf` says). Null when the forecast
   * starts on last Dec 31 or there are no seeds.
   */
  ytd: YearProfile | null;
  /**
   * The proven years added up line by line (the year to date included): from the first year with
   * a bridge through the last before a withheld one, so a gap is never summed over. Opens at the
   * first year's Jan 1 net worth, closes at the last's. Null with fewer than two such years.
   */
  lifeToDate: { years: number[]; waterfall: CashWaterfall; bridge: Bridge; open: number; close: number } | null;
  /** Null when the base year (or this year's pay, which seeds the projection) isn't proven. */
  seeds: OutlookSeeds | null;
  seedBlockers: BlockerRef[];
  expenseCategories: string[];
  settings: FinancialProfileSettings;
};

const unique = (bs: BlockerRef[]) => [...new Map(bs.map((b) => [b.id, b])).values()];
const minIso = (a: string, b: string) => (a < b ? a : b);
const maxIso = (a: string, b: string) => (a > b ? a : b);
const byCents = (m: Map<string, number>): CategoryCents[] =>
  [...m].map(([category, cents]) => ({ category, cents })).filter((c) => c.cents !== 0).sort((a, b) => b.cents - a.cents);

/** A matched transfer that had left one account but not reached the other at the end of a day. */
export type InTransitTransfer = {
  matchId: string;
  /** The legs booked by then (their sum, negated, is what's in flight). */
  left: { accountId: string; date: string; amountCents: number }[];
  /** The first leg still to come, and the bucket of its account (where the money counts). */
  lands: { accountId: string; date: string };
  bucket: NetWorthBucket;
  cents: number;
};

/** Matched transfers in flight at the end of `end`, each counted in the bucket of the account it hadn't reached. */
export function transfersInTransit(book: Book, end: string): InTransitTransfer[] {
  const groupOf = new Map(book.ledger.accounts.map((a) => [a.id, a.group]));
  const out: InTransitTransfer[] = [];
  for (const m of book.matches) {
    const done = m.legs.filter((l) => l.date <= end);
    const pending = m.legs.filter((l) => l.date > end);
    if (!done.length || !pending.length) continue;
    out.push({
      matchId: m.id,
      left: done.map(({ accountId, date, amountCents }) => ({ accountId, date, amountCents })),
      lands: { accountId: pending[0]!.accountId, date: pending[0]!.date },
      bucket: bucketForGroup(groupOf.get(pending[0]!.accountId) ?? "Other"),
      cents: -done.reduce((s, l) => s + l.amountCents, 0),
    });
  }
  return out;
}

/** All matched transfers in flight at the end of `end`: money that left one of the household's accounts and hadn't landed in the other. */
export const inTransitCents = (book: Book, end: string): number => transfersInTransit(book, end).reduce((s, t) => s + t.cents, 0);

/** `dependents` (from the tax profile) only feed the outlook's tax on base pay. */
export function buildAnnualProfile(book: Book, settings: FinancialProfileSettings, dependents: TaxDependent[] = []): AnnualProfileReport {
  const today = book.today;
  const currentYear = ledgerYear(book);
  const persons = book.persons;
  const nw = buildNetWorth(book, { granularity: "year" });
  const firstYear = Math.min(book.ledger.firstDay ? Number(book.ledger.firstDay.slice(0, 4)) : currentYear, currentYear);
  const years: number[] = [];
  // A new year has no column until a day of it is proven: before that, its "year to date" would be last year's.
  const lastYear = book.horizon.cashFlow >= `${currentYear}-01-01` || firstYear === currentYear ? currentYear : currentYear - 1;
  for (let y = firstYear; y <= lastYear; y++) years.push(y);

  // Matched transfers in flight at a date count in the bucket of the account they hadn't reached.
  const inTransitAt = (end: string) => {
    const signed: BucketTotals = { ...ZERO_BUCKETS };
    for (const t of transfersInTransit(book, end)) signed[t.bucket] += t.cents;
    return signed;
  };

  const cashRows = (from: string, to: string, taxIds: Set<string>) => cashRowsIn(book, settings, from, to, taxIds);

  const pays = new Map<string, PersonPayYear>();
  const out: YearProfile[] = [];
  // This year's latest proven net worth, where the forecast starts (may be earlier than the column's date).
  let latestProven: { asOf: string; netWorth: YearNetWorth } | null = null;
  // One calendar year's profile, its cash figures through `cashEnd` (`record`: keep its pay for the seeds).
  const yearProfile = (year: number, cashEnd: string, prev: YearProfile | undefined, record = true): YearProfile => {
    const isCurrent = year === currentYear;
    const start = `${year}-01-01`;

    // ------------------------------------------------------------ pay
    const payBlockers: BlockerRef[] = [];
    const payYears: PersonPayYear[] = [];
    const people: PersonYear[] = persons.map((p, i) => {
      const joins = payJoins(book, p.id);
      const from = joins && joins > start ? joins : null;
      const pay = personPayYear(book, p.id, year, cashEnd, from ?? undefined);
      payYears.push(pay);
      if (record) pays.set(`${p.id}|${year}`, pay);
      payBlockers.push(...refs(pay.blockers));
      const t = pay.totals;
      const birth = settings.birthYears[p.id];
      // A partner's net pay less what their stubs' deposits brought into tracked accounts (one deposit can carry two stubs: each once).
      const deposited = [...new Set(pay.employers.flatMap((e) => e.stubs.map((s) => s.depositTransactionId)).filter((id): id is string => !!id))].reduce(
        (s, id) => s + (book.rowById.get(id)?.amountCents ?? 0),
        0,
      );
      return {
        personId: p.id,
        name: p.name,
        age: birth ? year - birth : null,
        salary: t.salary,
        bonus: t.bonus,
        reimbursements: t.reimbursements,
        withholding: t.withholding,
        otherDeductions: t.benefits + t.afterTax,
        deferrals: t.deferrals,
        employer: t.employerRetirement + t.employerHsa,
        net: t.net,
        keptOwn: i === 0 ? 0 : Math.max(0, t.net - deposited),
        from,
        member: !from || from <= `${year}-12-31`,
        employers: pay.employers.map((e) => e.employer),
        lastPayDate: pay.through,
        hasPay: pay.employers.length > 0,
        partial: pay.partial.map((i) => i.title),
        partialAmounts: pay.partial.flatMap((i) => (i.amounts ?? []).filter((a) => a.field === "title")),
      };
    });

    // ------------------------------------------------------------ cash
    const cashBlockers = unique([
      ...payBlockers,
      ...refs(blockersFor(book, { affects: "CASH_FLOW", from: start, to: cashEnd })),
      // Brokerage dividends count as income: they need the year's tax figures.
      ...refs(blockersFor(book, { affects: "TAX", from: start, to: cashEnd })).filter((b) => b.id.startsWith("tax.brokerage-coverage")),
    ]);
    const taxes = taxRows(book, start, cashEnd);
    const taxIds = new Set(taxes.map((r) => r.id));
    const rows = cashRows(start, cashEnd, taxIds);
    const { interest, other, nonRecurring, spending, candidates, reimbursements: rowReimbursements } = rows;
    let reimbursements = rowReimbursements;
    let taxesPaid = 0;
    let refunds = 0;
    for (const r of taxes) {
      if (r.amountCents < 0) taxesPaid -= r.amountCents;
      else refunds += r.amountCents;
    }
    let dividends = 0;
    for (const v of investmentIncomeByAccount(book, year, cashEnd).values()) if (v.kind === "TAXABLE") dividends += v.cents;
    const sumPeople = (f: (p: PersonYear) => number) => people.reduce((s, p) => s + f(p), 0);
    // Expense reimbursements arrive by Zelle/Venmo or inside a paycheck; both offset spending.
    // Less the paycheck lines linked to specific charges: those are netted in the charges' categories.
    const payReimbursements = sumPeople((p) => p.reimbursements) - rows.payLinked;
    reimbursements += payReimbursements;
    const living = [...spending.values()].reduce((s, v) => s + v, 0) - reimbursements;
    const waterfall = cashWaterfall({
      salary: sumPeople((p) => p.salary),
      bonus: sumPeople((p) => p.bonus),
      otherIncome: interest + other + dividends,
      withholding: sumPeople((p) => p.withholding),
      additionalTaxes: taxesPaid,
      refunds,
      otherDeductions: sumPeople((p) => p.otherDeductions),
      employer: sumPeople((p) => p.employer),
      partnerKept: sumPeople((p) => p.keptOwn),
      living,
      nonRecurring,
    });

    // ------------------------------------------------------------ net worth
    const period = nw.periods.find((p) => p.start === start);
    // The balances on file run to the period's end; a year in progress is measured where its
    // cash is (one column, one date), so balances proven only to an earlier day are withheld,
    // never shown under the later date. The forecast still starts from them (latestProven).
    const provenTo = period?.end ?? minIso(book.horizon.netWorth, `${year}-12-31`);
    const nwAsOf = isCurrent ? maxIso(cashEnd, provenTo) : provenTo;
    const atBlockers = (at: string) => refs(netWorthAtBlockers(book, at));
    const shortBlocker: BlockerRef = {
      id: `networth.through:${provenTo}`,
      status: "MISSING",
      title: `Net worth is proven through ${provenTo}, not ${nwAsOf}`,
      fix: `Add the statements that cover ${nwAsOf} (Statements › Plan lists them).`,
    };
    const nwBlockers = !period
      ? [{ id: "networth.none", status: "MISSING" as const, title: `No statements cover ${year}`, fix: "Add statements for the year." }]
      : nwAsOf === provenTo
        ? atBlockers(nwAsOf)
        : // Past the balances on file: what's awaited, or (none overdue yet) that they stop earlier.
          (() => {
            const bs = atBlockers(nwAsOf);
            return bs.length ? bs : [shortBlocker];
          })();
    const changeBlockers = period && nwAsOf === provenTo ? period.blockers : nwBlockers;
    const netWorthAt = (at: string): YearNetWorth => {
      const signed: BucketTotals = { ...ZERO_BUCKETS };
      for (const g of period!.byGroup) signed[bucketForGroup(g.group)] += g.closingCents;
      const transit = inTransitAt(at);
      for (const b of BUCKETS) signed[b.id] += transit[b.id];
      const allTransit = Object.values(transit).reduce((s, v) => s + v, 0);
      const liquidTransit = BUCKETS.filter((b) => b.liquid).reduce((s, b) => s + transit[b.id], 0);
      return { ...summarizeBuckets(signed), quality: period!.household.closingQuality, inTransit: allTransit, inTransitSplit: { liquid: liquidTransit, illiquid: allTransit - liquidTransit } };
    };
    const netWorth = period && nwBlockers.length === 0 ? netWorthAt(nwAsOf) : null;
    if (isCurrent && record && period)
      latestProven = netWorth ? { asOf: nwAsOf, netWorth } : atBlockers(provenTo).length === 0 ? { asOf: provenTo, netWorth: netWorthAt(provenTo) } : null;
    const change =
      netWorth && prev?.netWorth && changeBlockers.length === 0
        ? { cents: netWorth.netWorth - prev.netWorth.netWorth, pct: prev.netWorth.netWorth > 0 ? (netWorth.netWorth - prev.netWorth.netWorth) / prev.netWorth.netWorth : null }
        : null;
    const cash: YearCash | null =
      cashBlockers.length === 0
        ? {
            waterfall,
            otherIncomeDetail: { interest, dividends, other },
            reimbursements,
            toRetirement: sumPeople((p) => p.deferrals) + waterfall.employer,
            payLinked: rows.payLinked,
            spending: byCents(spending),
            otherIncomeByCategory: byCents(rows.otherByCategory),
            taxRowsByCategory: { income: byCents(rows.taxByCategory.income), spending: byCents(rows.taxByCategory.spending) },
            livingTrail: livingTrail(start, cashEnd, rows, payReimbursements),
            timing: rows.timing,
            savedBridge: savedBridge(book, { from: start, to: cashEnd, pays: payYears, dividends, taxIds, taxesPaid, refunds, partnerKept: waterfall.partnerKept, saved: waterfall.saved }),
          }
        : null;
    const h = period?.household;
    const bridge =
      cash && change && h && prev?.netWorth
        ? netWorthBridge({
            cashSaved: waterfall.saved,
            dividendsCounted: dividends,
            ledger: {
              income: h.incomeCents,
              spending: h.spendingCents,
              retirementEmployee: h.retirementEmployeeCents,
              retirementEmployer: h.retirementEmployerCents,
              external: h.externalCents,
              newlyTracked: h.newlyTrackedCents,
              growthNetOfFees: h.growthNetOfFeesCents,
              transferResidual: h.transferResidualCents,
              unexplained: h.unexplainedCents,
            },
            inTransitAssetChange: netWorth!.inTransit - prev.netWorth.inTransit,
          })
        : null;

    return {
      year,
      label: isCurrent ? `${year} YTD` : String(year),
      isCurrent,
      asOf: cashEnd,
      netWorthAsOf: nwAsOf,
      blockers: { pay: unique(payBlockers), cash: cashBlockers, netWorth: nwBlockers, change: changeBlockers },
      people: payBlockers.length === 0 ? people : null,
      cash,
      netWorth,
      change,
      bridge,
      oneOffCandidates: candidates.slice(0, 40),
      oneOffUntagged: tally(candidates.filter((c) => !c.tagged)),
      oneOffTagged: tally(candidates.filter((c) => c.tagged)),
    };
  };
  for (const year of years) out.push(yearProfile(year, year === currentYear ? minIso(book.horizon.cashFlow, `${year}-12-31`) : `${year}-12-31`, out.at(-1)));

  // ------------------------------------------------------------ outlook seeds
  const base = [...out].reverse().find((y) => !y.isCurrent);
  const seedBlockers = unique([
    ...(base ? [...base.blockers.pay, ...base.blockers.cash, ...base.blockers.netWorth] : [{ id: "profile.no-base-year", status: "MISSING" as const, title: "No complete year on file yet", fix: "Add a full year of statements." }]),
    // This year's pay sets the base salary.
    ...refs(persons.flatMap((p) => pays.get(`${p.id}|${currentYear}`)?.blockers ?? [])),
  ]);
  const seeds =
    seedBlockers.length === 0 && base ? outlookSeeds({ book, out, base, currentYear, settings, pays, cashRows, livingTrail, nwReturn: nw.returns.portfolio?.annualized ?? null, dependents, latestProven }) : null;

  // The year in progress cut where the forecast starts, so actual to date + the forecast's rest of the year = the whole year.
  let ytd: YearProfile | null = null;
  const cur = out.at(-1);
  if (seeds && cur?.isCurrent && seeds.start.year === currentYear) {
    const end = minIso(book.horizon.cashFlow, seeds.start.asOf);
    ytd = end === cur.asOf ? cur : yearProfile(currentYear, end, out.at(-2), false);
  }

  return {
    today,
    currentYear,
    mergeDate: book.ledger.mergeDate,
    view: household(book).mode,
    persons: persons.map((p) => ({ id: p.id, name: p.name })),
    years: out,
    ytd,
    lifeToDate: lifeToDate(out),
    seeds,
    seedBlockers,
    expenseCategories: CATEGORIES.filter((c) => c.kind === "EXPENSE" && c.group !== "Money movement").map((c) => c.name),
    settings,
  };
}

function lifeToDate(years: YearProfile[]): AnnualProfileReport["lifeToDate"] {
  const run: { year: number; waterfall: CashWaterfall; bridge: Bridge; close: number }[] = [];
  for (const y of years) {
    if (y.cash && y.bridge && y.netWorth) run.push({ year: y.year, waterfall: y.cash.waterfall, bridge: y.bridge, close: y.netWorth.netWorth });
    else if (run.length) break;
  }
  if (run.length < 2) return null;
  const first = run[0]!;
  return { years: run.map((y) => y.year), ...sumYears(run), open: first.close - first.bridge.total, close: run.at(-1)!.close };
}

const PER_YEAR: Record<PayFrequency, number> = { WEEKLY: 52, BIWEEKLY: 26, SEMIMONTHLY: 24, MONTHLY: 12 };

function paycheckSeed(stub: BookStub): PaycheckSeed {
  const a = amountsFromLines(stub.lines, "current");
  return {
    payDate: stub.payDate,
    regular: a.regular,
    section125: a.section125 + a.dependentCareFsa,
    hsa: a.hsa,
    afterTax: stub.lines.filter((l) => l.kind === "AFTER_TAX").reduce((s, l) => s + (l.current ?? 0), 0),
    employer: a.employerRetirement + a.employerHsa,
  };
}

/**
 * What the outlook starts from: the latest proven net worth, each person's base pay
 * (their regular paycheck, latest and typical), their bonus history, and three takes on
 * living cost. Nothing here is a bonus forecast — that's an assumption on the page.
 */
function outlookSeeds(x: {
  book: Book;
  out: YearProfile[];
  base: YearProfile;
  currentYear: number;
  settings: FinancialProfileSettings;
  pays: Map<string, PersonPayYear>;
  cashRows: (from: string, to: string, taxIds: Set<string>) => CashRows;
  livingTrail: (from: string, to: string, rows: CashRows, payReimbursements: number) => LivingTrail;
  nwReturn: number | null;
  dependents: TaxDependent[];
  /** This year's latest proven net worth (it can be earlier than the year column's date). */
  latestProven: { asOf: string; netWorth: YearNetWorth } | null;
}): OutlookSeeds {
  const { book, out, base, currentYear, settings, latestProven: proven } = x;
  const taxYear = startedTaxYears(String(currentYear)).at(-1) ?? Math.min(...Object.keys(TAX_YEARS).map(Number));
  const fp = TAX_YEARS[taxYear]!.federal;
  const cur = out.find((y) => y.isCurrent);

  // ------------------------------------------------------------ starting point
  // The latest proven net worth: this year's statements if they pass, else last Dec 31.
  const start: OutlookSeeds["start"] = proven
    ? {
        asOf: proven.asOf,
        year: Number(proven.asOf.slice(0, 4)),
        month: Number(proven.asOf.slice(5, 7)),
        liquid: proven.netWorth.liquid,
        illiquid: proven.netWorth.illiquid,
        note: `Latest proven net worth (statements through ${proven.asOf})`,
        inTransit: proven.netWorth.inTransitSplit,
      }
    : {
        asOf: `${base.year}-12-31`,
        year: base.year,
        month: 12,
        liquid: base.netWorth!.liquid,
        illiquid: base.netWorth!.illiquid,
        note: `Net worth on Dec 31, ${base.year} (this year's statements aren't proven yet)`,
        inTransit: base.netWorth!.inTransitSplit,
      };

  // ------------------------------------------------------------ base pay, per person
  const people: PersonSeed[] = book.persons.map((p) => {
    // Every stub through the proven-through date; the proven cut if a recent stub has problems.
    const all = personPayYear(book, p.id, currentYear);
    const thisYear = all.blockers.length === 0 ? all : x.pays.get(`${p.id}|${currentYear}`);
    const lastYear = personPayYear(book, p.id, base.year);
    const payYear = thisYear?.employers.length ? thisYear : lastYear.employers.length ? lastYear : null;
    const history: BonusYear[] = [];
    // Their whole years, the merge aside: how their own pay and bonus run.
    for (const y of out) {
      if (y.isCurrent) continue;
      const q = personPayYear(book, p.id, y.year);
      if (q.blockers.length === 0 && q.employers.length) history.push({ year: y.year, salary: q.totals.salary, bonus: q.totals.bonus, pct: q.totals.salary > 0 ? q.totals.bonus / q.totals.salary : null, partial: !yearProvenToEnd(book, y.year) });
    }
    const seed: PersonSeed = {
      personId: p.id,
      name: p.name,
      employer: null,
      perYear: 0,
      frequency: null,
      latest: null,
      typical: null,
      deferrals: { LATEST: { k401Pretax: 0, k401Roth: 0, hsa: 0 }, TYPICAL: { k401Pretax: 0, k401Roth: 0, hsa: 0 } },
      bonusHistory: history,
      bonusMonth: null,
      bonusesSinceStart: [],
      note: "No pay stubs on file",
    };
    if (!payYear) return seed;
    const active = payYear.employers.reduce((a, b) => (b.lastPayDate > a.lastPayDate ? b : a));
    const others = payYear.employers.filter((e) => e !== active);
    const stubByDate = new Map(active.stubs.map((s) => [s.payDate, s] as const));
    let frequency: PayFrequency = "SEMIMONTHLY";
    const parts = (a: { retirementPretax: number; retirementRoth: number; hsa: number }): DeferralParts => ({ k401Pretax: a.retirementPretax, k401Roth: a.retirementRoth, hsa: a.hsa });
    const trailDeferrals = {} as PayTrail["deferrals"];
    let proj: ReturnType<typeof projectPayroll> | null = null;
    for (const basis of ["LATEST", "TYPICAL"] as const) {
      proj = projectPayroll(active.stubs, fp, { basis });
      // Only a year in progress continues to Dec 31 (last year too, until its December is on file); a finished year is already whole.
      const continues = taxYearInProgress(book, payYear.year);
      const a = continues ? proj.projected : proj.ytd;
      seed.deferrals[basis] = {
        k401Pretax: a.retirementPretax + others.reduce((s, e) => s + e.ytd.retirementPretax, 0),
        k401Roth: a.retirementRoth + others.reduce((s, e) => s + e.ytd.retirementRoth, 0),
        hsa: a.hsa + others.reduce((s, e) => s + e.ytd.hsa, 0),
      };
      trailDeferrals[basis] = {
        ytd: parts(proj.ytd),
        throughStub: proj.latestPayDate,
        perCheck: continues && proj.regularPaycheck ? parts(proj.regularPaycheck) : { k401Pretax: 0, k401Roth: 0, hsa: 0 },
        checks: continues ? proj.remainingPayDates.length : 0,
        projected: parts(a),
        others: others.map((e) => ({ employer: e.employer, employerKey: e.employerKey, through: e.lastPayDate, d: parts(e.ytd) })),
      };
      frequency = proj.frequency;
      const pick = basis === "LATEST" ? proj.latestRegular : proj.typicalRegular;
      const stub = pick && stubByDate.get(pick.payDate);
      if (stub) seed[basis === "LATEST" ? "latest" : "typical"] = paycheckSeed(stub);
    }
    const freqStub = stubByDate.get(proj!.latestRegular?.payDate ?? "") ?? active.stubs.at(-1)!;
    seed.trail = {
      employer: active.employer,
      employerKey: active.employerKey,
      payYear: payYear.year,
      recent: (proj!.recentRegulars ?? []).map((r) => ({ payDate: r.payDate, regular: r.amounts.regular, gross: r.amounts.gross })),
      frequencyFrom: { payDate: freqStub.payDate, periodStart: freqStub.periodStart, periodEnd: freqStub.periodEnd },
      deferrals: trailDeferrals,
    };
    seed.employer = active.employer;
    seed.frequency = frequency;
    seed.perYear = PER_YEAR[frequency];
    seed.note =
      payYear.year === currentYear
        ? `${active.employer}: ${active.stubCount} ${currentYear} stubs through ${active.lastPayDate}`
        : `No ${currentYear} stubs; using ${payYear.year} (${active.employer}, through ${active.lastPayDate})`;
    // The year in progress: bonus paid so far, against the base salary run rate.
    const runRate = ((seed.typical ?? seed.latest)?.regular ?? 0) * seed.perYear;
    if (thisYear?.employers.length) {
      history.push({ year: currentYear, salary: thisYear.totals.salary, bonus: thisYear.totals.bonus, pct: runRate > 0 ? thisYear.totals.bonus / runRate : null, partial: true });
    }
    // The month bonuses come: the most recent year's largest bonus check.
    for (const y of [currentYear, base.year, base.year - 1]) {
      const big = personPayYear(book, p.id, y)
        .employers.flatMap((e) => e.stubs)
        .map((s) => ({ s, bonus: amountsFromLines(s.lines, "current").bonus }))
        .filter((v) => v.bonus > 0)
        .sort((a, b) => b.bonus - a.bonus)[0];
      if (big) {
        seed.bonusMonth = Number(big.s.payDate.slice(5, 7));
        break;
      }
    }
    seed.bonusesSinceStart = all.employers
      .flatMap((e) => e.stubs)
      .filter((s) => s.payDate > start.asOf)
      .map((s) => ({ payDate: s.payDate, gross: amountsFromLines(s.lines, "current").bonus }))
      .filter((b) => b.gross > 0);
    return seed;
  });

  // ------------------------------------------------------------ living cost
  const living: OutlookSeeds["living"] = {
    LAST_YEAR: { cents: base.cash!.waterfall.living, label: `${base.year} actual`, detail: `Living expenses in ${base.year}, excluding tagged one-offs`, trail: base.cash!.livingTrail },
  };
  // Where the cash figures end: the year to date's edge, or last December 31st with nothing of the new year proven.
  const edge = cur ? (cur.cash ? cur.asOf : null) : book.horizon.cashFlow;
  if (cur?.cash) {
    // This year so far, then the rest of the year as it went last year (actual months, not a
    // straight-line × 365 ÷ days: December's bills and gifts aren't like March's).
    const days = daysBetween(`${currentYear}-01-01`, cur.asOf) + 1;
    const restFrom = addDays(`${currentYear - 1}${cur.asOf.slice(4) === "-02-29" ? "-02-28" : cur.asOf.slice(4)}`, 1);
    const restTo = `${currentYear - 1}-12-31`;
    if (days >= 60 && base.year === currentYear - 1 && restFrom <= restTo && blockersFor(book, { affects: "CASH_FLOW", from: restFrom, to: restTo }).length === 0) {
      const rest = livingIn(book, settings, restFrom, restTo);
      living.THIS_YEAR = {
        cents: cur.cash.waterfall.living + rest.cents,
        label: `${currentYear} so far + the rest as ${currentYear - 1}`,
        detail: `${usd0(cur.cash.waterfall.living)} from Jan 1 to ${cur.asOf}, plus ${usd0(rest.cents)} for ${restFrom} – ${restTo} last year, excluding tagged one-offs`,
        trail: { ...cur.cash.livingTrail, days, rest: rest.trail },
      };
    }
  }
  if (edge) {
    // The twelve months ending at the cash data edge.
    const to = edge;
    const from = addDays(`${Number(to.slice(0, 4)) - 1}${to.slice(4) === "-02-29" ? "-02-28" : to.slice(4)}`, 1);
    if (blockersFor(book, { affects: "CASH_FLOW", from, to }).length === 0) {
      const l = livingIn(book, settings, from, to);
      living.TRAILING_12 = { cents: l.cents, label: "Last 12 months", detail: `Living expenses ${from} to ${to}, excluding tagged one-offs`, trail: l.trail };
    }
  }

  const firstBirth = book.persons.map((p) => settings.birthYears[p.id]).find((b) => b != null) ?? null;
  return {
    start,
    baseYear: base.year,
    currentYear,
    people,
    living,
    realizedReturn: x.nwReturn,
    taxYear,
    tax: { year: taxYear, standardDeduction: fp.standardDeduction.MFJ, brackets: fp.brackets.MFJ, ct: TAX_YEARS[taxYear]!.ct },
    dependents: x.dependents.map((d) => ({ name: d.name, age: Math.max(0, taxYear - d.birthYear) })),
    birthYear: firstBirth,
  };
}
