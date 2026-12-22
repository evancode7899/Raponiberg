import { describe, expect, it } from "vitest";
import { stubChecks } from "../ingest/payroll/checks";
import { sumPositions } from "../ingest/holdings/types";
import { validateSection } from "../ingest/validate";
import { generateDemoData } from "./generate";

describe("demo household", () => {
  const data = generateDemoData();
  const sections = data.documents.flatMap((d) => d.sections);
  const stubs = data.documents.flatMap((d) => d.payStubs ?? []);

  it("is the same every time", () => {
    expect(JSON.stringify(generateDemoData())).toBe(JSON.stringify(data));
  });

  it("covers January 2025 through June 2026, every account every month", () => {
    const byAccount = new Map<string, string[]>();
    for (const s of sections) byAccount.set(s.accountNumber, [...(byAccount.get(s.accountNumber) ?? []), s.periodStart]);
    expect(byAccount.size).toBe(9);
    for (const starts of byAccount.values()) {
      expect(starts).toHaveLength(18);
      expect(starts[0]).toBe("2025-01-01");
      expect(starts.at(-1)).toBe("2026-06-01");
    }
  });

  it("every statement ties out and opens where the last one closed", () => {
    for (const s of sections) expect(validateSection(s).problems.concat(validateSection(s).deltaCents ? ["delta"] : [])).toEqual([]);
    const last = new Map<string, number>();
    for (const s of sections) {
      if (last.has(s.accountNumber)) expect(s.openingBalanceCents).toBe(last.get(s.accountNumber));
      last.set(s.accountNumber, s.closingBalanceCents);
    }
  });

  it("every pay stub proves itself, and pay is about $2M a year", () => {
    expect(stubs.length).toBeGreaterThan(70);
    for (const s of stubs) expect(stubChecks(s).filter((c) => !c.ok)).toEqual([]);
    const lastOf2025 = (employee: string) => stubs.filter((s) => s.employee === employee && s.payDate.startsWith("2025")).at(-1)!;
    const gross = ["ALEX RIVERA", "JORDAN RIVERA"].reduce((t, e) => t + lastOf2025(e).printed.grossYtd!, 0);
    expect(gross).toBeGreaterThan(190_000_000);
    expect(gross).toBeLessThan(210_000_000);
  });

  it("holdings add up to the balance they describe", () => {
    for (const d of data.documents) for (const h of d.holdings ?? []) expect(sumPositions(h.positions)).toBe(h.printedTotalCents);
  });

  it("fills the family HSA each year from pay, and every dollar arrives in the account", () => {
    const line = (s: (typeof stubs)[number], kind: string) => s.lines.find((l) => l.kind === kind);
    const last = stubs.filter((s) => s.employee === "ALEX RIVERA" && s.payDate.startsWith("2025")).at(-1)!;
    expect(line(last, "HSA")!.ytd! + line(last, "EMPLOYER_HSA")!.ytd!).toBe(855_000);
    const fromPay = stubs.reduce((t, s) => t + (line(s, "HSA")?.current ?? 0) + (line(s, "EMPLOYER_HSA")?.current ?? 0), 0);
    const arrived = sections.filter((s) => s.subtype === "HSA").reduce((t, s) => t + s.transactions.reduce((n, x) => n + x.amountCents, 0), 0);
    expect(arrived).toBe(fromPay);
  });

  it("filed 2025 returns that add up, whose balances checking paid in April 2026", () => {
    const rets = data.tax!.docs.docs.flatMap((d) => ("ret" in d.parsed ? [d.parsed.ret] : []));
    const f = rets.find((r) => r.jurisdiction === "FEDERAL")!.federal!;
    const c = rets.find((r) => r.jurisdiction === "CT")!.state!;
    expect(f.wages! + f.taxableInterest! + f.ordinaryDividends! + f.capitalGain!).toBe(f.totalIncome);
    expect(f.agi! - f.deduction!).toBe(f.taxableIncome);
    expect(f.tax! + f.otherTaxes!).toBe(f.totalTax);
    expect(f.w2Withholding! + f.otherWithholding! + f.estimatedPayments!).toBe(f.totalPayments);
    expect(f.totalTax! - f.totalPayments!).toBe(f.amountOwed);
    expect(c.federalAgi! - c.usObligationSubtraction!).toBe(c.stateAgi);
    expect(c.totalTax! - c.withheld! - c.estimatedPayments!).toBe(c.amountOwed);
    const paid = (payee: string) => sections.flatMap((s) => s.transactions).filter((t) => t.description === payee && t.date.startsWith("2026-04")).map((t) => -t.amountCents);
    expect(paid("IRS USATAXPYMT")).toEqual([f.amountOwed]);
    expect(paid("CT DRS TAX PAYMENT")).toEqual([c.amountOwed]);
  });

  it("has no filed return for a household drawn another way", () => {
    expect(generateDemoData({ seed: 7, through: "2025-03" }).tax).toBeNull();
  });

  it("keeps its first months the same when it runs through more of them", () => {
    const longer = generateDemoData({ through: "2026-11" });
    expect(longer.documents.slice(0, data.documents.length)).toEqual(data.documents);
  });

  it("ends near $10M", () => {
    const total = Object.values(data.closing).reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(950_000_000);
    expect(total).toBeLessThan(1_050_000_000);
  });
});
