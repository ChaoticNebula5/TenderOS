import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// A comment that cites DESIGN.md names the section, never a line number: the
// file is edited with almost every screen, so a line number is soon wrong and
// nothing says so.

const WEB = process.cwd();
const FOLDERS = ["src", "e2e", "kit"];
const LINE_CITATION = /DESIGN\.md\s*:\s*\d+/g;

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:tsx?|css)$/.test(entry.name) ? [path] : [];
  });
}

describe("citations of DESIGN.md", () => {
  it("name a section, not a line", () => {
    const files = FOLDERS.flatMap((folder) => sourceFiles(join(WEB, folder)));
    const citing = files.filter((path) => readFileSync(path, "utf8").includes("DESIGN.md"));
    // Read from the real folders: an empty list would pass.
    expect(citing.length).toBeGreaterThan(20);

    const found = citing.flatMap((path) =>
      (readFileSync(path, "utf8").match(LINE_CITATION) ?? []).map(
        (text) => `${relative(WEB, path).replace(/\\/g, "/")}: ${text}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
