import { addDays } from "../../dates/isoDate.ts";
import type { AccountSubtype, BrokerageFacts, ParsedAccountSection, ParsedCheck, ParsedDocument, ParsedTransaction } from "../types.ts";
import { collapseSpaces, lines, parseMoney, parseMonthNameDate, trailingAmounts } from "../text.ts";

export const QUESTRADE_PARSER_ID = "questrade";
/** Bump when a change would read already-imported documents differently: they are read again on the next folder scan or launch. */
export const VERSION = 2;

export function detectQuestrade(text: string): boolean {
  return /Questrade, Inc\./.test(text) && /Balance changes/i.test(text) && /Current month FX rate/.test(text) && /Account #:/.test(text);
}

/** "Individual Tax-Free Savings Account (TFSA)" → account flavor and short name. */
function accountType(type: string): { subtype: AccountSubtype; name: string } {
  if (/\(TFSA\)/.test(type)) return { subtype: "OTHER", name: "TFSA" };
  if (/\(RRSP\)/.test(type)) return { subtype: "OTHER", name: "RRSP" };
  if (/\(RESP\)/.test(type)) return { subtype: "OTHER", name: "RESP" };
  if (/\bMargin\b/i.test(type)) return { subtype: "BROKERAGE", name: "Margin" };
  if (/\bCash\b/i.test(type)) return { subtype: "BROKERAGE", name: "Cash" };
  return { subtype: "OTHER", name: type.replace(/^Individual\s+/i, "") };
}

/** "1.2345" → 12345 (ten-thousandths), so conversion stays in integers. */
function rate4(token: string): number {
  const m = /^(\d+)\.(\d{1,4})$/.exec(token);
  if (!m) throw new Error(`Questrade: cannot read FX rate "${token}"`);
  return Number(m[1]) * 10_000 + Number(m[2]!.padEnd(4, "0"));
}

/**
 * Questrade converts at a rate it prints to four decimals: up to half a ten-thousandth per
 * dollar off, plus a cent of rounding. A swapped pair of rates (this month's for last
 * month's) is off by far more, so the cash check still tells them apart.
 */
const rateTolerance = (usdCents: number) => Math.ceil((Math.abs(usdCents) * 5) / 100_000) + 1;

const DATE = String.raw`[A-Z][a-z]+ \d{1,2}, \d{4}`;
const MONEY = String.raw`-?\$[\d,]+\.\d{2}`;

type Header = { periodEnd: string; priorEnd: string; closing: number | null; opening: number | null; pair: [number, number] | null };

/**
 * Page 1: the month's end and last month's, with both balances. The current layout prints
 * "Current month balance: $X (date)" and "Last month balance: $Y (date)"; the older one
 * (2019) prints the values and dates apart from their labels, so there the dates come from
 * "Current month: <date>" and the other date on page 1, and the balances only as a pair.
 */
function readHeader(text: string): Header {
  const current = new RegExp(String.raw`Current month balance:\s*(${MONEY})\s*\((${DATE})\)`).exec(text);
  const last = new RegExp(String.raw`Last month balance:\s*(${MONEY})\s*\((${DATE})\)`).exec(text);
  if (current && last) {
    const periodEnd = parseMonthNameDate(current[2]!);
    const priorEnd = parseMonthNameDate(last[2]!);
    if (!periodEnd || !priorEnd) throw new Error("Questrade: statement dates not readable");
    return { periodEnd, priorEnd, closing: parseMoney(current[1]!), opening: parseMoney(last[1]!), pair: null };
  }
  const page1 = text.split(/^-- 1 of \d+ --$/m)[0]!;
  const endText = new RegExp(`Current month: (${DATE})`).exec(page1)?.[1];
  const periodEnd = endText ? parseMonthNameDate(endText) : null;
  const dates = [...page1.matchAll(new RegExp(String.raw`^\((${DATE})\)$`, "gm"))].map((m) => parseMonthNameDate(m[1]!)!);
  const prior = dates.filter((d) => periodEnd && d < periodEnd);
  if (!periodEnd || !dates.includes(periodEnd) || prior.length !== 1) throw new Error("Questrade: current and last month dates not found");
  const values = [...page1.matchAll(new RegExp(`^(${MONEY})$`, "gm"))].map((m) => parseMoney(m[1]!)!);
  return { periodEnd, priorEnd: prior[0]!, closing: null, opening: null, pair: values.length === 2 ? [values[0]!, values[1]!] : null };
}

