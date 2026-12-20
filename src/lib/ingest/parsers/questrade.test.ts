import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pdfsUnder } from "../../statements/folderWalk";
import { PARSERS, parseStatementText } from "./index";
import { detectQuestrade, parseQuestrade } from "./questrade";

/** Made-up values throughout: Pat Example, account 40001234, invented rates and balances. */
type Opts = {
  type?: string;
  current?: string;
  last?: string;
  prevRate?: string;
  rate?: string;
  opening?: string;
  deposits?: string;
  withdrawals?: string;
  change?: string;
  closing?: string;
  cash?: string;
  fees?: string;
  /** The month's printed return, and the rows of the Investment income and Cash changes tables. */
  monthReturn?: string;
  income?: string[];
  cashChanges?: string[];
};

const fixture = (o: Opts = {}) => {
  const {
    type = "Individual Tax-Free Savings Account (TFSA)",
    current = "April 30, 2031",
    last = "March 31, 2031",
    prevRate = "1.2500",
    rate = "1.2000",
    opening = "2,250.00",
    deposits = "-",
    withdrawals = "-",
    change = "(40.00)",
    closing = "2,210.00",
    // CAD 1,000.00 + USD 1,000.00: 2,200.00 at 1.2000, 2,250.00 at 1.2500.
    cash = "1,000.00 1,000.00 2,200.00 1,000.00 1,000.00 2,250.00",
    fees = "- - - - - -",
    monthReturn,
    income = [],
    cashChanges = [],
  } = o;
  const footer = `40001234\tAccount #:\nPage 1 of 9\n${current}\tCurrent month:\t$${prevRate}\tPrevious month FX rate: $1.00 USD = CAD\t$${rate}\tCurrent month FX rate: $1.00 USD = CAD\n©Questrade, Inc. All rights reserved.`;
  return [
    "ACCOUNT",
    "STATEMENT",
    `Current month balance: $${closing}`,
    `(${current})`,
    `Last month balance: $${opening}`,
    `(${last})`,
    "PAT EXAMPLE",
    `Account #: 40001234 Current month: ${current}`,
    "100 EXAMPLE ST SPRINGFIELD",
    `ON A1A 1A1 Type: ${type.replace(" (", "\n(")} Account opened: May 1, 2020`,
    "Currency: CAD/USD Dealer: Questrade, Inc.",
    footer,
    "Balances",
    "Combined in (CAD)¹",
    `■ Cash ${closing} - ${closing} ${opening} - ${opening}`,
    `${closing} - ${closing} ${opening} - ${opening}`,
    footer,
    "Balance Changes",
    "Combined in (CAD)¹",
    "CURRENT MONTH YEAR TO DATE LAST YEAR SINCE OPENED",
    `Opening balance ${opening} 2,000.00 1,900.00 -`,
    `Deposits ${deposits} - - 5,000.00`,
    `Withdrawals ${withdrawals} - - (3,000.00)`,
    `Change in balance² ${change} 10.00 20.00 210.00`,
    `Closing balance ${closing} 2,210.00 2,000.00 2,210.00`,
    footer,
    "Cash",
    "CURRENT MONTH PREVIOUS MONTH",
    "CAD USD Combined in CAD¹ CAD USD Combined in CAD¹",
    `Owned ${cash}`,
    cash,
    "Cash changes",
    "CURRENT MONTH YEAR TO DATE",
    "Commission² - - - - - -",
    `Fees And Rebates ${fees}`,
    "Other transactions² - - - - - -",
    ...cashChanges,
    footer,
    ...(monthReturn ? ["Investment return", `Money-weighted total return² ${monthReturn} 2.0 3.0 4.0 5.0 6.0`, footer] : []),
    ...(income.length ? ["Investment income", "CURRENT MONTH YEAR TO DATE", "Earned CAD USD Combined in", ...income, footer] : []),
  ].join("\n");
};

