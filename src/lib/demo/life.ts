import type { InsuranceDoc, TermPolicy } from "../insurance/types.ts";

/**
 * The demo household's term life policy, as if read from its packet: made up, on Alex, paid
 * once a year from checking each May ("PROTECTIVE LIFE INSURANCE", generate.ts) with the
 * insurer's notice before it. The Insurance page matches the premiums to its policy years.
 */
export const DEMO_LIFE_PREMIUM = 184_500;
const POLICY = "EX-0012345";
const INSURER = "Protective Life Insurance Company";
const ISSUED = 2023;
const LEVEL_YEARS = 20;
const LAST_AGE = 95;
const ISSUE_AGE = 38;
const FACE = 200_000_000;

const day = (year: number) => `${year}-05-10`;

function policy(): TermPolicy {
  return {
    kind: "TERM_LIFE",
    insurer: INSURER,
    brand: null,
    product: "Example Term 20",
    policyNumber: POLICY,
    insured: "Alex Rivera",
    owner: "Alex Rivera",
    state: "Connecticut",
    issueDate: day(ISSUED),
    issueAge: ISSUE_AGE,
    premiumClass: "Preferred Non-Tobacco",
    faceCents: FACE,
    annualPremiumCents: DEMO_LIFE_PREMIUM,
    policyFeeCents: 7_500,
    levelYears: LEVEL_YEARS,
    levelEndDate: `${ISSUED + LEVEL_YEARS}-05-09`,
    finalEndDate: day(ISSUED + LAST_AGE - ISSUE_AGE),
    conversionExpiryDate: day(ISSUED + 10),
    conversionThroughExpiry: false,
    conversionMinFaceCents: 10_000_000,
    features: { renewable: true, convertible: true, reEntry: false, participating: false },
    modal: { semiannual: 0.52, quarterly: 0.265, monthly: 0.0875 },
    // Level for twenty years, then the insurer's guaranteed maximum, rising with age.
    schedule: Array.from({ length: LAST_AGE - ISSUE_AGE }, (_, i) => ({
      year: i + 1,
      maxPremiumCents: i < LEVEL_YEARS ? DEMO_LIFE_PREMIUM : Math.round((2_400_000 * 1.09 ** (i - LEVEL_YEARS)) / 100) * 100,
      faceCents: FACE,
    })),
    riders: [],
    graceDays: 31,
    freeLookDays: 10,
    contestableYears: 2,
    suicideYears: 2,
    paymentOptionsRate: null,
    billing: { frequency: "Annual", type: "Direct bill" },
    requirements: { items: [], respondBy: null },
    agent: null,
    servicePhone: null,
    packetDate: day(ISSUED),
  };
}

/** The packet, and a notice for each premium due by the demo's last month. */
export function demoLife(from: string, through: string): { file: string; doc: InsuranceDoc }[] {
  const out: { file: string; doc: InsuranceDoc }[] = [{ file: "Protective/policy.pdf", doc: policy() }];
  for (let y = Number(from.slice(0, 4)); `${y}-05` <= through; y++) {
    out.push({ file: `Protective/notice-${y}.pdf`, doc: { kind: "BILL", insurer: INSURER, policyNumber: POLICY, preparedDate: `${y}-04-12`, dueDate: day(y), premiumCents: DEMO_LIFE_PREMIUM, mode: "Annual" } });
  }
  return out;
}