/**
 * The footer's two rates, CAD per USD. Current layout: "<value> <label>", as
 * "$1.2500 Previous month FX rate: $1.00 USD = CAD $1.2000 Current month FX rate: ...";
 * older: "Current month FX rate: $1.00 USD = $ 1.2000 CAD Previous month FX rate: $1.00 USD = $1.2500 CAD".
 */
function readRates(text: string): { current: string; previous: string } {
  const now = /\$([\d.]+)\s+Previous month FX rate: \$1\.00 USD = CAD\s+\$([\d.]+)\s+Current month FX rate: \$1\.00 USD = CAD/.exec(text);
  if (now) return { previous: now[1]!, current: now[2]! };
  const old = /Current month FX rate: \$1\.00 USD = \$\s?([\d.]+) CAD\s+Previous month FX rate: \$1\.00 USD = \$\s?([\d.]+) CAD/.exec(text);
  if (old) return { current: old[1]!, previous: old[2]! };
  throw new Error("Questrade: FX rates not found");
}

type Changes = { openingCad: number; depositsCad: number; withdrawalsCad: number; changeCad: number; closingCad: number };

/**
 * The check for a month whose change in balance is printed as a dash though the balance
 * moved, with no deposits or withdrawals printed: the "Money-weighted total return" for the
 * month (its first column, "(1.3)" for -1.3%), on the opening balance, must make the change,
 * to within the rounding of its one decimal. A deposit that went unprinted too would not
 * count in the return, so it fails. Null when the case, or a return to check it with, isn't there.
 */
function unprintedChange(all: string[], c: Changes): ParsedCheck | null {
  if (c.changeCad || c.depositsCad || c.withdrawalsCad || c.openingCad <= 0 || Math.abs(c.closingCad - c.openingCad) <= 1) return null;
  const printed = all.map((l) => /^Money-weighted total return\D? (\()?(\d+)\.(\d)\)? /.exec(l)).find(Boolean);
  if (!printed) return null;
  const perMille = (printed[1] ? -1 : 1) * (Number(printed[2]) * 10 + Number(printed[3]));
  return {
    label: "Change in balance isn't printed: the month's printed return on the opening balance makes it (CAD)",
    expectedCents: Math.round((c.openingCad * perMille) / 1000),
    actualCents: c.closingCad - c.openingCad,
    toleranceCents: Math.ceil(c.openingCad / 2000) + 1,
  };
}

/**
 * The Investment income table's year-to-date dividends and interest, combined in CAD: the
 * last column, whichever columns the layout prints. It ends at its unlabeled total, before
 * Investment expenses (margin interest paid, which is not income). Null when it isn't there.
 */
function readIncome(all: string[]): { dividends: number; interest: number } | null {
  const at = all.findIndex((l) => l === "Investment income");
  if (at < 0) return null;
  const income = { dividends: 0, interest: 0 };
  for (const l of all.slice(at + 1, at + 12)) {
    const { values, rest } = trailingAmounts(l);
    if (values.length < 4) continue;
    const ytd = values.at(-1)!;
    if (rest === "") return income.dividends + income.interest === ytd ? income : null;
    if (/^Dividends?$/.test(rest)) income.dividends = ytd;
    else if (rest === "Interest") income.interest = ytd;
    else return null; // a kind of income this doesn't know
  }
  return null;
}

/**
 * Questrade (Canada) monthly account statements, in the current layout and the older one
 * (2019): one account per statement (TFSA, RRSP, margin...), holding CAD and USD, with
 * every summary "Combined in CAD". Months end on the last business day, and the statement
 * prints last month's end, so periods chain exactly.
 *
 * The app keeps every figure in US dollars, so the statement's CAD figures are converted
 * with the statement's own printed rates ("$1.00 USD = CAD"): the opening at the previous
 * month's rate (which is what the previous statement closed at) and the closing and this
 * month's flows at the current month's. What the exchange rate does to the account's value
 * lands in growth, alongside the market change.
 *
 * The Balance Changes table gives the month's opening, deposits, withdrawals, change in
 * balance and closing (Questrade rounds each row, so they may add up a cent apart).
 * Deposits and withdrawals there count transfers of securities too, so they are the flows,
 * read as PERIOD rows; dividends, trades, FX conversions and interest only move value
 * inside the account and stay in growth. Commissions, fees and "other transactions" (fees
 * not categorized elsewhere) are the account's fees.
 *
 * Some months print a dash for a change in balance that wasn't zero. The month's printed
 * return then has to account for the change instead (see unprintedChange); if it doesn't,
 * the rows don't add up and the statement is held.
 *
 * A taxable account's year-to-date dividends and interest are its tax figures, converted at
 * this month's rate. Questrade prints no realized gains.
 *
 * Checks, all in CAD as printed: the Balance Changes rows add up; the Balances table and
 * the page-1 header agree with them; and the Cash table's CAD plus USD at each printed rate
 * makes its combined figure, which proves which printed rate is this month's.
 */
