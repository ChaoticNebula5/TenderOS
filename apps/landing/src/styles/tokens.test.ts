import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Reads the stylesheets as text and checks their colours: light is the web app's, the
// two dark blocks agree, and every text and line colour meets its contrast number on
// every ground it is drawn on, in both themes. Contrast is the WCAG 2 formula, with a
// translucent colour first laid over its ground. A document's shadow also darkens the
// ground; only the drawn page shows that, and e2e/checks.spec.ts measures it there.

type Rgba = [number, number, number, number];
type Rule = { media: string | null; selectors: string[]; props: Map<string, string> };

const APP_TOKENS = "../web/src/styles/tokens.css";
const SHEETS = ["tokens", "world", "documents", "chrome", "chapters", "responsive"];

// Every rule of a stylesheet, those inside @media included. @font-face and @keyframes
// hold no colour rule this test reads.
function parse(text: string, media: string | null = null): Rule[] {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  let at = 0;
  for (let open = css.indexOf("{"); open !== -1; open = css.indexOf("{", at)) {
    const head = css.slice(at, open).trim();
    let depth = 1;
    let close = open + 1;
    for (; depth > 0; close++) {
      if (css[close] === "{") depth++;
      if (css[close] === "}") depth--;
    }
    const body = css.slice(open + 1, close - 1);
    at = close;
    if (head.startsWith("@media")) rules.push(...parse(body, head));
    else if (!head.startsWith("@")) {
      const props = new Map<string, string>();
      for (const part of body.split(";")) {
        const colon = part.indexOf(":");
        if (colon > 0) props.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
      }
      rules.push({ media, selectors: head.split(",").map((s) => s.trim()), props });
    }
  }
  return rules;
}

const sheet = (name: string) => parse(readFileSync(`src/styles/${name}.css`, "utf8"));
const own = sheet("tokens");
const app = parse(readFileSync(APP_TOKENS, "utf8"));

const DARK_BY_SYSTEM = ':root:not([data-theme="light"])';
const DARK_BY_CHOICE = ':root[data-theme="dark"]';
const [light, darkBySystem, darkByChoice, constants] = own;
const [appLight, , , appConstants] = app;
const THEMES = { light, dark: darkByChoice };
type Theme = keyof typeof THEMES;

function colour(value: string | undefined): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value ?? "");
  if (hex) return [...[0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)), 1] as Rgba;
  const rgba = /^rgba\(([^)]+)\)$/.exec(value ?? "");
  if (rgba) return rgba[1].split(",").map(Number) as Rgba;
  throw new Error(`not a colour this test reads: ${value}`);
}

function token(theme: Theme, name: string): Rgba {
  return colour(THEMES[theme].props.get(name) ?? constants.props.get(name));
}

/** A property of the last rule with exactly this selector, as the cascade would take it. */
function declared(file: string, selector: string, prop: string): string {
  const rule = sheet(file).findLast((r) => r.selectors.includes(selector) && r.props.has(prop));
  if (!rule) throw new Error(`${file}.css has no ${prop} for ${selector}`);
  return rule.props.get(prop) as string;
}

const over = (top: Rgba, ground: Rgba): Rgba => [
  ...([0, 1, 2].map((i) => Math.round(top[3] * top[i] + (1 - top[3]) * ground[i])) as [
    number,
    number,
    number,
  ]),
  1,
];

