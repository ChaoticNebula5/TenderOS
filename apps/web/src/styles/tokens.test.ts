import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Reads styles/tokens.css as text and checks what DESIGN.md promises about
// it: the two dark blocks agree, both themes define the same tokens, every
// text and control pair meets its contrast number in both themes, the
// transition block only points at real tokens, and no other stylesheet
// holds a raw colour. Contrast is the WCAG 2 formula, with a translucent
// colour first laid over the ground it sits on, so the numbers are the ones
// DESIGN.md records.

const SRC = resolve("src");
const TOKENS_PATH = join(SRC, "styles", "tokens.css");
const tokensCss = readFileSync(TOKENS_PATH, "utf8");

interface Block {
  media: string | null;
  selector: string;
  body: string;
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

// The blocks at the top level of a stylesheet, and those directly inside an
// @media block. @font-face rules are left out.
function blocks(text: string, media: string | null = null): Block[] {
  const found: Block[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const open = text.indexOf("{", cursor);
    if (open === -1) break;
    const selector = text.slice(cursor, open).trim();
    let depth = 1;
    let close = open + 1;
    while (depth > 0 && close < text.length) {
      if (text[close] === "{") depth += 1;
      if (text[close] === "}") depth -= 1;
      close += 1;
    }
    const body = text.slice(open + 1, close - 1);
    if (selector.startsWith("@media")) {
      found.push(...blocks(body, selector));
    } else if (selector !== "@font-face") {
      found.push({ media, selector, body });
    }
    cursor = close;
  }
  return found;
}

function declarations(body: string): [string, string][] {
  return body
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const colon = part.indexOf(":");
      return [
        part.slice(0, colon).trim(),
        part
          .slice(colon + 1)
          .trim()
          .replace(/\s+/g, " "),
      ];
    });
}

const allBlocks = blocks(stripComments(tokensCss));

const DARK_MEDIA = "@media (prefers-color-scheme: dark)";
const EXPECTED_SHAPE = [
  { media: null, selector: ":root" },
  { media: DARK_MEDIA, selector: ':root:not([data-theme="light"])' },
  { media: null, selector: ':root[data-theme="dark"]' },
  { media: null, selector: ":root" },
  { media: null, selector: ":root" },
];

const [lightBlock, darkSystemBlock, darkChosenBlock, constantsBlock, transitionBlock] = allBlocks;

const withoutScheme = (list: [string, string][]) =>
  list.filter(([name]) => name !== "color-scheme");
const asMap = (list: [string, string][]) => new Map(list);

const lightTokens = asMap(withoutScheme(declarations(lightBlock.body)));
const darkTokens = asMap(withoutScheme(declarations(darkChosenBlock.body)));
const constants = asMap(declarations(constantsBlock.body));
const transition = declarations(transitionBlock.body);

const pointedAt = (value = "") => /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1];

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];

function tokenValue(theme: Theme, name: string): string {
  const value = (theme === "light" ? lightTokens : darkTokens).get(name) ?? constants.get(name);
  if (value === undefined) throw new Error(`no token ${name}`);
  return value;
}

type Rgba = [number, number, number, number];

function parseColour(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  throw new Error(`not a colour this test reads: ${value}`);
}

// A translucent colour laid over an opaque one, as a browser paints it.
function over(top: Rgba, under: Rgba): Rgba {
  const [r, g, b, a] = top;
  return [
    Math.round(a * r + (1 - a) * under[0]),
    Math.round(a * g + (1 - a) * under[1]),
    Math.round(a * b + (1 - a) * under[2]),
    1,
  ];
}

