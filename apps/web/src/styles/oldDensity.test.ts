import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A screen that is not rebuilt yet has .old-density (layout.css) on its own
// <main>, so its shared buttons keep their old size. The PR that rebuilds a
// screen takes the class off that screen and its name off this list.

const OLD_SCREENS = [
  "BidDashboard.tsx",
  "CommercialFindings.tsx",
  "ComplianceMatrix.tsx",
  "CreateBid.tsx",
  "EmployeeProfile.tsx",
  "GraphExplorer.tsx",
  "KnowledgeSelections.tsx",
  "Login.tsx",
  "ProposalWorkspace.tsx",
  "Readiness.tsx",
  "RedteamFindings.tsx",
  "RequirementRegister.tsx",
  "TalentImportReview.tsx",
  "TalentLibrary.tsx",
  "TeamWorkspace.tsx",
  "UploadAndProcessingStatus.tsx",
];

const ROUTES = join(process.cwd(), "src", "routes");

// Each <main> a screen renders, as "Screen.tsx: old" or "Screen.tsx: new". A
// screen can have more than one, for loading and for a failed load.
function mains(file: string): string[] {
  const source = readFileSync(join(ROUTES, file), "utf8");
  const tags = source.match(/^ *<main\b[^>]*>/gm) ?? [];
  return tags.map(
    (tag) => `${file}: ${/className="old-density[ "]/.test(tag) ? "old" : "rebuilt"}`,
  );
}

describe("old density", () => {
  it("is on every <main> of each old screen, and on no rebuilt one", () => {
    const screens = readdirSync(ROUTES).filter(
      (file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"),
    );
    const found = [...new Set(screens.flatMap(mains))].sort();
    expect(found.filter((line) => line.endsWith(": old"))).toEqual(
      OLD_SCREENS.map((file) => `${file}: old`),
    );
    expect(found.filter((line) => OLD_SCREENS.includes(line.replace(": rebuilt", "")))).toEqual([]);
  });

  it("sets the button's four tokens back to the old values", () => {
    const css = readFileSync(join(process.cwd(), "src", "styles", "layout.css"), "utf8");
    const rule = /\.old-density\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const set = rule
      .split(";")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(set).toEqual([
      "--button-height: var(--control-height)",
      "--button-side: var(--button-pad-x)",
      "--button-text: 1em",
      "--radius-button: var(--radius-md)",
    ]);
  });
});
