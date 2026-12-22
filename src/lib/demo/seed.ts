import type { PrismaClient } from "@prisma/client";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { awardsFilePath } from "../bonuses/awardStore.ts";
import { saveBudget } from "../budget/settings.ts";
import { CAR_KEY, normalizeGarage } from "../car/settings.ts";
import { GOALS_KEY, normalizeGoals } from "../goals/settings.ts";
import { hsaFilePath } from "../hsa/store.ts";
import { healthPlansFile } from "../medical/plans.ts";
import { forecastSnapshotsFile } from "../forecast/snapshots.ts";
import { medicalDocsFile } from "../medical/store.ts";
import { k1DetailsFilePath } from "../tax/k1DetailStore.ts";
import { taxDocsFile } from "../taxdocs/store.ts";
import { insuranceDocsFile } from "../insurance/store.ts";
import { commitDocument } from "../ingest/commitDocument.ts";
import { refreshDerived } from "../ledger/maintenance.ts";
import { writeScenarios } from "../scenarios/store.ts";
import { saveJsonSetting } from "../settingsStore.ts";
import { saveTaxProfile } from "../tax/profile.ts";
import { generateDemoData, type DemoOptions } from "./generate.ts";
import { demoScenarios } from "./scenarios.ts";

/**
 * Fills an empty database with the demo household (generate.ts) through the same path a
 * real import takes: every document is committed by commitDocument (dedupe, account
 * resolution, reconciliation, classification), then the ledger-wide refresh pairs the
 * transfers and links the pay stubs to their deposits. The bonus letters go where the
 * Bonuses page reads them (data/demo/bonus-awards.json for the demo), the HSA receipts log
 * where the HSA page does (data/demo/hsa-expenses.json), the health plan and EOBs where
 * the Book reads them (data/demo/medical-plans.json, medical-documents.json), the filed return and K-1
 * where the tax pages do (data/demo/tax-documents.json, k1-details.json), and a few saved
 * scenarios where the Scenarios page reads them (data/demo/scenarios.json).
 */
export async function seedDemo(db: PrismaClient, opts: DemoOptions = {}): Promise<{ documents: number; transactions: number }> {
  const data = generateDemoData(opts);
  await saveTaxProfile(db, data.taxProfile);
  await saveBudget(db, data.budget);
  await saveJsonSetting(db, GOALS_KEY, data.goals, normalizeGoals);
  await saveJsonSetting(db, CAR_KEY, data.car, normalizeGarage);
  mkdirSync(path.dirname(awardsFilePath()), { recursive: true });
  writeFileSync(awardsFilePath(), JSON.stringify(data.awards, null, 2) + "\n");
  writeFileSync(hsaFilePath(), JSON.stringify(data.hsa, null, 2) + "\n");
  writeFileSync(medicalDocsFile(), JSON.stringify(data.medical.docs, null, 1) + "\n");
  writeFileSync(healthPlansFile(), JSON.stringify(data.medical.plans, null, 2) + "\n");
  writeFileSync(insuranceDocsFile(), JSON.stringify(data.insurance, null, 1) + "\n");
  if (data.tax) {
    writeFileSync(taxDocsFile(), JSON.stringify(data.tax.docs, null, 1) + "\n");
    writeFileSync(k1DetailsFilePath(), JSON.stringify(data.tax.k1Details, null, 2) + "\n");
  }
  writeFileSync(forecastSnapshotsFile(), JSON.stringify({ version: 1, snapshots: data.forecastSnapshots }, null, 2) + "\n");
  writeScenarios(demoScenarios());
  for (const doc of data.documents) {
    const text = JSON.stringify(doc);
    const r = await commitDocument(db, {
      doc,
      fileBytes: Buffer.from(text),
      fileExtension: "json",
      originalFileName: `${doc.title}.json`,
      sourceText: text,
      skipRefresh: true,
    });
    if (!r.ok) throw new Error(`Demo document "${doc.title}" was refused: ${r.message}`);
    const held = r.sections.filter((s) => s.status && s.status !== "COMMITTED");
    if (held.length) throw new Error(`Demo document "${doc.title}" doesn't tie out (off by ${held[0]!.deltaCents} cents).`);
  }
  await refreshDerived(db);
  return { documents: data.documents.length, transactions: data.documents.reduce((t, d) => t + d.sections.reduce((n, x) => n + x.transactions.length, 0), 0) };
}

