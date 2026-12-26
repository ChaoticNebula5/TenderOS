import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The colours New bid's stylesheets give, read from the files themselves: a
// component test sees a class name and not what the class looks like. And
// that DESIGN.md names the same colours, so the page and its rules agree.

const WEB = process.cwd();
const css = (path: string) => readFileSync(join(WEB, "src", path), "utf8");
const design = readFileSync(join(WEB, "../..", "DESIGN.md"), "utf8");

// What a rule sets `color` to, by its whole selector. Comments are not rules.
function colourOf(sheet: string, selector: string): string | undefined {
  const rules = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(rules)?.[1];
  return body === undefined ? undefined : /(?:^|;)\s*color:\s*([^;]+);/.exec(body)?.[1].trim();
}

// One paragraph or list item of DESIGN.md, from the words it starts with to
// the next blank line or the next item.
function said(start: string): string {
  const from = design.indexOf(start);
  expect(from, `DESIGN.md has "${start}"`).toBeGreaterThan(-1);
  return design
    .slice(from)
    .split(/\n\s*\n|\n- |\n\d+\. /)[0]
    .replace(/\s+/g, " ");
}

// The fields are Edit details' too, in one stylesheet (bidform/BidFields.css).
describe("what New bid reads back", () => {
  const sheet = css("bidform/BidFields.css");

  it("is in ink, and a date already passed alone is in alarm", () => {
    expect(colourOf(sheet, ".bid-fields__figure")).toBe("var(--ink)");
    expect(colourOf(sheet, ".bid-fields__figure--passed")).toBe("var(--alarm)");
    // No other rule of the page is in alarm: a field's error is FormFields'.
    const rules = (sheet + css("routes/NewBid.css")).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules.match(/var\(--alarm\)/g)).toHaveLength(1);
  });

  it("is said so in DESIGN.md: the serif, the New bid pattern and decision 33", () => {
    for (const start of [
      "And for **what a bid's fields read back**",
      "- **What was understood is read back under the field,**",
      "33. **New bid reads a date and an amount back in the title face",
    ]) {
      const words = said(start);
      expect(words, start).toContain("`--alarm`");
      expect(words, start).toMatch(/already passed/i);
    }
  });
});

describe("a held file's line", () => {
  const sheet = css("newbid/HeldList.css");

  it("has its size and its reason in the colour DESIGN.md gives them", () => {
    const words = said("**Held files** (built, `newbid/HeldList.tsx`)");
    const size = /its size in tabular figures and `(--[\w-]+)`/.exec(words)?.[1];
    expect(size, "DESIGN.md names the colour of the size").toBeDefined();
    expect(colourOf(sheet, ".held-list__size")).toBe(`var(${size})`);

    const why = said("- **A file that will not go**");
    const reason = /why under it in `(--[\w-]+)`/.exec(why)?.[1];
    expect(reason, "DESIGN.md names the colour of the reason").toBeDefined();
    expect(colourOf(sheet, ".held-list__why")).toBe(`var(${reason})`);
  });
});

// The helpers on small samples: one that found nothing would pass above.
describe("colourOf", () => {
  it("reads a rule's own colour, by its whole selector", () => {
    const sample =
      ".a { color: red; } .a--b { margin: 0; color: var(--x); } /* .c { color: blue; } */";
    expect(colourOf(sample, ".a")).toBe("red");
    expect(colourOf(sample, ".a--b")).toBe("var(--x)");
    expect(colourOf(sample, ".c")).toBeUndefined();
    expect(colourOf(".a { background-color: red; }", ".a")).toBeUndefined();
  });
});