/** The older layout: page-1 values apart from their labels, other footer wording, a wrapped cash header. */
const oldFixture = (o: { prevRate?: string; rate?: string; change?: string } = {}) => {
  const { prevRate = "1.2500", rate = "1.2000", change = "(40.00)" } = o;
  const footer = `Page 1 of 9\t©Questrade, Inc. All rights reserved.\nCurrent month FX rate: $1.00 USD = $ ${rate} CAD Previous month FX rate: $1.00 USD = $${prevRate} CAD Account: 40001234 Current month: April 30, 2031`;
  return [
    "$2,250.00",
    "Current month balance:",
    "(April 30, 2031)",
    "(March 31, 2031)",
    "$2,210.00",
    "Last month balance:",
    "ACCOUNT STATEMENT",
    "Current month: April 30, 2031",
    "Account opened: May 1, 2020",
    "Dealer: Questrade, Inc.",
    "PAT EXAMPLE",
    "Account #: 40001234",
    "Type: Individual Margin",
    "Currency: CAD/USD",
    footer,
    "-- 1 of 9 --",
    "SUMMARY",
    "Balances",
    "Combined in (CAD)¹",
    "Cash 2,210.00 - 2,210.00 2,250.00 - 2,250.00",
    "2,210.00 - 2,210.00 2,250.00 - 2,250.00",
    footer,
    "Balance changes",
    "01. SUMMARY",
    "Combined in (CAD)¹",
    "CURRENT MONTH YEAR TO DATE LAST YEAR SINCE OPENED",
    "Opening balance 2,250.00 2,000.00 - -",
    "Deposits - - 1,000.00 1,000.00",
    "Withdrawals - - (500.00) (500.00)",
    `Change in balance² ${change} 10.00 20.00 210.00`,
    "Closing balance 2,210.00 2,210.00 2,000.00 2,210.00",
    footer,
    "Cash",
    "CAD USD Combined in",
    "CAD¹ CAD USD Combined in",
    "CAD¹",
    "Owned 1,000.00 1,000.00 2,200.00 1,000.00 1,000.00 2,250.00",
    "1,000.00 1,000.00 2,200.00 1,000.00 1,000.00 2,250.00",
    footer,
  ].join("\n");
};