function luminance([r, g, b]: Rgba): number {
  const linear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The colour of token `name` in `theme`, laid over `ground` when it is
// translucent. `ground` itself may be translucent over `base`.
function painted(theme: Theme, name: string, ground?: Rgba): Rgba {
  const colour = parseColour(tokenValue(theme, name));
  if (colour[3] === 1) return colour;
  if (!ground) throw new Error(`${name} is translucent and needs a ground`);
  return over(colour, ground);
}

interface Pair {
  fg: string;
  bg: string;
  // A translucent bg (a pill's soft fill) is laid over this ground first.
  under?: string;
  min: number;
}

function measure(theme: Theme, pair: Pair): number {
  const base = pair.under ? painted(theme, pair.under) : undefined;
  const ground = painted(theme, pair.bg, base);
  return ratio(painted(theme, pair.fg, ground), ground);
}

function failures(theme: Theme, pairs: Pair[]): string[] {
  return pairs
    .map((pair) => ({ pair, value: measure(theme, pair) }))
    .filter(({ pair, value }) => value < pair.min)
    .map(
      ({ pair, value }) =>
        `${theme}: ${pair.fg} on ${pair.bg}${pair.under ? ` over ${pair.under}` : ""} ` +
        `is ${value.toFixed(2)}, needs ${pair.min}`,
    );
}

const GROUNDS = ["--bg", "--surface", "--sunk"];
const TEXT = ["--ink", "--ink-2", "--ink-3", "--amber", "--slate", "--alarm"];
const on = (fgs: string[], min: number, bgs = GROUNDS): Pair[] =>
  fgs.flatMap((fg) => bgs.map((bg) => ({ fg, bg, min })));

const TEXT_PAIRS = on(TEXT, 4.5);
const BUTTON_PAIRS: Pair[] = ["--ink", "--amber", "--alarm"].map((bg) => ({
  fg: "--on-ink",
  bg,
  min: 4.5,
}));
const PILL_PAIRS: Pair[] = [
  ...(["amber", "slate", "alarm"] as const).flatMap((hue) =>
    GROUNDS.map((under) => ({ fg: `--${hue}`, bg: `--${hue}-soft`, under, min: 4.5 })),
  ),
  { fg: "--ink-2", bg: "--sunk", min: 4.5 },
];
// The focus ring is --amber; a field's outline is --control-border.
const LINE_PAIRS = on(
  ["--amber", "--slate", "--alarm", "--ink-3", "--control-border", "--alarm-fill"],
  3,
);
// The two papers: a sheet can lie over another one.
const PAPERS = ["--paper", "--paper-top"];
// The pen and the seal are on screen for a second and a half, once the letter
// is signed, which no state of the harness holds still. They are held here.
const PAPER_PAIRS = on(
  [
    "--paper-ink",
    "--paper-ink-2",
    "--paper-2",
    "--paper-amber",
    "--paper-slate",
    "--paper-alarm",
    "--paper-pen",
    "--paper-seal",
  ],
  4.5,
  PAPERS,
);

describe("tokens.css structure", () => {
  it("has the five blocks in order, with the selectors DESIGN.md names", () => {
    expect(allBlocks.map(({ media, selector }) => ({ media, selector }))).toEqual(EXPECTED_SHAPE);
  });

  it("holds the same declarations in both dark blocks", () => {
    expect(declarations(darkSystemBlock.body)).toEqual(declarations(darkChosenBlock.body));
  });

  it("sets color-scheme to light in the light block and dark in the dark ones", () => {
    expect(asMap(declarations(lightBlock.body)).get("color-scheme")).toBe("light");
    expect(asMap(declarations(darkChosenBlock.body)).get("color-scheme")).toBe("dark");
  });

  it("defines the same theme tokens for light and dark, and none of them as a constant", () => {
    expect([...darkTokens.keys()].sort()).toEqual([...lightTokens.keys()].sort());
    expect([...lightTokens.keys()].filter((name) => constants.has(name))).toEqual([]);
  });
});

describe.each(THEMES)("the fill for hover, wells and neutral pills in %s", (theme) => {
  it("shows on the page and on a card", () => {
    // Nothing else says which row is hovered, so a fill that meets its ground
    // has to fail here. Text contrast would not notice.
    const apart = ["--bg", "--surface"].map((ground) =>
      ratio(painted(theme, "--sunk"), painted(theme, ground)),
    );
    expect(Math.min(...apart)).toBeGreaterThan(1.09);
  });
});

describe.each([
  ["a new field", "components/ui/FormFields.css", ".form-field .form-field__control"],
  // The old screens' fields have no class: index.css styles the elements.
  ["a bare input", "index.css", 'input:not([type="checkbox"], [type="radio"], [type="file"])'],
  ["a bare list", "index.css", "select"],
  ["a bare text area", "index.css", "textarea"],
])("the fill of %s", (_name, file, control) => {
  // The token each state is filled with, read from the rules that name it.
  const fill = (state = ""): string => {
    const selector = control + state;
    const css = stripComments(readFileSync(join(SRC, file), "utf8"));
    const value = blocks(css)
      .filter((block) =>
        block.selector
          // A comma inside :not(a, b) does not end a selector.
          .split(/,(?![^(]*\))/)
          .some((one) => one.trim() === selector),
      )
      .flatMap((block) => declarations(block.body))
      .findLast(([property]) => property === "background-color")?.[1];
    // An old name stands for the token it points at.
    const token = asMap(transition).get(pointedAt(value) ?? "") ?? value;
    return pointedAt(token) ?? `for ${selector}`;
  };
  const contrast = (name: string, ground: string) =>
    ratio(painted("light", name), painted("light", ground));

  it("is lighter on the light page when it can be typed in than when it is disabled", () => {
    expect(luminance(painted("light", fill()))).toBeGreaterThan(
      luminance(painted("light", fill(":disabled"))),
    );
    expect(contrast(fill(), "--bg")).toBeGreaterThan(contrast(fill(":disabled"), "--bg"));
  });

  it.each(THEMES)("is the card's own in %s, and only a disabled one differs from it", (theme) => {
    const apart = (state?: string) =>
      ratio(painted(theme, fill(state)), painted(theme, "--surface"));
    expect(apart()).toBe(1);
    expect(apart(":disabled")).toBeGreaterThan(1.09);
  });
});

describe.each(THEMES)("contrast in %s", (theme) => {
  it("text on each ground meets 4.5:1", () => {
    expect(failures(theme, TEXT_PAIRS)).toEqual([]);
  });

  it("button labels on their fills meet 4.5:1", () => {
    expect(failures(theme, BUTTON_PAIRS)).toEqual([]);
  });

  it("pill text on its soft fill meets 4.5:1 on each ground, a hovered row included", () => {
    expect(failures(theme, PILL_PAIRS)).toEqual([]);
  });

  it("the marked words in Home's title meet 4.5:1 on their band", () => {
    const band = [{ fg: "--ink", bg: "--cited", under: "--bg", min: 4.5 }];
    expect(failures(theme, band)).toEqual([]);
  });

  it("the focus ring, field outlines, icons and the alarm fill meet 3:1 on each ground", () => {
    expect(failures(theme, LINE_PAIRS)).toEqual([]);
  });
});

describe("the band", () => {
  it("is the landing page's, value for value", () => {
    const landing = readFileSync(resolve("../landing/src/styles/tokens.css"), "utf8");
    const there = /--cited:\s*([^;]+);/.exec(stripComments(landing))?.[1];
    expect(parseColour(there ?? "")).toEqual(parseColour(tokenValue("light", "--cited")));
  });
});

describe("contrast on paper, which is the same in both themes", () => {
  it("every paper text colour meets 4.5:1", () => {
    expect(failures("light", PAPER_PAIRS)).toEqual([]);
  });

  it("a cited line meets 4.5:1 on its band, on either paper", () => {
    const band = PAPERS.map((under) => ({ fg: "--paper-ink", bg: "--cited", under, min: 4.5 }));
    expect(THEMES.flatMap((theme) => failures(theme, band))).toEqual([]);
  });

  // The ground is the paper's own alarm colour mixed into it, by the
  // stylesheet, so its share is read from there.
  it("why a proof does not count meets 4.5:1 on its strip", () => {
    const css = stripComments(readFileSync(join(SRC, "compliance", "Sheets.css"), "utf8"));
    const share = /color-mix\(in srgb, var\(--paper-alarm\) (\d+)%, var\(--paper-top\)\)/.exec(css);
    const words = painted("light", "--paper-alarm");
    const [r, g, b] = words;
    const strip = over([r, g, b, Number(share?.[1]) / 100], painted("light", "--paper-top"));
    expect(ratio(words, strip)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("bar fills", () => {
  // DESIGN.md, "The Label Beside Rule": a fill never carries a fact alone,
  // so in light the amber and slate fills may sit under 3:1. They are
  // listed here rather than left out, with a floor, so a change to either
  // value is seen; in dark every fill meets 3:1.
  const fills = on(["--amber-fill", "--slate-fill"], 3);

  it("meet 3:1 on each ground in dark", () => {
    expect(failures("dark", fills)).toEqual([]);
  });

  it("stay above 2:1 in light, where the label beside them carries the fact", () => {
    expect(
      failures(
        "light",
        fills.map((pair) => ({ ...pair, min: 2 })),
      ),
    ).toEqual([]);
  });
});

describe("the transition block", () => {
  it("only points at tokens defined above it", () => {
    const pointers = transition.map(([name, value]) => [
      name,
      /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1],
    ]);
    expect(pointers.filter(([, target]) => target === undefined)).toEqual([]);
    const known = (target: string) => lightTokens.has(target) || constants.has(target);
    expect(pointers.filter(([, target]) => !known(target as string))).toEqual([]);
  });

  it("uses names that no other block defines", () => {
    const names = transition.map(([name]) => name);
    expect(names.filter((name) => lightTokens.has(name) || constants.has(name))).toEqual([]);
  });
});

describe("stylesheets outside tokens.css", () => {
  const RAW_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
  // The one raw colour left: the traceability drawer's scrim. It goes when
  // that drawer is rebuilt.
  const ALLOWED = [{ file: "components/TraceabilityDrawer.css", text: "rgba(0, 0, 0, 0.55)" }];

  function cssFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return cssFiles(path);
      return entry.name.endsWith(".css") ? [path] : [];
    });
  }

  it("hold no raw colour, only token names, the gallery's included", () => {
    const kit = cssFiles(resolve("kit"));
    expect(kit).not.toEqual([]);

    const found = [...cssFiles(SRC), ...kit]
      .filter((path) => path !== TOKENS_PATH)
      .flatMap((path) => {
        const file = relative(SRC, path).replace(/\\/g, "/");
        return stripComments(readFileSync(path, "utf8"))
          .split("\n")
          .filter((line) => RAW_COLOUR.test(line))
          .filter(
            (line) =>
              !ALLOWED.some((allowed) => allowed.file === file && line.includes(allowed.text)),
          )
          .map((line) => `${file}: ${line.trim()}`);
      });
    expect(found).toEqual([]);
  });
});
