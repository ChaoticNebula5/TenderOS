import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Motion is for people who have not asked for less of it (DESIGN.md,
// Accessibility). This reads every stylesheet under src, and the gallery's
// under kit, and fails on a transition or an animation outside a
// `@media (prefers-reduced-motion: no-preference)` block. e2e/support/checks.ts
// checks the same thing on the running page, on the screens it knows; this
// covers the styles no test happens to draw.

const WEB = process.cwd();
const FOLDERS = ["src", "kit"];
const MOTION = /^(?:-webkit-)?(?:transition|animation)(?:-[a-z-]+)?$/i;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

// Only a query that cannot match under "reduce" guards what is in it: one
// condition list joined by "and", with no alternative and no "not".
function guards(prelude: string): boolean {
  const query = prelude.toLowerCase().replace(/\s+/g, " ");
  return (
    query.startsWith("@media") &&
    /\(prefers-reduced-motion ?: ?no-preference\)/.test(query) &&
    !/,|\bor\b|\bnot\b/.test(query)
  );
}

// Every motion declaration outside a guarding block, as "selector { text }".
function unguardedMotion(css: string): string[] {
  const found: string[] = [];
  const open: string[] = [];
  let text = "";
  const endDeclaration = () => {
    const colon = text.indexOf(":");
    const property = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).trim();
    if (colon > 0 && MOTION.test(property) && !/^none\b/i.test(value) && !open.some(guards)) {
      found.push(`${open.at(-1) ?? ""} { ${property}: ${value} }`);
    }
    text = "";
  };
  for (const character of stripComments(css)) {
    if (character === "{") {
      open.push(text.trim().replace(/\s+/g, " "));
      text = "";
    } else if (character === "}") {
      endDeclaration();
      open.pop();
    } else if (character === ";") {
      endDeclaration();
    } else {
      text += character;
    }
  }
  return found;
}

function cssFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

describe("motion in the stylesheets", () => {
  it("sits inside a prefers-reduced-motion: no-preference block, in every file", () => {
    const files = FOLDERS.flatMap((folder) => cssFiles(join(WEB, folder)));
    const name = (path: string) => relative(WEB, path).replace(/\\/g, "/");
    // Read from the real folders: an empty list would pass.
    expect(files.map(name)).toEqual(expect.arrayContaining(["src/index.css", "kit/kit.css"]));

    const found = files.flatMap((path) =>
      unguardedMotion(readFileSync(path, "utf8")).map((line) => `${name(path)}: ${line}`),
    );
    expect(found).toEqual([]);
  });
});

describe("unguardedMotion", () => {
  const rule = ".a { transition: color 1s; }";

  it.each([
    ["a transition with no block", rule, 1],
    [
      "a transition inside a reduce block",
      `@media (prefers-reduced-motion: reduce) { ${rule} }`,
      1,
    ],
    ["a transition inside another media query", `@media (min-width: 600px) { ${rule} }`, 1],
    [
      "a query with an alternative",
      `@media (prefers-reduced-motion: no-preference), print { ${rule} }`,
      1,
    ],
    ["a negated query", `@media not (prefers-reduced-motion: no-preference) { ${rule} }`, 1],
    [
      "a rule after a guarded block",
      `@media (prefers-reduced-motion: no-preference) { } ${rule}`,
      1,
    ],
    [
      "a longhand and a prefixed one",
      ".a { animation-duration: 1s; -webkit-transition: all 1s }",
      2,
    ],
    ["the last declaration, without a semicolon", ".a { color: red; animation: spin 1s }", 1],
  ])("reports %s", (_name, css, count) => {
    expect(unguardedMotion(css)).toHaveLength(count);
  });

  it.each([
    ["a guarded rule", `@media (prefers-reduced-motion: no-preference) { ${rule} }`],
    [
      "a guarded rule with a width too",
      `@media (min-width: 600px) and (prefers-reduced-motion: no-preference) { ${rule} }`,
    ],
    ["the word in a comment", "/* 5. In transition: the old names. */ .a { color: red; }"],
    ["motion switched off", ".a { transition: none; animation: none !important; }"],
    ["a custom property with the word in it", ":root { --transition-speed: 1s; }"],
  ])("accepts %s", (_name, css) => {
    expect(unguardedMotion(css)).toEqual([]);
  });
});