describe("Questrade statements", () => {
  it("reads the older layout too, with the same figures and checks", () => {
    const doc = parseQuestrade(oldFixture());
    const s = doc.sections[0]!;
    expect([s.accountNumber, s.accountName, s.periodStart, s.periodEnd]).toEqual(["40001234", "Questrade Margin", "2031-04-01", "2031-04-30"]);
    expect([s.openingBalanceCents, s.closingBalanceCents]).toEqual([180_000, 184_167]);
    expect(s.checks.length).toBe(7);
    for (const c of s.checks) expect(Math.abs(c.expectedCents - c.actualCents), c.label).toBeLessThanOrEqual(c.toleranceCents ?? 0);
    expect(PARSERS.filter((p) => p.detect(oldFixture())).map((p) => p.id)).toEqual(["questrade"]);
    const fails = (text: string) => parseQuestrade(text).sections[0]!.checks.some((c) => Math.abs(c.expectedCents - c.actualCents) > (c.toleranceCents ?? 0));
    expect(fails(oldFixture({ change: "(45.00)" }))).toBe(true);
    expect(fails(oldFixture({ rate: "1.2500", prevRate: "1.2000" }))).toBe(true);
  });

  it("reads a quiet month in US dollars at the statement's own rates, every check tying", () => {
    const doc = parseQuestrade(fixture());
    const s = doc.sections[0]!;
    expect([doc.periodStart, doc.periodEnd]).toEqual(["2031-04-01", "2031-04-30"]);
    expect([s.accountNumber, s.accountName, s.subtype, s.kind]).toEqual(["40001234", "Questrade TFSA", "OTHER", "INVESTMENT"]);
    // CAD 2,250.00 at last month's 1.25 = USD 1,800.00; CAD 2,210.00 at this month's 1.20 = USD 1,841.67.
    expect([s.openingBalanceCents, s.closingBalanceCents]).toEqual([180_000, 184_167]);
    expect(s.growthCents).toBe(4_167);
    expect(s.growthFromBalances).toBe(true);
    expect(s.transactions).toEqual([]);
    expect(s.checks.length).toBe(7);
    for (const c of s.checks) expect(Math.abs(c.expectedCents - c.actualCents), c.label).toBeLessThanOrEqual(c.toleranceCents ?? 0);
  });

  it("closes at exactly what the next statement opens at", () => {
    const march = parseQuestrade(fixture({ current: "March 31, 2031", last: "February 28, 2031", rate: "1.2500", prevRate: "1.2400", opening: "2,240.00", change: "10.00", closing: "2,250.00", cash: "1,000.00 1,000.00 2,250.00 1,000.00 1,000.00 2,240.00" }));
    const april = parseQuestrade(fixture());
    expect(march.sections[0]!.closingBalanceCents).toBe(april.sections[0]!.openingBalanceCents);
    expect(april.periodStart).toBe("2031-04-01");
  });

  it("turns the month's deposits and withdrawals into PERIOD rows, and fees into fees", () => {
    const doc = parseQuestrade(
      fixture({ type: "Individual Margin", deposits: "600.00", withdrawals: "(120.00)", change: "(10.00)", closing: "2,720.00", fees: "(12.00) - (12.00) (12.00) - (12.00)" }),
    );
    const s = doc.sections[0]!;
    expect([s.accountName, s.subtype]).toEqual(["Questrade Margin", "BROKERAGE"]);
    expect(s.transactions.map((t) => [t.date, t.datePrecision, t.description, t.amountCents])).toEqual([
      ["2031-04-30", "PERIOD", "Deposits", 50_000],
      ["2031-04-30", "PERIOD", "Withdrawals", -10_000],
    ]);
    expect(s.feesCents).toBe(-1_000);
    expect(s.openingBalanceCents + 40_000 + s.feesCents + s.growthCents).toBe(s.closingBalanceCents);
    expect(doc.warnings.some((w) => /Balance Changes total/.test(w))).toBe(true);
  });

  it("holds a statement whose rows don't add up, or whose rates are the wrong way round", () => {
    const fails = (text: string) => parseQuestrade(text).sections[0]!.checks.some((c) => Math.abs(c.expectedCents - c.actualCents) > (c.toleranceCents ?? 0));
    expect(fails(fixture())).toBe(false);
    expect(fails(fixture({ change: "(45.00)" }))).toBe(true);
    expect(fails(fixture({ rate: "1.2500", prevRate: "1.2000" }))).toBe(true);
  });

  it("takes a change in balance printed as a dash only when the month's printed return makes it", () => {
    const failed = (o: Opts) => parseQuestrade(fixture(o)).sections[0]!.checks.filter((c) => Math.abs(c.expectedCents - c.actualCents) > (c.toleranceCents ?? 0)).map((c) => c.label);
    // 2,250.00 to 2,210.00 is -1.8%.
    expect(failed({ change: "-", monthReturn: "(1.8)" })).toEqual([]);
    expect(parseQuestrade(fixture({ change: "-", monthReturn: "(1.8)" })).sections[0]!.growthCents).toBe(4_167);
    // No return to check it with, another return, or one of the other sign: held.
    expect(failed({ change: "-" })).toHaveLength(1);
    expect(failed({ change: "-", monthReturn: "(0.4)" })).toHaveLength(1);
    expect(failed({ change: "-", monthReturn: "1.8" })).toHaveLength(1);
    // A printed change that doesn't add up is never excused by the return.
    expect(failed({ change: "(45.00)", monthReturn: "(1.8)" })).toHaveLength(1);
    // Nor is a month with a deposit printed.
    expect(failed({ change: "-", deposits: "10.00", monthReturn: "(1.8)" })).toHaveLength(1);
  });

  it("reads a taxable account's year-to-date dividends and interest, in US dollars", () => {
    const cashChanges = ["Dividends² 6.00 - 6.00 24.00 - 24.00", "Sales 90.00 - 90.00 90.00 - 90.00"];
    const income = ["Dividend 6.00 6.00 24.00 24.00", "Interest - - 12.00 12.00", "6.00 6.00 36.00 36.00", "Investment expenses", "Interest - - 99.00 99.00", "- - 99.00 99.00"];
    const doc = parseQuestrade(fixture({ type: "Individual Margin", income, cashChanges }));
    expect(doc.brokerageFacts).toHaveLength(1);
    const f = doc.brokerageFacts![0]!;
    expect([f.kind, f.ownerLine, f.accountNumber, f.periodEnd]).toEqual(["TAXABLE", "PAT EXAMPLE", "40001234", "2031-04-30"]);
    expect(f.income).toEqual({ dividends: 2_000, interest: 1_000, capGainDistShort: 0, capGainDistLong: 0, taxExempt: 0, taxDeferred: 0 });
    expect(f.realized).toBeNull();
    expect(doc.warnings.some((w) => /don't print realized gains/.test(w))).toBe(true);
    const tie = (d: typeof doc) => d.sections[0]!.checks.find((c) => /Investment income dividends/.test(c.label))!;
    expect([tie(doc).expectedCents, tie(doc).actualCents]).toEqual([2_400, 2_400]);
    // The older layout's six columns and its "Dividends" label.
    const old = parseQuestrade(fixture({ type: "Individual Margin", income: ["Dividends 6.00 - 6.00 24.00 - 24.00", "6.00 - 6.00 24.00 - 24.00"], cashChanges }));
    expect(old.brokerageFacts![0]!.income).toMatchObject({ dividends: 2_000, interest: 0 });
  });

  it("leaves tax figures unread, and says so, when the table is missing or has an unfamiliar row", () => {
    for (const income of [[], ["Royalties - - 5.00 5.00", "- - 5.00 5.00"]]) {
      const doc = parseQuestrade(fixture({ type: "Individual Margin", income }));
      expect(doc.brokerageFacts![0]!.income).toBeNull();
      expect(doc.warnings.some((w) => /tax figures were not read/.test(w))).toBe(true);
    }
    // A registered account has none to read.
    expect(parseQuestrade(fixture()).brokerageFacts).toEqual([]);
  });

  it("is found by the registry, and no other parser claims it", () => {
    const text = fixture();
    expect(detectQuestrade(text)).toBe(true);
    expect(PARSERS.filter((p) => p.detect(text)).map((p) => p.id)).toEqual(["questrade"]);
    const out = parseStatementText(text);
    expect(out.ok && out.parserId).toBe("questrade");
  });
});

describe("folders marked to be ignored", () => {
  const root = mkdtempSync(path.join(tmpdir(), "folder-walk-"));
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("leave their PDFs, and their subfolders', out of the scan", () => {
    for (const d of ["Broker/Mine", "Broker/Theirs/Old"]) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, "Broker/Mine/2031-04.pdf"), "");
    writeFileSync(path.join(root, "Broker/Mine/notes.txt"), "");
    writeFileSync(path.join(root, "Broker/Theirs/2031-04.pdf"), "");
    writeFileSync(path.join(root, "Broker/Theirs/Old/2030-04.PDF"), "");
    expect(pdfsUnder(root).length).toBe(3);
    writeFileSync(path.join(root, "Broker/Theirs/.ignore"), "");
    expect(pdfsUnder(root).map((p) => path.relative(root, p).split(path.sep).join("/"))).toEqual(["Broker/Mine/2031-04.pdf"]);
  });
});