function luminance(c: Rgba): number {
  const [r, g, b] = c.slice(0, 3).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(top: Rgba, ground: Rgba): number {
  const [hi, lo] = [luminance(over(top, ground)), luminance(ground)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

type Pair = [name: string, top: Rgba, ground: Rgba];
const under = (min: number, pairs: Pair[]) =>
  pairs
    .map(([name, top, ground]) => ({ name, ratio: contrast(top, ground) }))
    .filter(({ ratio }) => ratio < min)
    .map(({ name, ratio }) => `${name} is ${ratio.toFixed(2)}, needs ${min}`);

// The documents and the draft sheet are one flat paper, the same in both themes.
const PAPER = token("light", "--paper");
const PICKED = over(colour(declared("chapters", ".cl.on", "background")), PAPER);
const HOVERED = over(colour(declared("chapters", ".cl:hover", "background")), PAPER);
// The band over a cited line, on a document and in the overview's heading.
const BAND = token("light", "--cited");

/** Every fixed text colour in a stylesheet, with the selector that sets it. */
const fixedText = (file: string): [string, Rgba][] =>
  sheet(file)
    .filter((rule) => /^(#|rgb)/.test(rule.props.get("color") ?? ""))
    .map((rule) => [rule.selectors.join(", "), colour(rule.props.get("color"))]);

describe("the token blocks", () => {
  it("are light, dark by system, dark by choice, then the values both share", () => {
    expect(own.slice(0, 4).map(({ media, selectors }) => [media, ...selectors])).toEqual([
      [null, ":root"],
      ["@media (prefers-color-scheme: dark)", DARK_BY_SYSTEM],
      [null, DARK_BY_CHOICE],
      [null, ":root"],
    ]);
    expect(light.props.get("color-scheme")).toBe("light");
    expect(darkByChoice.props.get("color-scheme")).toBe("dark");
  });

  it("hold the same dark twice", () => {
    expect([...darkBySystem.props]).toEqual([...darkByChoice.props]);
  });

  it("define the same names in light and in dark", () => {
    expect([...darkByChoice.props.keys()]).toEqual([...light.props.keys()]);
  });
});

describe("the web app's colours", () => {
  const shared = [...light.props.keys()].filter(
    (name) => name.startsWith("--") && appLight.props.has(name),
  );

  it("are read from the app's own blocks", () => {
    expect(appLight.selectors).toEqual([":root"]);
    expect(appConstants.selectors).toEqual([":root"]);
    expect(shared).toEqual([
      "--bg",
      "--ink",
      "--ink-2",
      "--ink-3",
      "--amber",
      "--slate",
      "--alarm",
      "--rule",
      "--rule-2",
    ]);
  });

  it.each(shared)("light %s is the app's", (name) => {
    expect(colour(light.props.get(name))).toEqual(colour(appLight.props.get(name)));
  });

  it.each(["--paper-line", "--paper-amber"])("%s is the app's, in both themes", (name) => {
    expect(colour(constants.props.get(name))).toEqual(colour(appConstants.props.get(name)));
    expect(light.props.has(name)).toBe(false);
  });
});

describe.each(Object.keys(THEMES) as Theme[])("contrast on the page in %s", (theme) => {
  const t = (name: string) => token(theme, name);
  const bg = t("--bg");

  it("text meets 4.5:1", () => {
    const names = ["--ink", "--ink-2", "--ink-3", "--amber", "--slate", "--alarm"];
    expect(under(4.5, names.map((name): Pair => [name, t(name), bg]))).toEqual([]);
  });

  it("the heading's text meets 4.5:1 on its band", () => {
    expect(declared("chapters", ".cited", "color")).toBe("inherit");
    expect(under(4.5, [["--ink on the band", t("--ink"), over(BAND, bg)]])).toEqual([]);
  });

  it("button labels and selected text meet 4.5:1 on their fills", () => {
    const fills = ["--ink", "--amber", "--alarm"];
    expect(under(4.5, fills.map((name): Pair => [`--bg on ${name}`, bg, t(name)]))).toEqual([]);
  });

  it("the focus ring meets 3:1 on the page and on the draft sheet", () => {
    const ring = declared("chapters", ".sheet :focus-visible", "outline-color");
    expect(ring).toBe("var(--paper-amber)");
    expect(
      under(3, [
        ["--amber", t("--amber"), bg],
        ["--paper-amber on the sheet", t("--paper-amber"), PAPER],
        ["--paper-amber on the selected row", t("--paper-amber"), PICKED],
      ]),
    ).toEqual([]);
  });
});

describe("contrast on paper, the same in both themes", () => {
  it("the documents and the draft sheet are the same flat paper", () => {
    expect(declared("documents", ".card", "background")).toBe("var(--paper)");
    expect(declared("chapters", ".sheet", "background")).toBe("var(--paper)");
    for (const name of ["--paper", "--cited"]) {
      expect(constants.props.has(name)).toBe(true);
      expect(light.props.has(name)).toBe(false);
    }
  });

  it("a cited line and the overview's heading wear the same band", () => {
    expect(declared("chapters", ".cited", "background")).toContain("(var(--cited),var(--cited))");
    for (const state of ["lit", "cited"]) {
      expect(declared("documents", `[data-s="${state}"] .ct`, "background")).toBe("var(--cited)");
    }
  });

  it("every text colour of the documents meets 4.5:1", () => {
    const texts = fixedText("documents");
    expect(texts.length).toBeGreaterThan(10);
    expect(under(4.5, texts.map(([name, text]): Pair => [name, text, PAPER]))).toEqual([]);
  });

  it("the text a cited line can hold meets 4.5:1 on its highlight", () => {
    const pairs = [".c-row", ".c-t", ".row b", '[data-s="lit"] .ct span'].map((name): Pair => [
      `${name} on the highlight`,
      colour(declared("documents", name, "color")),
      over(BAND, PAPER),
    ]);
    expect(under(4.5, pairs)).toEqual([]);
  });

  it("every text colour of the draft sheet meets 4.5:1, its rows hovered and selected", () => {
    const texts = fixedText("chapters");
    expect(texts.map(([name]) => name)).toContain(".sh");
    const pairs = texts.flatMap(([name, text]): Pair[] => [
      [`${name} on the sheet`, text, PAPER],
      // The sheet's heading is not in a row.
      ...(name === ".sh"
        ? []
        : [
            [`${name} on a hovered row`, text, HOVERED] as Pair,
            [`${name} on the selected row`, text, PICKED] as Pair,
          ]),
    ]);
    expect(under(4.5, pairs)).toEqual([]);
  });

  it("the tick, the cross and the dash meet 3:1 on a selected row", () => {
    const marks = [".cl.ok .bx", ".cl.no .bx", ".cl.flag .bx"].map((name): Pair => [
      name,
      colour(declared("chapters", name, "border-color")),
      PICKED,
    ]);
    expect(under(3, marks)).toEqual([]);
  });
});

// Lines that stay under 3:1. Each is decoration, or has its meaning in text beside it,
// or outlines a button that its own text names. They are listed with a floor, so a
// change that makes one fainter is seen.
describe("lines under 3:1, each with its floor", () => {
  const ring = (state: string) =>
    colour(
      /#[0-9a-f]{6}/i.exec(declared("documents", `[data-s="${state}"] .card::after`, "box-shadow"))?.[0],
    );

  it("the state rings on the documents, whose labels say the state", () => {
    const pairs = ["lit", "part", "gap"].map((state): Pair => [`${state} ring`, ring(state), PAPER]);
    expect(under(2.4, pairs)).toEqual([]);
  });

  it("the wires where they cross a document", () => {
    const pairs = (Object.keys(THEMES) as Theme[]).flatMap((theme) =>
      ["--amber", "--slate", "--alarm"].map((name): Pair => [
        `${theme} ${name}`,
        token(theme, name),
        PAPER,
      ]),
    );
    expect(under(2.2, pairs)).toEqual([]);
  });

  it("the impact lines, button outlines and hairlines on the page", () => {
    const floors = { "--edge": 1.5, "--rule": 1.25, "--rule-2": 1.1 };
    const found = (Object.keys(THEMES) as Theme[]).flatMap((theme) =>
      Object.entries(floors).flatMap(([name, floor]) =>
        under(floor, [[`${theme} ${name}`, token(theme, name), token(theme, "--bg")]]),
      ),
    );
    expect(found).toEqual([]);
  });

  it("the empty box beside a statement not yet opened", () => {
    const box = colour(declared("chapters", ".bx", "border").replace(/^2px solid /, ""));
    expect(under(1.6, [["box on the selected row", box, PICKED]])).toEqual([]);
  });

  it("the outlines that part a document and the draft sheet from the light page", () => {
    const outline = colour(/rgba\([^)]+\)$/.exec(light.props.get("--cshadow") ?? "")?.[0]);
    // An outline and nothing else: the sheet lies in the page and has no shadow.
    expect(declared("chapters", ".sheet", "box-shadow")).toBe("0 0 0 1px var(--paper-line)");
    const bg = token("light", "--bg");
    expect(
      under(1.25, [
        ["a document's outline", outline, bg],
        ["the sheet's outline", token("light", "--paper-line"), bg],
      ]),
    ).toEqual([]);
  });
});

describe("fixed colours", () => {
  // Paper is the one thing drawn in colours that are not tokens.
  const ON_SHEET = /^\.(sheet|sh|cl|bx)\b/;
  const THEMED = /^(\.lb|\.w-|\.pulse|#thread|#tend)/;

  it("appear only in the rules that draw paper", () => {
    const found = SHEETS.flatMap((name) =>
      (name === "tokens" ? own.slice(4) : sheet(name))
        .filter((rule) => [...rule.props.values()].some((v) => /#[0-9a-f]{3,8}\b|rgba?\(/i.test(v)))
        .flatMap((rule) => rule.selectors)
        .filter((selector) =>
          name === "documents" ? THEMED.test(selector) : !(name === "chapters" && ON_SHEET.test(selector)),
        )
        .map((selector) => `${name}.css: ${selector}`),
    );
    expect(found).toEqual([]);
  });
});
