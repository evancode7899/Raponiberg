import type { K1DetailsFile } from "../tax/k1DetailStore.ts";
import { TAX_DOCS_VERSION } from "../taxdocs/store.ts";
import type { FederalKey, FiledReturn, K1Form, StateKey, TaxDocsFile } from "../taxdocs/types.ts";

/**
 * The demo household's 2025 tax documents, as if scanned from a tax folder: the joint
 * federal and Connecticut returns, and a small K-1 from a made-up investment partnership
 * with what its attached statement says.
 *
 * The returns' figures are written out, not worked out from the app's own: like a real
 * return they are separate evidence, so a change to the tax engine that moves 2025 shows as
 * a difference on Taxes › Filed return (generate.test.ts holds them to their own
 * arithmetic). Changing what the demo household earned in 2025 means filing it again here.
 */
const EIN = "00-1234567";
const PARTNERSHIP = "Juniper Lane Growth Partners II LP";

const k1: K1Form = {
  partnership: PARTNERSHIP,
  ein: EIN,
  partner: "ALEX RIVERA",
  limitedPartner: true,
  final: false,
  periodStart: "2025-01-01",
  periodEnd: "2025-12-31",
  ordinaryBusiness: 0,
  rentalRealEstate: 0,
  otherRental: 0,
  guaranteedPayments: 0,
  interest: 124_000,
  ordinaryDividends: 386_000,
  qualifiedDividends: 310_000,
  royalties: 0,
  shortTermGain: 0,
  longTermGain: 1_430_000,
  section1231: 0,
  foreignTax: 0,
  guaranteedCapital: 0,
  guaranteedTotal: 0,
  dividendEquivalents: 0,
  collectibles28: 0,
  unrecaptured1250: 0,
  coded: [
    { box: "13", code: "L", cents: 85_000, statement: false },
    { box: "20", code: "A", cents: 510_000, statement: false },
  ],
  k3Attached: false,
  amended: false,
  generalPartner: false,
  publiclyTraded: false,
  multipleActivities: false,
  share: { profit: 0.0125, loss: 0.0125, capital: 0.0125 },
  capital: { beginning: 21_500_000, contributed: 0, netIncome: 1_855_000, withdrawals: 1_200_000, ending: 22_155_000 },
};

const dollars = <K extends string>(d: Partial<Record<K, number>>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, (v as number) * 100])) as Partial<Record<K, number>>;

const FEDERAL_LINES: FederalKey[] = [
  "wages", "taxExemptInterest", "taxableInterest", "qualifiedDividends", "ordinaryDividends", "iraDistributions", "iraTaxable", "pensionsTaxable", "capitalGain", "additionalIncome", "totalIncome",
  "adjustments", "agi", "deduction", "qbiDeduction", "taxableIncome", "tax", "amt", "childCredit", "otherCredits", "otherTaxes", "additionalMedicareTax", "niit", "totalTax", "w2Withholding",
  "otherWithholding", "estimatedPayments", "excessSsCredit", "refundableCredits", "totalPayments", "refund", "appliedToNextYear", "amountOwed", "penalty", "hsaDeduction", "hsaEmployer", "section199aDividends",
];
const STATE_LINES: StateKey[] = [
  "federalAgi", "stateAgi", "sourceIncome", "incomePercentage", "taxBeforeAllocation", "incomeTax", "otherStateCredit", "cityTax", "totalTax", "withheld", "cityWithheld", "estimatedPayments",
  "totalPayments", "refund", "amountOwed", "usObligationSubtraction", "chet",
];
/** Every line of the summary: the ones filled in, the rest blank as the form leaves them. */
const summary = <K extends string>(keys: K[], filled: Partial<Record<K, number>>) => Object.fromEntries(keys.map((k) => [k, filled[k] ?? null])) as Record<K, number | null>;

const federal: FiledReturn = {
  jurisdiction: "FEDERAL",
  form: "1040",
  filingStatus: "MFJ",
  printedOn: "2026-04-10",
  movedOn: null,
  lines: [],
  otherIncome: [],
  federal: summary(
    FEDERAL_LINES,
    dollars<FederalKey>({
      wages: 1_936_330,
      taxableInterest: 14_302,
      qualifiedDividends: 52_810,
      ordinaryDividends: 91_090,
      capitalGain: 204_976,
      totalIncome: 2_246_698,
      agi: 2_246_698,
      deduction: 31_500,
      taxableIncome: 2_215_198,
      tax: 699_862,
      otherTaxes: 27_394,
      additionalMedicareTax: 15_600,
      niit: 11_794,
      totalTax: 727_256,
      w2Withholding: 461_419,
      otherWithholding: 14_250,
      estimatedPayments: 120_000,
      totalPayments: 595_669,
      amountOwed: 131_587,
      hsaEmployer: 8_550,
    }),
  ),
  state: null,
};

const connecticut: FiledReturn = {
  jurisdiction: "CT",
  form: "CT-1040",
  filingStatus: "MFJ",
  printedOn: "2026-04-10",
  movedOn: null,
  lines: [],
  otherIncome: [],
  federal: null,
  state: summary(
    STATE_LINES,
    dollars<StateKey>({
      federalAgi: 2_246_698,
      usObligationSubtraction: 8_404,
      stateAgi: 2_238_294,
      taxBeforeAllocation: 156_357,
      incomeTax: 156_357,
      totalTax: 156_357,
      withheld: 135_350,
      estimatedPayments: 15_000,
      totalPayments: 150_350,
      amountOwed: 6_007,
    }),
  ),
};

/** What each return says was owed at filing: what checking pays on April 15, 2026 (generate.ts). */
export const DEMO_FEDERAL_OWED = federal.federal!.amountOwed!;
export const DEMO_CT_OWED = connecticut.state!.amountOwed!;

export function demoTaxDocs(): { docs: TaxDocsFile; k1Details: K1DetailsFile } {
  return {
    docs: {
      version: TAX_DOCS_VERSION,
      scannedAt: "2026-04-20T12:00:00.000Z",
      folder: "Tax documents",
      docs: [
        { id: "demo-1040-2025", file: "2025/2025 Federal return.pdf", duplicates: [], year: 2025, kind: "RETURN_FEDERAL", superseded: null, names: ["ALEX RIVERA", "JORDAN RIVERA"], parsed: { kind: "RETURN_FEDERAL", ret: federal }, warnings: [] },
        { id: "demo-ct-2025", file: "2025/2025 Connecticut return.pdf", duplicates: [], year: 2025, kind: "RETURN_CT", superseded: null, names: ["ALEX RIVERA", "JORDAN RIVERA"], parsed: { kind: "RETURN_CT", ret: connecticut }, warnings: [] },
        { id: "demo-k1-2025", file: "2025/Juniper Lane K-1.pdf", duplicates: [], year: 2025, kind: "K1", superseded: null, names: ["ALEX RIVERA"], parsed: { kind: "K1", k1 }, warnings: [] },
      ],
      errors: [],
    },
    k1Details: {
      version: 1,
      k1s: [
        {
          ein: EIN,
          year: 2025,
          partnership: PARTNERSHIP,
          owner: "alex",
          activity: "INVESTOR_FUND",
          lines: [
            { box: "13", code: "L", label: "Portfolio deductions", cents: -85_000, treatment: "PORTFOLIO_DEDUCTION_NOT_DEDUCTIBLE" },
            { box: "20", code: "A", label: "Investment income", cents: 510_000, treatment: "INFORMATION_ONLY" },
          ],
          readFrom: "2025/Juniper Lane K-1.pdf",
        },
      ],
    },
  };
}
