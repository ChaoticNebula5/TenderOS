import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Tests only. jsdom applies no stylesheet, so a component's test reads its rule
// from the file. The gallery and its browser checks show the result.

// The declarations of every rule with exactly this selector in its list, on one
// line. `file` is a stylesheet beside this one.
export function cssRule(file: string, selector: string): string {
  const css = readFileSync(resolve("src/components/ui", file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) =>
      selectors
        // A comma inside :not(a, b) does not end a selector.
        .split(/,(?![^(]*\))/)
        .map((one) => one.trim())
        .includes(selector),
    )
    .map(([, , declarations]) => declarations.replace(/\s+/g, " ").trim())
    .join(" ");
}
