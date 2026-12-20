import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { IdleWindow } from "@/lib/book/idleCards";

// Made-up rows: a card payoff the Book proved, and a payment whose statement isn't in yet.
const unpaired = [
  { id: "waiting", amountCents: -75_00 },
  { id: "payoff", amountCents: -20_00 },
];
const window: IdleWindow = {
  accountId: "card", from: "2024-07-11", to: "2024-12-31", payerIds: ["bank"], trailing: true, openingCents: -20_00,
  payoff: [{ transactionId: "payoff", date: "2024-08-07", amountCents: -20_00 }],
};
const proven: IdleWindow[] = [];

const findMany = vi.fn(async ({ where }: { where: { lane?: string } }) => (where.lane === "TRANSFER" ? unpaired : []));
vi.mock("@/lib/db", () => ({ prisma: { transaction: { findMany } } }));
vi.mock("@/lib/book/cache", () => ({ dataStamp: () => "stamp", stampTag: () => "tag", getBook: async () => ({ idle: { proven, unproven: [] } }) }));
vi.mock("@/lib/transfers/runMatching", () => ({ computeMatches: async () => ({ result: { matches: [], ambiguous: [], suggestions: [] }, legs: [] }) }));

const { GET } = await import("./route");
const waiting = async () => {
  const res = await GET(new NextRequest("http://127.0.0.1/api/ledger/review"));
  const body = (await res.json()) as { transfers: { unmatched: { id: string }[] } };
  return body.transfers.unmatched.map((r) => r.id);
};

describe("GET /api/ledger/review", () => {
  it("lists every unpaired transfer when no card payoff is proven", async () => {
    proven.length = 0;
    expect(await waiting()).toEqual(["waiting", "payoff"]);
  });

  it("leaves out a card payoff the Book proved: no statement will ever show its other half", async () => {
    proven.push(window);
    expect(await waiting()).toEqual(["waiting"]);
  });
});
