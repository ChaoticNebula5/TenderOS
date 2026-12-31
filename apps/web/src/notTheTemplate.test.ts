import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The look and the words of a generated page, kept out of the app and of the landing
// page (DESIGN.md, "Not the template" and "Words"). One file reads both apps, because
// two copies of the rules would drift. It sees what a stylesheet or a sentence shows;
// DESIGN.md lists what only a person can judge.
//
// An exception is a named entry in ALLOWED with its reason. One that no longer matches
// anything fails too, so the lists cannot go stale.

const APPS = join(process.cwd(), "..");
const FOLDERS = ["web/src", "web/kit", "landing/src"];
const PAGES = ["web/index.html", "landing/index.html"];

const ALLOWED = {
  // The only places for the serif: the titles of pages, sections and cards with the
  // wordmark, then what is a document.
  serif: [
    "web/src/index.css h1",
    "web/src/index.css h2",
    "web/src/index.css h3",
    "web/src/components/Wordmark.css .tender-wordmark",
    "web/src/components/ui/Card.css .card__title",
    "web/src/components/ui/EmptyState.css .empty-state__title",
    "web/src/components/ui/Outcome.css .outcome__title",
    // A bid's days left, as the design draws them: the one figure a person reads
    // down the list for.
    "web/src/home/BidRow.css .bid-row__days",
    // The same figure at the top of the Bid page. And the sign-off's record there is
    // a document: its title and the approver's own words.
    "web/src/routes/Bid.css .bid-head__days",
    "web/src/routes/Bid.css .bid-record__title",
    "web/src/routes/Bid.css .bid-record__quote",
    // A bid's fields, on New bid and Edit details. The bid's name is its title on every
    // other page, so the field it is typed in is set as one. And the days left and the
    // amount read back under their fields, as the row's days left are set: figures there
    // to catch a slip.
    "web/src/bidform/BidFields.css .bid-fields__name .form-field .form-field__control",
    "web/src/bidform/BidFields.css .bid-fields__figure",
    // Edit details: the new value of each detail being changed, which is what that page
    // is there to check.
    "web/src/routes/BidEdit.css .bid-edit .bid-edit__now",
    // The full history: a decision, how the bid stands, and a run starting or ending
    // stand out from everything else by size, as a title does.
    "web/src/routes/BidHistory.css .bid-history__entry--large .bid-history__did",
    // What the tender asks the bidder to send: the tender's own words, on paper.
    "web/src/documents/page/SendList.css .send-item__name",
    "landing/src/styles/chapters.css h1",
    "landing/src/styles/chapters.css h2",
    "landing/src/styles/chrome.css .mark",
    "web/src/components/ui/EvidenceSlip.css .slip__title",
    "web/src/components/ui/EvidenceSlip.css .slip__open.btn",
    "web/src/components/ui/EvidenceSlip.css .slip__excerpt",
    "web/src/components/ui/PaperFigure.css .paper-figure__quote",
    // The clause's own heading over those words.
    "web/src/components/ui/PaperFigure.css .paper-figure__heading",
    // On the Compliance page: the words of the proof, which are a document's; the
    // sentence of a row that needs a person, which is the news of the row and stands out
    // from the rest by size, as a title does; the question to send to the client, which
    // is a letter's; and the title of the form in which a person gives another answer.
    "web/src/compliance/Sheets.css .proof__quote",
    "web/src/compliance/AnswerList.css .answer--news .answer__says",
    "web/src/compliance/AnswerList.css .answer__question > blockquote",
    "web/src/compliance/AnswerForm.css .requirement-form .answer-form__title",
    // The question a review ends in, which is the most important thing on the page
    // while it is asked.
    "web/src/components/ui/ReviewBar.css .review-bar .review-bar__question",
    // The letter beside the sign-in form is a document, and its seal's initials are
    // cut in the letter's own face.
    "web/src/signin/Letter.css .letter__sheet",
    "web/src/signin/Letter.css .letter__initials",
    "landing/src/styles/chapters.css .tx",
    "landing/src/styles/documents.css .c-t",
    "landing/src/styles/documents.css .c-p",
  ],
  // The headings that are labels: each names the list or the panel under it, inside
  // something with a title of its own. By the rule that keeps them in the interface's
  // face. Every other heading is a title, in the serif.
  labels: {
    "web/src/index.css .heading-label": [
      "web/src/components/TraceabilityDrawer.tsx: Cited",
      "web/src/components/TraceabilityDrawer.tsx: piece of in-scope evidence not cited",
      "web/src/components/TraceabilityDrawer.tsx: People",
      "web/src/routes/GraphExplorer.tsx: graph contradiction",
      "web/src/routes/GraphExplorer.tsx: Neighbors",
      "web/src/routes/ProposalWorkspace.tsx: Claims",
    ],
    "web/src/components/ui/Queue.css .queue__heading": [
      "web/src/components/ui/Queue.tsx: {heading}",
    ],
  },
  // The words marked in a heading, one set to a heading, each in the band of a cited line.
  emphasis: [
    // The Bid page's large line: what needs this person on this bid, and only when
    // the move is theirs. With one exception, a win: "Your team won this one." is
    // marked for every member, though nothing is asked of them. This test sees the
    // element and not the words, so bidWords.test.ts holds that rule over every case.
    "web/src/bid/WhatHappensNow.tsx mark.bid-now__marked",
    // The Documents page's title: what needs this person among the bid's files and the
    // papers to send, and only when they can do it now.
    "web/src/documents/page/DocsNow.tsx mark.docs-now__marked",
    // The Requirements and the Compliance page's title: how many need this person, or the
    // review that needs a yes, and only when they can do it now. Each page's own
    // titleWords.test.ts holds that rule over every case.
    "web/src/requirementList/ReqsNow.tsx mark.reqs-now__marked",
    // What needs this person: an action needed is what Home is for, so its title
    // carries the screen's one emphasis. Only while something does.
    "web/src/routes/Home.tsx mark.home__marked",
    // The overview's, which is about citing a source.
    "landing/src/chapters/Overview.tsx mark.cited",
  ],
  // The words marked anywhere else.
  marks: [
    // The line a requirement came from, on its paper.
    "web/src/components/ui/PaperFigure.tsx mark.paper-figure__cited",
    // A word that a search found in a requirement: a line under it, and never the band.
    "web/src/requirementList/FoundWords.tsx mark.requirement__found",
  ],
  // What floats: it lies over the page, or turns and can be thrown.
  shadow: [
    "web/src/shell/AccountMenu.css .account__panel",
    "web/src/components/TraceabilityDrawer.css .trace-drawer",
    // The list that "Jump to" opens lies over the requirements, as the account menu's does.
    "web/src/requirementList/JumpTo.css .jump-to__panel",
    // On the Compliance page the sheet "You have" lies over the sheet "They ask".
    "web/src/compliance/Sheets.css .paper.have-sheet",
    // A sheet of paper on a desk: the letter beside the sign-in form is a picture of one.
    "web/src/signin/Letter.css .letter__sheet",
    "landing/src/styles/documents.css .card",
    "landing/src/styles/documents.css .card.held",
  ],
  // The landing's fades, which keep text readable where documents pass behind it.
  gradient: [
    "landing/src/styles/world.css #scrimL",
    "landing/src/styles/world.css #scrimR",
    "landing/src/styles/responsive.css .col::before",
  ],
  // The shade over the page behind the open drawer.
  blackOrWhite: ["web/src/components/TraceabilityDrawer.css .trace-drawer__scrim"],
  // The impact summary's lines, each shown as the wave reaches it.
  keyframes: ["landing/src/styles/chapters.css fin"],
  words: [
    // A tender's own words, and its paperwork's.
    { file: "web/kit/reviewPages.tsx", text: "each worth at least ₹20 crore" },
    { file: "landing/src/data/tender.ts", text: "net worth" },
    { file: "landing/src/data/tender.ts", text: "Net worth" },
    { file: "landing/src/data/tender.ts", text: "shall be named at bid stage" },
    { file: "landing/src/data/tender.ts", text: "Three named engineers" },
    // The api's own words for a finding, which the sign-off page says too.
    {
      file: "web/src/bid/historyWords.ts",
      text: "a person removed from the roster who is still named",
    },
    // The stack, stated beside the link to the source for a reader who opens the code.
    {
      file: "landing/src/chapters/Submission.tsx",
      text: "Built with LangGraph, Gemini, PostgreSQL and Neo4j.",
    },
  ],
};

