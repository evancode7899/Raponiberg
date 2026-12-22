import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { dataStamp, getBook, stampTag } from "@/lib/book/cache";
import { bookTotalsFor } from "@/lib/book/rowTotals";
import { LANES, type Lane } from "@/lib/classifier/taxonomy";
import { isIsoDate } from "@/lib/dates/isoDate";
import { prisma } from "@/lib/db";
import { sortRows } from "@/lib/sortRows";
import { parseIsoDate } from "@/lib/statements/parseIsoDate";
import type { Prisma, TransactionLane } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The most rows one answer lists: the whole ledger of a household, years of it. */
const MAX_ROWS = 20_000;

/**
 * Ledger rows for the Transactions page and drill-downs. Query: from, to (YYYY-MM-DD),
 * category, lane (comma list), accountId, q (payee, detail or merchant contains),
 * needsReview=1, flow (in | out), min / max (size in dollars, either sign),
 * sort (date | amount | name; amount by size), dir (asc | desc), limit (≤ 20,000: the table
 * draws only the rows in view). Only
 * committed, non-summary statement rows. Also returns how many rows match and their
 * money in / out, beyond the page returned: the Book's amounts for exactly those rows
 * (book/rowTotals.ts), so they are the same dollars every figure counts.
 */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const where: Prisma.TransactionWhereInput = {
    statementImport: { status: "COMMITTED", isSummary: false },
  };
  const from = sp.get("from");
  const to = sp.get("to");
  if ((from && !isIsoDate(from)) || (to && !isIsoDate(to))) {
    return NextResponse.json({ error: "from/to must be YYYY-MM-DD" }, { status: 400 });
  }
  if (from || to) {
    where.date = {
      ...(from ? { gte: parseIsoDate(from) } : {}),
      ...(to ? { lte: parseIsoDate(to) } : {}),
    };
  }
  const category = sp.get("category");
  if (category) where.category = { name: category };
  const lane = sp.get("lane");
  if (lane) {
    const lanes = lane.split(",");
    if (lanes.some((l) => !LANES.includes(l as Lane))) {
      return NextResponse.json({ error: `lane must be a comma list of ${LANES.join(", ")}` }, { status: 400 });
    }
    where.lane = { in: lanes as TransactionLane[] };
  }
  const accountId = sp.get("accountId");
  if (accountId) where.accountId = accountId;
  if (sp.get("needsReview") === "1") where.needsReview = true;

  const and: Prisma.TransactionWhereInput[] = [];
  const q = sp.get("q")?.trim();
  if (q) and.push({ OR: [{ payee: { contains: q } }, { detail: { contains: q } }, { merchantKey: { contains: q.toUpperCase() } }] });

  const flow = sp.get("flow") ?? "";
  if (!["", "in", "out"].includes(flow)) return NextResponse.json({ error: "flow must be in or out" }, { status: 400 });
  const dollars = (k: string) => {
    const v = sp.get(k)?.trim();
    if (!v) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN;
  };
  const min = dollars("min");
  const max = dollars("max");
  if (Number.isNaN(min) || Number.isNaN(max)) {
    return NextResponse.json({ error: "min/max must be dollar amounts ≥ 0" }, { status: 400 });
  }
  // Size is the absolute amount: money in is positive, money out negative.
  const moneyIn: Prisma.IntFilter = { gte: Math.max(1, min ?? 0), ...(max != null ? { lte: max } : {}) };
  const moneyOut: Prisma.IntFilter = { lte: -Math.max(1, min ?? 0), ...(max != null ? { gte: -max } : {}) };
  if (flow === "in") and.push({ amountCents: moneyIn });
  else if (flow === "out") and.push({ amountCents: moneyOut });
  else if (min || max != null) and.push({ OR: [{ amountCents: moneyIn }, { amountCents: moneyOut }, ...(min ? [] : [{ amountCents: 0 }])] });
  if (and.length) where.AND = and;

  const sort = sp.get("sort") ?? "date";
  const dir = sp.get("dir") ?? (sort === "name" ? "asc" : "desc");
  if (!(sort === "date" || sort === "amount" || sort === "name") || !(dir === "asc" || dir === "desc")) {
    return NextResponse.json({ error: "sort must be date, amount or name; dir asc or desc" }, { status: 400 });
  }
  const limit = Math.max(1, Math.min(MAX_ROWS, Math.floor(Number(sp.get("limit") ?? 500)) || 500));

  const select = {
    id: true,
    date: true,
    amountCents: true,
    payee: true,
    detail: true,
    lane: true,
    merchantKey: true,
    needsReview: true,
    classifiedBy: true,
    userLocked: true,
    account: { select: { id: true, name: true } },
    category: { select: { name: true } },
  } satisfies Prisma.TransactionSelect;

  // The database sorts by date, but not by size (absolute amount) or case-blind payee,
  // so for those rank every match on its few key fields here and fetch the page by id.
  const page = async () => {
    if (sort === "date") return prisma.transaction.findMany({ where, orderBy: [{ date: dir }, { createdAt: dir }], take: limit, select });
    const keys = await prisma.transaction.findMany({ where, select: { id: true, date: true, amountCents: true, payee: true } });
    const ids = sortRows(keys, { key: sort, desc: dir === "desc" }, { date: (r) => r.date.toISOString(), amount: (r) => r.amountCents, name: (r) => r.payee })
      .slice(0, limit)
      .map((r) => r.id);
    const byId = new Map((await prisma.transaction.findMany({ where: { id: { in: ids } }, select })).map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  };

  // The stamp of the data read, taken before reading it: the row figures clear only against the sweep of this data.
  const stamp = dataStamp();
  const [rows, matching, book] = await Promise.all([page(), prisma.transaction.findMany({ where, select: { id: true, amountCents: true } }), getBook(prisma)]);
  // The matches past this page, as id and amount: a list's total is the sum of every match's own figure, loaded or not.
  const listed = new Set(rows.map((r) => r.id));
  const rest = sp.get("rest") === "1" ? matching.flatMap((r) => (listed.has(r.id) ? [] : [{ id: r.id, amountCents: r.amountCents }])) : [];
  return NextResponse.json(
    { transactions: rows, rest, total: bookTotalsFor(book, matching.map((r) => r.id)) },
    { headers: { "x-data-stamp": stampTag(stamp) } },
  );
}