export function parseQuestrade(text: string): ParsedDocument {
  const all = lines(text).map(collapseSpaces);
  const warnings: string[] = [];

  const number = /Account #:[ \t]*(\d{6,})/.exec(text)?.[1] ?? /(\d{6,})\s+Account #:/.exec(text)?.[1];
  if (!number) throw new Error("Questrade: account number not found");
  const typeText = /Type:\s+([\s\S]+?)\s+(?:Account opened:|Currency:)/.exec(text)?.[1];
  if (!typeText) throw new Error("Questrade: account type not found");
  const { subtype, name } = accountType(collapseSpaces(typeText));
  const label = `Questrade ${name} ••${number.slice(-4)}`;

  const header = readHeader(text);
  const periodEnd = header.periodEnd;
  const periodStart = addDays(header.priorEnd, 1);
  const fx = readRates(text);
  const prevRate = rate4(fx.previous);
  const rate = rate4(fx.current);
  const toUsd = (cad: number, r: number) => Math.round((cad * 10_000) / r);
  const usdAtRate = (usd: number, r: number) => Math.round((usd * r) / 10_000);

  // ---- Balance Changes: the first column is the current month ----
  const changesAt = all.findIndex((l) => /^Balance changes$/i.test(l));
  if (changesAt < 0) throw new Error("Questrade: Balance Changes table not found");
  const changeRow = (row: RegExp): number => {
    const l = all.slice(changesAt, changesAt + 12).find((x) => row.test(x));
    const v = l ? trailingAmounts(l).values : [];
    if (v.length !== 4) throw new Error(`Questrade: Balance Changes row ${row.source} not readable`);
    return v[0]!;
  };
  const openingCad = changeRow(/^Opening balance /);
  const depositsCad = changeRow(/^Deposits /);
  const withdrawalsCad = changeRow(/^Withdrawals /);
  const changeCad = changeRow(/^Change in balance\S* /);
  const closingCad = changeRow(/^Closing balance /);

  const checks: ParsedCheck[] = [
    unprintedChange(all, { openingCad, depositsCad, withdrawalsCad, changeCad, closingCad }) ?? { label: "Opening + deposits + withdrawals + change in balance = closing (CAD)", expectedCents: closingCad, actualCents: openingCad + depositsCad + withdrawalsCad + changeCad, toleranceCents: 1 },
  ];
  if (header.closing != null && header.opening != null) {
    checks.push({ label: "Page-1 current month balance = closing (CAD)", expectedCents: closingCad, actualCents: header.closing });
    checks.push({ label: "Page-1 last month balance = opening (CAD)", expectedCents: openingCad, actualCents: header.opening });
  } else if (header.pair) {
    // The older layout prints page 1's two balances apart from their labels: check them as a pair.
    checks.push({ label: "Page-1 balances: the lower = the lower of opening and closing (CAD)", expectedCents: Math.min(openingCad, closingCad), actualCents: Math.min(...header.pair) });
    checks.push({ label: "Page-1 balances: the higher = the higher of opening and closing (CAD)", expectedCents: Math.max(openingCad, closingCad), actualCents: Math.max(...header.pair) });
  } else warnings.push(`${label}: page-1 balances not found`);

  // Balances table: its unlabeled total row is "current owned, borrowed, total, previous owned, borrowed, total".
  const balancesAt = all.findIndex((l) => l === "Balances");
  const balancesTotal = balancesAt >= 0 ? all.slice(balancesAt, balancesAt + 20).find((l) => /^[-(\d]/.test(l) && trailingAmounts(l).values.length === 6 && trailingAmounts(l).rest === "") : undefined;
  if (balancesTotal) {
    const v = trailingAmounts(balancesTotal).values;
    checks.push({ label: "Balances table total = closing (CAD)", expectedCents: closingCad, actualCents: v[2]! });
    checks.push({ label: "Balances table previous total = opening (CAD)", expectedCents: openingCad, actualCents: v[5]! });
  } else warnings.push(`${label}: Balances table total not found`);

  // Cash table: "CAD USD Combined | CAD USD Combined" (the older layout wraps it over three
  // lines), an "Owned" row, maybe "Borrowed", then the unlabeled total. Proves the rates.
  const cashAt = all.findIndex((l, i) => /^CAD USD Combined in\b/.test(l) && all.slice(i + 1, i + 4).some((x) => /^Owned /.test(x)));
  const cashTotal = cashAt >= 0 ? all.slice(cashAt + 1, cashAt + 7).find((l) => trailingAmounts(l).values.length === 6 && trailingAmounts(l).rest === "") : undefined;
  if (cashTotal) {
    const [cad, usd, combined, prevCad, prevUsd, prevCombined] = trailingAmounts(cashTotal).values as [number, number, number, number, number, number];
    checks.push({ label: "Cash: CAD + USD at the current month's rate = combined (CAD)", expectedCents: combined, actualCents: cad + usdAtRate(usd, rate), toleranceCents: rateTolerance(usd) });
    checks.push({ label: "Cash: CAD + USD at the previous month's rate = combined (CAD)", expectedCents: prevCombined, actualCents: prevCad + usdAtRate(prevUsd, prevRate), toleranceCents: rateTolerance(prevUsd) });
  } else warnings.push(`${label}: Cash table not found, so the FX rates were not cross-checked`);

  // Cash changes, current month combined column (the third value): commissions and fees.
  const cashChangesAt = all.findIndex((l) => l === "Cash changes");
  const cashChange = (row: RegExp, column = 2): number => {
    if (cashChangesAt < 0) return 0;
    const l = all.slice(cashChangesAt, cashChangesAt + 25).find((x) => row.test(x));
    const v = l ? trailingAmounts(l).values : [];
    return v.length === 6 ? v[column]! : 0;
  };
  const chargesCad = cashChange(/^Commission\S* /) + cashChange(/^Fees And Rebates /) + cashChange(/^Other transactions\S* /);
  const feesCad = Math.min(0, chargesCad);

  // ---- Flows, in USD at this month's rate ----
  const transactions: ParsedTransaction[] = [];
  const flow = (cad: number, description: string) => {
    if (!cad) return;
    transactions.push({ date: periodEnd, datePrecision: "PERIOD", description, amountCents: toUsd(cad, rate), section: description, detail: `CAD ${(cad / 100).toFixed(2)} at ${fx.current} CAD per USD` });
  };
  flow(depositsCad, "Deposits");
  flow(withdrawalsCad, "Withdrawals");
  if (transactions.length) warnings.push(`${label}: deposits and withdrawals are read from the month's Balance Changes total, dated at the period end and converted at the statement's month-end rate`);

  // ---- Tax figures of a taxable account, year to date ----
  const brokerageFacts: BrokerageFacts[] = [];
  if (subtype === "BROKERAGE") {
    const earned = readIncome(all);
    if (earned) checks.push({ label: "Investment income dividends = Cash changes dividends, year to date (CAD)", expectedCents: cashChange(/^Dividends\S* /, 5), actualCents: earned.dividends });
    else warnings.push(`${label}: Investment income table not found, so its tax figures were not read`);
    if (cashChange(/^Sales /)) warnings.push(`${label}: securities were sold — Questrade statements don't print realized gains, so they aren't counted until the tax slip`);
    brokerageFacts.push({
      accountNumber: number,
      ownerLine: all[all.findIndex((l) => /^Account #: \d/.test(l)) - 1] ?? "",
      kind: "TAXABLE",
      periodStart,
      periodEnd,
      isYearEnd: false,
      isChet: false,
      endingValue: toUsd(closingCad, rate),
      income: earned && { dividends: toUsd(earned.dividends, rate), interest: toUsd(earned.interest, rate), capGainDistShort: 0, capGainDistLong: 0, taxExempt: 0, taxDeferred: 0 },
      realized: null,
      incomeRows: [],
      distributions: [],
      contributionsYtd: null,
    });
  }

  const openingCents = toUsd(openingCad, prevRate);
  const closingCents = toUsd(closingCad, rate);
  const feesCents = toUsd(feesCad, rate);
  const flows = transactions.reduce((a, t) => a + t.amountCents, 0);

  const section: ParsedAccountSection = {
    institution: "Questrade",
    accountNumber: number,
    accountName: `Questrade ${name}`,
    kind: "INVESTMENT",
    subtype,
    periodStart,
    periodEnd,
    openingBalanceCents: openingCents,
    closingBalanceCents: closingCents,
    growthCents: closingCents - openingCents - flows - feesCents,
    // Printed in CAD: in US dollars, growth is what the converted balances leave after the flows.
    growthFromBalances: true,
    feesCents,
    transactions,
    checks,
  };

  return {
    parserId: QUESTRADE_PARSER_ID,
    parserVersion: VERSION,
    institution: "Questrade",
    kind: "STATEMENT",
    title: `Questrade ${name} statement`,
    periodStart,
    periodEnd,
    sections: [section],
    brokerageFacts,
    warnings,
  };
}