// ---- Stylesheets ----

type Declaration = { property: string; value: string };
type Rule = { head: string; inside: string[]; declarations: Declaration[] };

/** Splits at a character, but not inside brackets. */
function split(text: string, at: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const character of text) {
    if (character === "(") depth++;
    if (character === ")") depth--;
    if (character === at && depth === 0) parts.push("");
    else parts[parts.length - 1] += character;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Every rule of a stylesheet, with the @-rules it is inside. */
function parse(css: string): Rule[] {
  const rules: Rule[] = [];
  const open: Rule[] = [];
  let text = "";
  const declare = () => {
    const colon = text.indexOf(":");
    if (colon > 0) {
      open.at(-1)?.declarations.push({
        property: text.slice(0, colon).trim().toLowerCase(),
        value: text
          .slice(colon + 1)
          .trim()
          .replace(/\s+/g, " "),
      });
    }
    text = "";
  };
  for (const character of css.replace(/\/\*[\s\S]*?\*\//g, " ")) {
    if (character === "{") {
      const inside = open.map(({ head }) => head).filter((head) => head.startsWith("@"));
      const rule = { head: text.trim().replace(/\s+/g, " "), inside, declarations: [] };
      rules.push(rule);
      open.push(rule);
      text = "";
    } else if (character === "}") {
      declare();
      open.pop();
    } else if (character === ";") {
      declare();
    } else {
      text += character;
    }
  }
  return rules;
}

/** Every value a custom property is given, so that both themes are looked at. */
type Tokens = Map<string, string[]>;

function tokensIn(rules: Rule[]): Tokens {
  const tokens: Tokens = new Map();
  for (const { property, value } of rules.flatMap(({ declarations }) => declarations)) {
    if (property.startsWith("--")) tokens.set(property, [...(tokens.get(property) ?? []), value]);
  }
  return tokens;
}

/** A value with its custom properties replaced, once for each value they can have. */
function resolve(value: string, tokens: Tokens): string[] {
  const use = /var\((--[\w-]+)(?:,[^()]*)?\)/.exec(value);
  if (!use) return [value];
  const [whole, name] = use;
  return (tokens.get(name) ?? ["unknown"]).flatMap((given) =>
    resolve(
      value.replaceAll(whole, () => given),
      tokens,
    ),
  );
}

type Layer = { inset: boolean; x: number; y: number; blur: number };

/** The layers of a shadow. Its colour does not matter here. */
function layers(value: string): Layer[] {
  return split(value, ",").map((layer) => {
    const [x = 0, y = 0, blur = 0] = split(layer, " ").map(parseFloat).filter(Number.isFinite);
    return { inset: /\binset\b/.test(layer), x, y, blur };
  });
}

/** The stops of every gradient in a value, without their positions. */
function gradients(value: string): string[][] {
  return [...value.matchAll(/-gradient\(/g)].map((match) => {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    for (; depth > 0 && end < value.length; end++) {
      if (value[end] === "(") depth++;
      if (value[end] === ")") depth--;
    }
    return split(value.slice(start, end - 1), ",")
      .filter(
        (stop) => !/^(to |from |at |circle|ellipse|closest|farthest|-?[\d.]+(deg|turn))/.test(stop),
      )
      .map((stop) => stop.replace(/( [\d.]+(%|px))+$/, ""));
  });
}

const LAYOUT_PROPERTY =
  /^(all|(min-|max-)?(width|height)|margin.*|padding.*|inset.*|top|right|bottom|left|grid-.*|flex.*)$/;

// Each check names what it found in one declaration, or returns nothing. `values` holds
// the value once for each theme.
type Check = (property: string, values: string[], rule: Rule) => boolean;
const CHECKS: Record<string, Check> = {
  italic: (property, values) =>
    ["font", "font-style"].includes(property) && values.some((v) => /\b(italic|oblique)\b/.test(v)),

  serif: (property, values, { head }) =>
    ["font", "font-family"].includes(property) &&
    head !== "@font-face" &&
    values.some((v) => /newsreader/i.test(v)),

  // The fonts for Indian scripts are offered from thinner weights, which no text asks for.
  "type thinner than 400": (property, values, { head, declarations }) =>
    ["font", "font-weight"].includes(property) &&
    (head !== "@font-face" || declarations.some(({ value }) => /newsreader/i.test(value))) &&
    values.some((v) => /(^| )([1-3]\d\d|lighter)( |$)/.test(v)),

  "a glow": (property, values) =>
    property === "text-shadow"
      ? values.some((v) => v !== "none")
      : property === "box-shadow" &&
        values.flatMap(layers).some(({ x, y, blur }) => blur > 0 && x === 0 && y === 0),

  shadow: (property, values) =>
    property === "box-shadow" && values.flatMap(layers).some(({ blur }) => blur > 0),

  "glass, blur or text filled with a picture": (property, values) =>
    /^(-webkit-)?backdrop-filter$/.test(property) ||
    (property === "filter" && values.some((v) => /\b(blur|drop-shadow)\(/.test(v))) ||
    (/^(-webkit-)?background(-clip)?$/.test(property) && values.some((v) => /\btext\b/.test(v))),

  gradient: (_property, values) =>
    values.flatMap(gradients).some((stops) => new Set(stops).size > 1),

  "a side stripe": (property, values) =>
    (/^border-(left|right|inline|inline-start|inline-end)(-width)?$/.test(property) &&
      values.some((v) => split(v, " ").some((part) => parseFloat(part) > 1))) ||
    (property === "border-width" &&
      values.some((v) => {
        const [top, right, bottom = top, left = right] = split(v, " ").map(parseFloat);
        return top === 0 && bottom === 0 && Math.max(right, left) > 1;
      })) ||
    (property === "box-shadow" &&
      values
        .flatMap(layers)
        .some(({ inset, x, y, blur }) => inset && Math.abs(x) > 1 && y === 0 && blur === 0)),

  "tracked or uppercase text": (property, values) =>
    (property === "letter-spacing" && values.some((v) => parseFloat(v) > 0)) ||
    (property === "text-transform" && values.includes("uppercase")) ||
    (property.startsWith("font-variant") && values.some((v) => /\bsmall-caps\b/.test(v))),

  blackOrWhite: (property, values) =>
    !property.includes("shadow") &&
    values.some((v) =>
      /#(0{3,4}|0{6}([\da-f]{2})?|f{3,4}|f{6}([\da-f]{2})?)\b|rgba?\( ?(0[, ]+0[, ]+0|255[, ]+255[, ]+255)\b|(^|[ (,])(black|white)\b(?!-)/i.test(
        v,
      ),
    ),

  "a transition of layout, or of everything": (property, values) =>
    /^transition(-property)?$/.test(property) &&
    values.some((v) => split(v, ",").some((part) => LAYOUT_PROPERTY.test(split(part, " ")[0]))),

  "a curve that overshoots": (_property, values) =>
    values.some((v) =>
      [...v.matchAll(/cubic-bezier\(([^)]*)\)/g)].some(([, points]) => {
        const [, y1, , y2] = points.split(",").map(Number);
        return [y1, y2].some((y) => y < 0 || y > 1);
      }),
    ),

  "motion without an end": (property, values) =>
    /^animation(-iteration-count)?$/.test(property) && values.some((v) => /\binfinite\b/.test(v)),
};

/** Everything a check finds in a stylesheet, as "file selector". */
function found(check: string, file: string, rules: Rule[], tokens = tokensIn(rules)): string[] {
  return rules.flatMap((rule) =>
    rule.declarations.some(({ property, value }) =>
      CHECKS[check](property, resolve(value, tokens), rule),
    )
      ? split(rule.head, ",").map((selector) => `${file} ${selector}`)
      : [],
  );
}

// ---- Text ----

const BANNED =
  /\b(real(ly)?|actual(ly)?|quiet(ly)?|worth|named|seamless(ly)?|unlock(s|ed|ing)?|powerful(ly)?|effortless(ly)?|leverag(e|es|ed|ing)|streamlin(e|es|ed|ing)|elevat(e|es|ed|ing)|AI[- ](powered|driven|verified|native|first)|powered by|Gemini|GPT[-\w]*|Claude|OpenAI|Anthropic|Llama|Mistral)\b|[\p{Extended_Pictographic}✦✧]/iu;

/**
 * The text of a source file that a person can read: what stands between tags, and every
 * string that is not a module's name, a type, a class name or another name in the code.
 * Comments are not text. Also every element that sets words apart inside a heading, as
 * "tag.class": one made for that, or a <span> with a class.
 */
function readable(
  source: string,
  file = "sample.tsx",
): { texts: string[]; emphasis: string[]; marks: string[] } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const texts: string[] = [];
  const emphasis: string[] = [];
  // Marked words outside a heading: the band must not spread there unseen.
  const marks: string[] = [];
  const visit = (node: ts.Node, heading: boolean) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxAttribute(node) && /^(className|data-.*)$/.test(node.name.getText(tree))) return;
    const tag = ts.isJsxElement(node) ? node.openingElement.tagName.getText(tree) : "";
    const styled =
      ts.isJsxElement(node) &&
      /\bclassName=["{]+([^"{}]*)/.exec(node.openingElement.attributes.getText(tree));
    if (heading && (/^(em|i|b|strong|mark)$/.test(tag) || (tag === "span" && styled))) {
      emphasis.push(styled ? `${tag}.${styled[1]}` : tag);
    } else if (tag === "mark") {
      marks.push(styled ? `${tag}.${styled[1]}` : tag);
    }
    if (
      ts.isJsxText(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      const text = node.text.replace(/\s+/g, " ").trim();
      // A name in the code ("is-named", "worth") is one word in lower case.
      if (text !== "" && (ts.isJsxText(node) || !/^[a-z][\w:./-]*$/.test(text))) texts.push(text);
    }
    ts.forEachChild(node, (child) => visit(child, heading || /^h[1-6]$/.test(tag)));
  };
  visit(tree, false);
  return { texts, emphasis, marks };
}

