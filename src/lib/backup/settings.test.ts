import { describe, expect, it } from "vitest";
import { savedSettings, settingsToRestore } from "./settings";

const ENV = `# folders
STATEMENTS_DIR="C:/Users/pat/OneDrive/Example/Statements"
TAX_DOCS_DIR="C:/Users/pat/OneDrive/Example/Tax documents"
HSA_RECEIPTS_DIR="D:/Receipts"
BACKUP_DIR="C:/Users/pat/OneDrive/Example/Backup"
DATABASE_URL="file:../data/finance.db"
API_SECRET="made-up"
SETTINGS_DATABASE_SECRET="made-up"
SOME_API_KEY=made-up
EMPTY=
APP_CHANNEL=main
`;
const saved = () => JSON.parse(savedSettings(ENV)!) as Record<string, string>;

describe("the settings in a backup", () => {
  it("hold every setting but the secrets", () => {
    expect(Object.keys(saved())).toEqual(["APP_CHANNEL", "BACKUP_DIR", "DATABASE_URL", "HSA_RECEIPTS_DIR", "STATEMENTS_DIR", "TAX_DOCS_DIR"]);
    expect(savedSettings(ENV)).not.toContain("made-up");
    expect(savedSettings("# nothing set\nAPI_SECRET=x\n")).toBeNull();
  });

  it("come back only where nothing is set, following the folders to where they are now", () => {
    const here = "E:/OneDrive/Example/Backup";
    const exists = (p: string) => p.replace(/\\/g, "/") === "E:/OneDrive/Example/Tax documents";
    const r = settingsToRestore(saved(), { STATEMENTS_DIR: "E:/mine" }, here, exists);
    expect(Object.keys(r.values)).toEqual(["APP_CHANNEL", "TAX_DOCS_DIR"]);
    expect(r.values.TAX_DOCS_DIR!.replace(/\\/g, "/")).toBe("E:/OneDrive/Example/Tax documents");
    expect(r.missing).toEqual(["HSA_RECEIPTS_DIR"]);
  });

  it("keep a folder that's still where it was", () => {
    expect(settingsToRestore(saved(), {}, "E:/x/Backup", () => true).values.HSA_RECEIPTS_DIR).toBe("D:/Receipts");
  });
});
