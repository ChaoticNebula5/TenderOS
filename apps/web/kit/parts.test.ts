import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { KIT_FOLDER, SCREENS } from "../e2e/support/screens.js";
import { PARTS } from "./parts";

// The gallery is checked like a screen, and is not part of the app.

const SRC = join(process.cwd(), "src");
// `from "../kit/..."`, `import("../../kit/...")` and a bare import of one.
const IMPORTS_KIT = /["'](?:\.{1,2}\/)+kit(?:\/|["'])/;

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:tsx?|css)$/.test(entry.name) ? [path] : [];
  });
}

describe("the gallery", () => {
  it("has every page in the harness's registry, and no other", () => {
    const registered = SCREENS.filter((screen) => screen.path.startsWith(KIT_FOLDER));

    expect(registered.map(({ path, heading }) => ({ path, heading }))).toEqual(
      PARTS.map(({ id, name }) => ({ path: `${KIT_FOLDER}?part=${id}`, heading: name })),
    );
  });

  it("is not imported by the app", () => {
    const files = sourceFiles(SRC);
    // Read from the real folder: an empty list would pass.
    expect(files.length).toBeGreaterThan(100);

    const importing = files.filter((path) => IMPORTS_KIT.test(readFileSync(path, "utf8")));
    expect(importing.map((path) => relative(SRC, path))).toEqual([]);
  });

  it.each(['from "../kit/parts"', "import('../../kit/pages')", 'import "../kit"'])(
    "would be found in %s",
    (line) => {
      expect(line).toMatch(IMPORTS_KIT);
    },
  );
});