/**
 * Every heading with its classes, named by its words. What stands in braces is left out,
 * unless the heading has nothing else.
 */
function headings(source: string, file = "sample.tsx"): { name: string; classes: string[] }[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const all: { name: string; classes: string[] }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && /^h[1-6]$/.test(node.openingElement.tagName.getText(tree))) {
      const inside = (wanted: (child: ts.Node) => boolean) =>
        node.children
          .filter(wanted)
          .map((child) => child.getText(tree))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      const classes = /\bclassName=["{]+([^"{}]*)/.exec(
        node.openingElement.attributes.getText(tree),
      );
      all.push({
        name: inside(ts.isJsxText) || inside(() => true),
        classes: classes?.[1].split(" ") ?? [],
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return all;
}

/** What a page asks Google's fonts for, as "family:axes@values". */
const askedOfGoogle = (html: string): string[] =>
  [...html.matchAll(/[?&]family=([^&"]+)/g)].map(([, family]) => family);

/** A page's title and its description. */
const inPage = (html: string): string[] =>
  [...html.matchAll(/<title>([^<]*)<\/title>|content="([^"]*)"/g)].map(
    ([, title, content]) => title ?? content,
  );

// ---- The two apps ----

function files(folder: string, wanted: RegExp): string[] {
  return readdirSync(join(APPS, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return files(path, wanted);
    return wanted.test(entry.name) ? [path] : [];
  });
}

const read = (file: string) => readFileSync(join(APPS, file), "utf8");

const sheets = FOLDERS.flatMap((folder) => files(folder, /\.css$/)).map((file) => ({
  file,
  rules: parse(read(file)),
}));
// Each app's own custom properties: the gallery draws with the app's.
const tokensOf = (app: string) =>
  tokensIn(sheets.filter(({ file }) => file.startsWith(app)).flatMap(({ rules }) => rules));
const TOKENS: Record<string, Tokens> = { web: tokensOf("web/"), landing: tokensOf("landing/") };

const sources = FOLDERS.flatMap((folder) => files(folder, /(?<!\.test|\.d)\.tsx?$/)).map(
  (file) => ({ file, ...readable(read(file), file), headings: headings(read(file), file) }),
);
const texts = [...sources, ...PAGES.map((file) => ({ file, texts: inPage(read(file)) }))].flatMap(
  ({ file, texts }) => texts.map((text) => ({ file, text })),
);

const everywhere = (check: string) => [
  ...new Set(
    sheets.flatMap(({ file, rules }) => found(check, file, rules, TOKENS[file.split("/")[0]])),
  ),
];

describe("the stylesheets of the app and the landing page", () => {
  it("are all read", () => {
    // An empty list would pass every check below.
    expect(sheets.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        "web/src/index.css",
        "web/src/styles/tokens.css",
        "web/kit/kit.css",
        "landing/src/styles/documents.css",
      ]),
    );
  });

  it.each(Object.keys(CHECKS))("hold %s only where it is allowed", (check) => {
    const allowed = (ALLOWED as Record<string, unknown>)[check] ?? [];
    expect(everywhere(check).sort()).toEqual([...(allowed as string[])].sort());
  });

  it("have no keyframes but the ones allowed, and those change opacity alone", () => {
    const declared = sheets.flatMap(({ file, rules }) =>
      rules
        .filter(({ head }) => head.startsWith("@keyframes"))
        .map(({ head }) => `${file} ${head.slice("@keyframes ".length)}`),
    );
    expect(declared).toEqual(ALLOWED.keyframes);
    const changed = sheets
      .flatMap(({ rules }) => rules)
      .filter(({ inside }) => inside.some((head) => head.startsWith("@keyframes")))
      .flatMap(({ declarations }) => declarations.map(({ property }) => property));
    expect(new Set(changed)).toEqual(new Set(["opacity"]));
  });

  it.each(Object.entries(ALLOWED.labels))(
    "keep a heading with %s in the interface's face, and only those listed",
    (rule, listed) => {
      const [file, selector] = rule.split(" ");
      const faces = sheets
        .filter((sheet) => sheet.file === file)
        .flatMap(({ rules }) => rules.filter(({ head }) => head === selector))
        .flatMap(({ declarations }) => declarations)
        .filter(({ property }) => property === "font-family")
        .flatMap(({ value }) => resolve(value, TOKENS[file.split("/")[0]]));
      expect(faces).toEqual([expect.stringMatching(/^"?Archivo\b/)]);

      const labels = sources.flatMap(({ file, headings }) =>
        headings
          .filter(({ classes }) => classes.includes(selector.slice(1)))
          .map(({ name }) => `${file}: ${name}`),
      );
      expect(labels.sort()).toEqual([...listed].sort());
    },
  );

  it("are given the serif upright at 400 alone, on the page that asks Google for it", () => {
    // A weight or a slant that is not loaded cannot be drawn by mistake.
    expect(askedOfGoogle(read("landing/index.html")).filter((f) => /^Newsreader/.test(f))).toEqual([
      "Newsreader:opsz,wght@6..72,400",
    ]);
  });
});

describe("the words of the app and the landing page", () => {
  it("are all read", () => {
    const samples = [
      "web/src/organisation/YourAccount.tsx: Your account",
      "web/kit/pages.tsx: Add someone",
      "landing/src/chapters/Submission.tsx: See the code on GitHub",
      "landing/index.html: TenderOS, bid management for tenders",
    ];
    const all = new Set(texts.map(({ file, text }) => `${file}: ${text}`));
    expect(samples.filter((sample) => !all.has(sample))).toEqual([]);
  });

  it("hold none of the banned ones, outside the phrases that are allowed", () => {
    const banned = texts.flatMap(({ file, text }) => {
      const rest = ALLOWED.words
        .filter((allowed) => allowed.file === file)
        .reduce((left, allowed) => left.replaceAll(allowed.text, ""), text);
      const word = BANNED.exec(rest)?.[0];
      return word === undefined ? [] : [`${file}: "${word}" in "${text}"`];
    });
    expect(banned).toEqual([]);
  });

  it("still hold every phrase that is allowed, and each needs its allowance", () => {
    const stale = ALLOWED.words.filter(
      (allowed) =>
        !BANNED.test(allowed.text) ||
        !texts.some(({ file, text }) => file === allowed.file && text.includes(allowed.text)),
    );
    expect(stale).toEqual([]);
  });

  it("set words apart in a heading only where it is allowed, and once", () => {
    expect(
      sources.flatMap(({ file, emphasis }) => emphasis.map((part) => `${file} ${part}`)),
    ).toEqual(ALLOWED.emphasis);
  });

  it("mark words outside a heading only where it is allowed", () => {
    expect(sources.flatMap(({ file, marks }) => marks.map((part) => `${file} ${part}`))).toEqual(
      ALLOWED.marks,
    );
  });
});

// The checks on small samples: a check that finds nothing anywhere would pass above.
describe("each check", () => {
  const finds = (check: string, css: string) => found(check, "a.css", parse(css)).length > 0;

  it.each([
    ["italic", ".a { font-style: italic }"],
    ["italic", "@font-face { font-style: oblique }"],
    ["italic", ".a { font: italic 400 1rem serif }"],
    ["serif", ":root { --d: 'Newsreader', serif } .a { font-family: var(--d) }"],
    ["type thinner than 400", ":root { --w: 350 } h1 { font-weight: var(--w) }"],
    ["type thinner than 400", "h1 { font: 300 3rem serif }"],
    ["type thinner than 400", "h1 { font-weight: lighter }"],
    ["type thinner than 400", "@font-face { font-family: Newsreader; font-weight: 200 800 }"],
    ["a glow", ".a { box-shadow: 0 0 80px -4px red }"],
    ["a glow", ".a { text-shadow: 0 1px 2px red }"],
    ["shadow", ":root { --s: 0 1px 2px red } .a { box-shadow: var(--s) }"],
    [
      "shadow",
      ":root { --s: none } @media print { :root { --s: 0 1px 2px red } } .a { box-shadow: var(--s) }",
    ],
    ["shadow", ".a { box-shadow: 0 0 0 1px red, 0 18px 30px -22px rgba(60, 40, 15, 0.4) }"],
    ["glass, blur or text filled with a picture", ".a { backdrop-filter: blur(8px) }"],
    ["glass, blur or text filled with a picture", ".a { filter: blur(40px) }"],
    ["glass, blur or text filled with a picture", ".a { -webkit-background-clip: text }"],
    ["gradient", ".a { background: linear-gradient(168deg, #f8f2e6 0%, #eee5d3 100%) }"],
    ["gradient", ".a { background: radial-gradient(circle at 50% 50%, var(--x), transparent) }"],
    ["a side stripe", ".a { border-left: 3px solid red }"],
    ["a side stripe", ".a { border-width: 0 0 0 4px }"],
    ["a side stripe", ".a { box-shadow: inset 3px 0 0 red }"],
    ["tracked or uppercase text", ".a { text-transform: uppercase }"],
    ["tracked or uppercase text", ":root { --t: 0.08em } .a { letter-spacing: var(--t) }"],
    ["blackOrWhite", ".a { color: #FFF }"],
    ["blackOrWhite", ".a { background: rgba(0, 0, 0, 0.5) }"],
    ["blackOrWhite", ".a { border: 1px solid black }"],
    ["a transition of layout, or of everything", ".a { transition: all 0.2s }"],
    ["a transition of layout, or of everything", ".a { transition: color 1s, max-height 0.2s }"],
    ["a curve that overshoots", ".a { transition: color 1s cubic-bezier(0.3, 1.6, 0.6, 1) }"],
    ["motion without an end", ".a { animation: pulse 2s infinite }"],
  ])("%s is found in %s", (check, css) => {
    expect(finds(check, css)).toBe(true);
  });

  it.each([
    ["italic", ".a { font-style: normal }"],
    ["serif", "@font-face { font-family: 'Newsreader' }"],
    ["type thinner than 400", "h1 { font-weight: 400 } h3 { font: 500 1rem / 1.35 serif }"],
    ["type thinner than 400", "@font-face { font-family: Newsreader; font-weight: 400 500 }"],
    ["type thinner than 400", "@font-face { font-family: 'Noto Sans'; font-weight: 100 900 }"],
    ["a transition of layout, or of everything", ".a { transition: background-size 0.65s }"],
    ["a glow", ".a { box-shadow: 0 0 0 1px red }"],
    ["shadow", ".a { box-shadow: inset 0 0 0 6px rgba(0, 0, 0, 0.1) }"],
    ["gradient", ".a { background: linear-gradient(var(--t), var(--t)), var(--bg) }"],
    ["a side stripe", ".a { border-left: 1px solid red }"],
    ["a side stripe", ".a { border-width: 0 2px 2px 0 }"],
    ["tracked or uppercase text", ".a { letter-spacing: -0.01em }"],
    ["tracked or uppercase text", ".a { text-transform: capitalize }"],
    ["blackOrWhite", ".a { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.2); color: #fffdf9 }"],
    ["a transition of layout, or of everything", ".a { transition: border-color 0.2s, color 1s }"],
    ["a curve that overshoots", ".a { transition: color 1s cubic-bezier(0.2, 0.7, 0.2, 1) }"],
  ])("%s is not found in %s", (check, css) => {
    expect(finds(check, css)).toBe(false);
  });

  const words = (source: string) =>
    readable(source).texts.flatMap((text) => BANNED.exec(text)?.[0] ?? []);

  it.each([
    ["text between tags", "const a = <p>A seamless bid</p>;", ["seamless"]],
    ["a label", 'const a = <input aria-label="A powerful search" />;', ["powerful"]],
    ["a sentence in data", 'const a = { title: "Unlock your bids" };', ["Unlock"]],
    ["a template's text", "const a = `It is ${n} and actually done`;", ["actually"]],
    ["a product claim", "const a = <h1>AI-powered bids</h1>;", ["AI-powered"]],
    ["a model's name", "const a = <p>Powered by Gemini</p>;", ["Powered by"]],
    ["a sparkle", "const a = <p>✨ New</p>;", ["✨"]],
  ])("finds a banned word in %s", (_name, source, expected) => {
    expect(words(source)).toEqual(expected);
  });

  it.each([
    ["a comment", "// a seamless change\nconst a = 1;"],
    ["a class name", 'const a = <p className="is named" />;'],
    ["an import", 'import a from "./a powerful one";'],
    ["a type", 'type A = "Real work";'],
    ["a name in the code", 'const a = kind === "named";'],
    ["a longer word", "const a = <p>The realised value is renamed</p>;"],
  ])("finds none in %s", (_name, source) => {
    expect(words(source)).toEqual([]);
  });

  it.each([
    ["const a = <h1>Two things <em>need you</em> today</h1>;", ["em"]],
    ["const a = <h2><span><i>{word}</i></span></h2>;", ["i"]],
    ['const a = <h1>Every <span className="amber">bid</span></h1>;', ["span.amber"]],
    ['const a = <h1>Check <mark ref={x} className="cited">it</mark></h1>;', ["mark.cited"]],
    ["const a = <h1>Every <span>bid</span></h1>;", []],
    ["const a = <p>This is <em>one</em></p>;", []],
  ])("emphasis in a heading: %s", (source, expected) => {
    expect(readable(source).emphasis).toEqual(expected);
  });

  it.each([
    ['const a = <p>It is <mark className="cited">here</mark></p>;', ["mark.cited"]],
    ["const a = <p>It is <mark>here</mark></p>;", ["mark"]],
    ["const a = <h1>It is <mark>here</mark></h1>;", []],
  ])("marked words outside a heading: %s", (source, expected) => {
    expect(readable(source).marks).toEqual(expected);
  });

  it.each([
    ["const a = <h2>Findings</h2>;", "Findings", []],
    ['const a = <h3 className="a b">Cited</h3>;', "Cited", ["a", "b"]],
    ['const a = <h3 className="a"><Icon />{n} piece{s} left</h3>;', "piece left", ["a"]],
    ['const a = <div><h2 ref={x} className="a">{title}</h2></div>;', "{title}", ["a"]],
  ])("the name and the classes of a heading: %s", (source, name, classes) => {
    expect(headings(source)).toEqual([{ name, classes }]);
  });
});
