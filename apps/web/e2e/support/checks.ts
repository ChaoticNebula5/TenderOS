import { appendFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { failOnFindings, firstDifference, stopName } from "./findings.js";
import type { Finding } from "./findings.js";
import { settle } from "./harnessTest.js";
import type { Trap } from "./harnessTest.js";
import { findState } from "./screens.js";
import type { Screen, ScreenState } from "./screens.js";

// The checks every rebuilt screen passes, on the page as it stands. Each
// returns what it found; checkState runs them all on one registered state and
// fails once with the whole list. harness-proofs.spec.ts shows each of them
// failing on a page broken for it.

export type Theme = "light" | "dark";

const THEMES: Theme[] = ["light", "dark"];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 380, height: 844 };

// WCAG 2.0, 2.1 and 2.2, levels A and AA. axe has no rule of its own for 2.2
// level A today; the tag is here for when it does.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

// Set by support/shots.ts: checkState then also saves screenshots there.
const SHOTS_FOLDER = process.env.HARNESS_SHOTS;

// Switches the system setting in place and makes sure the page followed it.
// A theme stored in the browser wins over the system's, and the checks would
// then run twice on the same colours without saying so.
export async function setTheme(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  const applied = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  if (applied !== theme) {
    throw new Error(
      `The page is in "${applied}", not ${theme}: is a theme stored in this browser?`,
    );
  }
}

// ---------------------------------------------------------------- axe

type AxeRules = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"];
type AxeNode = AxeRules[number]["nodes"][number];

const axeTarget = (node: AxeNode) => node.target.flat().join(" ");

function toFindings(rules: AxeRules, undecided: boolean): Finding[] {
  return rules.flatMap((rule) =>
    rule.nodes.map((node) => {
      const reason = [...node.none, ...node.all, ...node.any][0]?.message ?? "";
      return {
        check: "axe" as const,
        rule: undecided ? `${rule.id} (undecided)` : rule.id,
        target: axeTarget(node),
        sentence: undecided
          ? `axe could not decide "${rule.help}". ${reason}`.trim()
          : `${rule.help}. ${reason}`.trim(),
      };
    }),
  );
}

// floating: the selector of each part that lies over the page, an open panel or
// a finish bar. No two of them lie over each other.
export async function axeFindings(page: Page, ...floating: string[]): Promise<Finding[]> {
  // Off every control: axe cannot decide the contrast of a button whose hover
  // shading is showing.
  await page.mouse.move(0, 0);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();

  const undecided = (why: string) =>
    new Set(
      results.incomplete
        .filter((rule) => rule.id === "color-contrast")
        .flatMap((rule) => rule.nodes)
        .filter((node) => node.any.some((check) => check.data?.messageKey === why))
        .map(axeTarget),
    );
  // Text scrolled out of sight in a part that scrolls sideways: asked again on
  // a page wide enough to show all of it.
  const findings = await lookAgain(
    page,
    [...toFindings(results.violations, false), ...toFindings(results.incomplete, true)],
    undecided("elmPartiallyObscured"),
    { body: ["min-width", "max-content"] },
  );
  if (floating.length === 0) return findings;

  const each = (parts: readonly string[], visibility: string) =>
    Object.fromEntries(
      parts.map((part): [string, [string, string]] => [part, ["visibility", visibility]]),
    );
  // Text a panel covers: asked again with every panel hidden. Of text of one
  // character, a chip's count, axe says that it is short and not that it is
  // covered.
  const left = await lookAgain(
    page,
    findings,
    new Set([...undecided("bgOverlap"), ...undecided("shortTextContent")]),
    each(floating, "hidden"),
  );
  // A panel's own text that lies over more than one part of the page: asked
  // again with the page hidden, which changes nothing under a solid panel.
  const solid: string[] = [];
  for (const part of floating) {
    const isSolid = await page.locator(part).evaluate((el) => {
      const { backgroundColor, opacity } = getComputedStyle(el);
      return opacity === "1" && backgroundColor.startsWith("rgb(");
    });
    if (isSolid) solid.push(part);
  }
  if (solid.length === 0) return left;
  return lookAgain(page, left, undecided("elmPartiallyObscuring"), {
    body: ["visibility", "hidden"],
    ...each(solid, "visible"),
  });
}

// Asks again about the contrast of text axe could not decide, with one style
// changed on some parts of the page, and takes the second answer: a pass, a
// failure or still undecided. Text the second look does not mention keeps the
// first answer, so nothing goes unsaid.
async function lookAgain(
  page: Page,
  findings: Finding[],
  asked: Set<string>,
  // By selector: the property and its value.
  styles: Record<string, [string, string]>,
): Promise<Finding[]> {
  if (asked.size === 0) return findings;
  for (const [selector, style] of Object.entries(styles)) {
    await page
      .locator(selector)
      .evaluate((el: HTMLElement, [name, value]) => el.style.setProperty(name, value), style);
  }
  const again = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
  for (const [selector, [name]] of Object.entries(styles)) {
    await page
      .locator(selector)
      .evaluate((el: HTMLElement, name) => el.style.removeProperty(name), name);
  }

  const passed = new Set(again.passes.flatMap((rule) => rule.nodes).map(axeTarget));
  const second = [...toFindings(again.violations, false), ...toFindings(again.incomplete, true)];
  return findings.flatMap((finding) => {
    if (finding.rule !== "color-contrast (undecided)" || !asked.has(finding.target)) {
      return [finding];
    }
    const answer = second.filter((other) => other.target === finding.target);
    if (answer.length > 0) return answer;
    return passed.has(finding.target) ? [] : [finding];
  });
}

// ---------------------------------------------------------------- width

// Run at phone width. The page itself must not scroll sideways. A part of it
// may, if it is marked data-scroll-x, has a name, and works from the keyboard.
export async function widthFindings(page: Page): Promise<Finding[]> {
  const findings: Finding[] = await page.evaluate(() => {
    const found: { check: "width"; rule: string; target: string; sentence: string }[] = [];
    const describe = (el: Element) =>
      el.id ? `#${el.id}` : [el.tagName.toLowerCase(), ...el.classList].join(".");
    const add = (rule: string, target: string, sentence: string) =>
      found.push({ check: "width", rule, target, sentence });

    const root = document.documentElement;
    const everything = [...document.body.querySelectorAll<HTMLElement>("*")];
    const scrollers = everything.filter(
      (el) =>
        ["auto", "scroll"].includes(getComputedStyle(el).overflowX) &&
        el.scrollWidth > el.clientWidth + 1 &&
        !(el instanceof HTMLTextAreaElement),
    );

    if (root.scrollWidth > root.clientWidth) {
      const past = everything.find(
        (el) =>
          el.getBoundingClientRect().right > root.clientWidth + 0.5 &&
          !scrollers.some((scroller) => scroller !== el && scroller.contains(el)),
      );
      add(
        "page-too-wide",
        past ? describe(past) : "html",
        `The page is ${root.scrollWidth} px wide in a ${root.clientWidth} px window.`,
      );
    }
    for (const el of scrollers) {
      if (!el.hasAttribute("data-scroll-x")) {
        add(
          "unmarked-scroller",
          describe(el),
          "It scrolls sideways and is not marked data-scroll-x.",
        );
      }
    }
    return found;
  });

  for (const region of await page.locator("[data-scroll-x]:visible").all()) {
    findings.push(...(await scrollRegionFindings(region)));
  }
  return findings;
}

async function scrollRegionFindings(region: Locator): Promise<Finding[]> {
  const { target, overflows, named, reachable } = await region.evaluate((el: HTMLElement) => {
    const labelledBy = el.getAttribute("aria-labelledby");
    const label = labelledBy
      ? document.getElementById(labelledBy)?.textContent
      : el.getAttribute("aria-label");
    const inside = [
      ...el.querySelectorAll<HTMLElement>("a[href], button, input, select, [tabindex]"),
    ];
    return {
      target: el.id ? `#${el.id}` : [el.tagName.toLowerCase(), ...el.classList].join("."),
      overflows: el.scrollWidth > el.clientWidth + 1,
      named: (label ?? "").trim() !== "",
      // Chromium lets Tab into any scroller that holds no control. Other
      // browsers do not, so the page has to say so itself.
      reachable: el.tabIndex >= 0 || inside.some((child) => child.tabIndex >= 0),
    };
  });
  if (!overflows) return [];

  const add = (rule: string, sentence: string): Finding => ({
    check: "width",
    rule,
    target,
    sentence,
  });
  const findings: Finding[] = [];
  if (!named) findings.push(add("scroller-without-name", "It scrolls sideways and has no name."));
  if (!reachable) {
    return [...findings, add("scroller-not-reachable", "Tab cannot reach it or anything in it.")];
  }

  const before = await region.evaluate((el: HTMLElement) => {
    const first = [
      ...el.querySelectorAll<HTMLElement>("a[href], button, input, select, [tabindex]"),
    ];
    (el.tabIndex >= 0 ? el : first.find((child) => child.tabIndex >= 0))?.focus();
    el.scrollLeft = 0;
    return el.scrollLeft;
  });
  // Chromium can pass over the first press after a page has loaded.
  const moved = await becomesTrue(async () => {
    await region.page().keyboard.press("ArrowRight");
    return region.evaluate((el, start) => el.scrollLeft > start, before);
  });
  // The press scrolls over several frames, and goes on from 0 if it is put
  // back while it does. Left scrolled, the region would fail a later check.
  await becomesTrue(async () => {
    await region.evaluate((el) => (el.scrollLeft = 0));
    await region.page().waitForTimeout(100);
    return region.evaluate((el) => el.scrollLeft === 0);
  });
  // Nor is its focus ring part of the state, or of the state's picture.
  await region.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  if (!moved) findings.push(add("scroller-stuck", "The right arrow key does not scroll it."));
  return findings;
}

// ---------------------------------------------------------------- keyboard

// Sends the next Tab to the top of the page. blur() is not enough: after a
// click, Tab goes on from the place that was clicked.
async function startFromTheTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
    window.scrollTo(0, 0);
  });
}

type Stop = {
  name: string;
  ring: string | null;
  covered: string | null;
  repeated: boolean;
  // This press moved inside a date or a time field, and focus stayed on it.
  inParts: boolean;
};

// A date or a time field is one control that Tab goes through part by part:
// the day, the month, the year. It has at most this many parts, so more
// presses than that in one field is a trap after all.
const MOST_PARTS = 6;

// Presses Tab once. Null when focus has left the page's controls. `before` is
// the name of the stop before this one.
async function nextStop(page: Page, before: string): Promise<Stop | null> {
  await page.keyboard.press("Tab");
  // A finish bar scrolls the rest of a control into view a frame later.
  await settle(page);
  const seen = await page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) return null;

    const walk = window as unknown as { __visited?: Set<Element>; __last?: Element };
    const visited = (walk.__visited ??= new Set());
    const repeated = visited.has(el);
    visited.add(el);
    const inParts =
      el instanceof HTMLInputElement &&
      ["date", "time", "datetime-local", "month", "week"].includes(el.type) &&
      walk.__last === el;
    walk.__last = el;

    // What is wrong with the focus ring, or null.
    const ringProblem = (): string | null => {
      const style = getComputedStyle(el);
      const width = parseFloat(style.outlineWidth);
      // The style comes first: Chromium gives "outline: none" a width of 3px.
      if (style.outlineStyle !== "solid") {
        return `It has no focus ring (outline-style is ${style.outlineStyle}).`;
      }
      if (width < 2) return `Its focus ring is ${width} px, not 2.`;

      // Paper keeps its light colour in dark, where --amber is too pale on it.
      // The list of what to send is a sheet of it too (SendList.css).
      const token = el.closest(".paper, .send-list") ? "--paper-amber" : "--amber";
      const sample = document.createElement("span");
      sample.style.color = `var(${token})`;
      document.body.append(sample);
      const amber = getComputedStyle(sample).color;
      sample.remove();
      if (style.outlineColor !== amber) {
        return `Its focus ring is ${style.outlineColor}, not ${token} (${amber}).`;
      }

      const out = width + parseFloat(style.outlineOffset);
      const box = el.getBoundingClientRect();
      const ring = {
        left: box.left - out,
        top: box.top - out,
        right: box.right + out,
        bottom: box.bottom + out,
      };
      const cutBy = (left: number, top: number, right: number, bottom: number) =>
        ring.left < left - 0.5 ||
        ring.top < top - 0.5 ||
        ring.right > right + 0.5 ||
        ring.bottom > bottom + 0.5;

      const root = document.documentElement;
      if (cutBy(0, 0, root.clientWidth, root.clientHeight)) {
        return "Its focus ring is cut off by the edge of the window.";
      }
      let position = style.position;
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
        if (position === "fixed") break;
        const parent = getComputedStyle(up);
        // An absolutely placed element is not clipped by a static parent.
        if (position === "absolute" && parent.position === "static") continue;
        position = parent.position;
        if (parent.overflowX === "visible" && parent.overflowY === "visible") continue;
        const clip = up.getBoundingClientRect();
        if (cutBy(clip.left, clip.top, clip.right, clip.bottom)) {
          const name = [up.tagName.toLowerCase(), ...up.classList].join(".");
          return `Its focus ring is cut off by ${name}.`;
        }
      }
      return null;
    };

    // What lies over the control or its ring and stays there when the page
    // scrolls: a finish bar, a header. Null when nothing does.
    const coveredBy = (): string | null => {
      const style = getComputedStyle(el);
      const out = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const box = el.getBoundingClientRect();
      for (const over of document.body.querySelectorAll<HTMLElement>("*")) {
        if (!["sticky", "fixed"].includes(getComputedStyle(over).position)) continue;
        if (over.contains(el) || el.contains(over)) continue;
        const its = over.getBoundingClientRect();
        const left = Math.max(box.left - out, its.left, 0);
        const top = Math.max(box.top - out, its.top, 0);
        const right = Math.min(box.right + out, its.right, innerWidth);
        const bottom = Math.min(box.bottom + out, its.bottom, innerHeight);
        if (right - left < 1 || bottom - top < 1) continue;
        // It may be under the control, not over it.
        const onTop = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (over.contains(onTop)) return [over.tagName.toLowerCase(), ...over.classList].join(".");
      }
      return null;
    };
    return { ring: ringProblem(), covered: coveredBy(), repeated, inParts };
  });
  if (seen === null) return null;
  // The last part of a date or a time field is its calendar or clock button.
  // The field is still the focused element then, and does not match :focus,
  // so its name is the one it had a press ago.
  if (seen.inParts) return { name: before, ...seen };
  return { name: stopName(await page.locator(":focus").ariaSnapshot()), ...seen };
}

export async function keyboardFindings(
  page: Page,
  { skipLink, stops }: { skipLink: string | null; stops: readonly string[] },
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (rule: string, target: string, sentence: string) =>
    findings.push({ check: "keyboard", rule, target, sentence });
  const expected = skipLink === null ? [...stops] : [`link "${skipLink}"`, ...stops];

  await startFromTheTop(page);
  await page.evaluate(() => {
    const walk = window as unknown as { __visited?: unknown; __last?: unknown };
    delete walk.__visited;
    delete walk.__last;
  });
  const path: string[] = [];
  // Presses in a row that stayed inside one date or time field.
  let parts = 0;
  let before = "";
  for (;;) {
    const stop = await nextStop(page, before);
    if (stop === null) break;
    before = stop.name;
    if (stop.inParts) {
      parts += 1;
      if (parts <= MOST_PARTS) {
        // One stop, already in the path, however many parts it has. The
        // field needs its ring on each of them.
        if (stop.ring !== null) add("focus-ring", stop.name, stop.ring);
        continue;
      }
    } else {
      parts = 0;
    }
    if (stop.repeated) {
      // An open modal dialog goes round from its last control to its first.
      if (stop.name !== path[0]) {
        add(
          "focus-trapped",
          stop.name,
          "Tab came back to it without reaching the end of the page.",
        );
      }
      break;
    }
    path.push(stop.name);
    if (stop.ring !== null) add("focus-ring", stop.name, stop.ring);
    if (stop.covered !== null) {
      add("focus-covered", stop.name, `${stop.covered} lies over part of it.`);
    }
  }

  const difference = firstDifference(expected, path);
  if (difference !== null) add("tab-order", path.join(" > ") || "(no stops)", difference);

  // A control a person can see and use, but Tab never reached. Inside a
  // composite (a menu, a radio group) the arrow keys move between items. A list
  // marked data-arrow-keys has a check of its own, below. Where its rows open,
  // each row's button is marked data-arrow-row, and what an open row holds is
  // reached by Tab as anything else is. The cross in a search box is no stop
  // either, as a browser's own is none: Escape in the box does it.
  const missed = await page.evaluate(() => {
    const visited = (window as unknown as { __visited?: Set<Element> }).__visited ?? new Set();
    const modal = document.querySelector("dialog:modal, [aria-modal='true']");
    const controls = (modal ?? document.body).querySelectorAll<HTMLElement>(
      "a[href], button, input:not([type='hidden']), select, textarea, summary, [tabindex='0']",
    );
    const composite =
      "[role='menu'], [role='radiogroup'], [role='tablist'], [role='listbox'], [role='toolbar'], [data-arrow-keys]:not(:has([data-arrow-row])), [data-arrow-row], [role='search'] input[type='search'] + button[tabindex='-1']";
    const radioReached = (el: HTMLElement) =>
      el instanceof HTMLInputElement &&
      el.type === "radio" &&
      [...visited].some((seen) => seen instanceof HTMLInputElement && seen.name === el.name);
    return [...controls]
      .filter(
        (el) =>
          !visited.has(el) &&
          el.checkVisibility({ visibilityProperty: true }) &&
          !el.matches(":disabled") &&
          !el.closest("[inert]") &&
          !el.closest(composite) &&
          !radioReached(el),
      )
      .map((el) => [el.tagName.toLowerCase(), ...el.classList].join("."));
  });
  for (const target of missed) add("not-reached", target, "Tab never reaches this control.");

  for (const list of await page.locator("[data-arrow-keys]:visible").all()) {
    findings.push(...(await arrowKeyFindings(list)));
  }

  const jumps = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[tabindex]")]
      .filter((el) => el.tabIndex > 0)
      .map((el) => [el.tagName.toLowerCase(), ...el.classList].join(".")),
  );
  for (const target of jumps) {
    add("tabindex-above-0", target, "A tabindex above 0 takes it out of reading order.");
  }

  if (skipLink !== null && path[0] === expected[0]) {
    await startFromTheTop(page);
    await page.keyboard.press("Tab");
    const address = page.url();
    await page.keyboard.press("Enter");
    const landed = await becomesTrue(() =>
      page.evaluate(() => {
        const id = location.hash.slice(1);
        return id !== "" && document.activeElement?.id === id;
      }),
    );
    if (!landed) add("skip-link", expected[0], "It does not move focus to the content.");
    await page.evaluate((url) => history.replaceState(history.state, "", url), address);
  }
  await startFromTheTop(page);
  return findings;
}

// A list marked data-arrow-keys: one Tab stop for all of it, and Down from the
// first control reaches every other. Of a list whose rows open, the rows.
async function arrowKeyFindings(list: Locator): Promise<Finding[]> {
  const rows = list.locator("[data-arrow-row]");
  const which =
    (await rows.count()) > 0 ? "[data-arrow-row]" : "a[href], button:enabled, [tabindex]";
  const controls = list.locator(which);
  const count = await controls.count();
  const { target, stops } = await list.evaluate(
    (el, selector) => ({
      target: [el.tagName.toLowerCase(), ...el.classList].join("."),
      stops: [...el.querySelectorAll<HTMLElement>(selector)].filter(
        (control) => control.tabIndex >= 0,
      ).length,
    }),
    which,
  );
  const add = (rule: string, sentence: string): Finding => ({
    check: "keyboard",
    rule,
    target,
    sentence,
  });
  const findings: Finding[] = [];
  if (stops !== 1) {
    findings.push(add("arrow-list-stops", `Tab stops in it ${stops} times, not once.`));
  }

  const focusedIndex = () =>
    controls.evaluateAll((all) => all.findIndex((el) => el === document.activeElement));
  await controls.first().focus();
  const reached = new Set([await focusedIndex()]);
  for (let i = 1; i < count; i++) {
    await list.page().keyboard.press("ArrowDown");
    reached.add(await focusedIndex());
  }
  reached.delete(-1);
  if (reached.size !== count) {
    findings.push(
      add("arrow-keys", `The down arrow key reaches ${reached.size} of its ${count} controls.`),
    );
  }
  return findings;
}

// ---------------------------------------------------------------- dialogs

// Opens the dialog from its button with the keyboard, walks round it both
// ways, closes it with Escape. Leaves it closed when it behaves.
export async function dialogFindings(
  page: Page,
  { opener, name }: { opener: Locator; name: string },
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (rule: string, sentence: string) =>
    findings.push({ check: "dialog", rule, target: `dialog "${name}"`, sentence });
  const dialog = page.getByRole("dialog", { name });

  await opener.focus();
  await page.keyboard.press("Enter");
  if (!(await becomesTrue(() => dialog.isVisible()))) {
    add("does-not-open", "Enter on its button does not open it.");
    return findings;
  }
  const holdsFocus = () => dialog.evaluate((el) => el.contains(document.activeElement));
  if (!(await becomesTrue(holdsFocus))) add("focus-stays-out", "Opening it leaves focus outside.");

  const controls = await dialog
    .locator("a[href], button, input, select, textarea, summary, [tabindex='0']")
    .count();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < controls + 2; i++) {
      await page.keyboard.press(key);
      // Nothing focused is fine: from its last control a native dialog lets
      // Tab out to the browser's own buttons. A control behind it is not.
      const behind = await dialog.evaluate(
        (el) => document.activeElement !== document.body && !el.contains(document.activeElement),
      );
      if (behind) {
        const stop = stopName(await page.locator(":focus").ariaSnapshot());
        add("focus-escapes", `${key} reaches ${stop} on the page behind it.`);
        break;
      }
    }
  }

  await page.keyboard.press("Escape");
  if (!(await becomesTrue(() => dialog.isHidden()))) {
    add("escape-ignored", "Escape does not close it.");
    return findings;
  }
  // The page's own handlers run first: one of them may take focus away again.
  await settle(page);
  if (!(await becomesTrue(() => opener.evaluate((el) => el === document.activeElement)))) {
    add("focus-not-returned", "Closing it does not return focus to the button that opened it.");
  }
  return findings;
}

// ---------------------------------------------------------------- disclosures

// A button and the panel it opens, where focus is free to leave: the account
// menu for one. Starts with the panel closed. Opens it with the keyboard,
// closes it every way it must close, and leaves it closed when it behaves.
export async function disclosureFindings(
  page: Page,
  { opener, panel }: { opener: Locator; panel: Locator },
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const target = stopName(await opener.ariaSnapshot());
  const add = (rule: string, sentence: string) =>
    findings.push({ check: "disclosure", rule, target, sentence });
  if (await panel.isVisible()) throw new Error(`${target} has its panel open before the check.`);

  const expanded = () => opener.getAttribute("aria-expanded");
  const opensWith = async (key: string) => {
    await opener.focus();
    await page.keyboard.press(key);
    return becomesTrue(() => panel.isVisible());
  };
  const closes = () => becomesTrue(() => panel.isHidden());
  const focusIn = () =>
    panel.evaluateAll((panels) => panels.some((el) => el.contains(document.activeElement)));

  if ((await expanded()) !== "false") {
    add("says-the-wrong-state", `Closed, it says aria-expanded="${await expanded()}".`);
  }
  for (const key of ["Space", "Enter"]) {
    if (!(await opensWith(key))) {
      add("does-not-open", `${key} does not open it.`);
      return findings;
    }
    if (key === "Space") {
      await page.keyboard.press(key);
      if (!(await closes())) {
        add("does-not-close", "Its button does not close it again.");
        return findings;
      }
    }
  }
  if ((await expanded()) !== "true") {
    add("says-the-wrong-state", `Open, it says aria-expanded="${await expanded()}".`);
  }
  const named = await panel.evaluate(
    (el, id) => el.id !== "" && el.id === id,
    await opener.getAttribute("aria-controls"),
  );
  if (!named) add("names-another-panel", "Its aria-controls is not the panel it opens.");

  // Escape from inside the panel: pressed on the button, focus would be there
  // already and prove nothing.
  await page.keyboard.press("Tab");
  const tabEnters = await focusIn();
  if (!tabEnters) add("tab-misses-it", "The next Tab after the button is not in the panel.");
  await page.keyboard.press("Escape");
  if (!(await closes())) {
    add("escape-ignored", "Escape does not close it.");
    return findings;
  }
  await settle(page);
  if (tabEnters && !(await opener.evaluate((el) => el === document.activeElement))) {
    add("focus-not-returned", "Escape does not return focus to the button.");
  }

  await opensWith("Enter");
  await page.keyboard.press("Tab");
  const controls = await panel
    .locator("a[href], button, input, select, textarea, summary, [tabindex='0']")
    .count();
  for (let i = 0; i <= controls && (await focusIn()); i++) await page.keyboard.press("Tab");
  if (!(await closes())) {
    add("open-after-tab", "It stays open after Tab has left it, over the page.");
    await opener.click();
  }

  await opensWith("Enter");
  // The page's bottom left corner: its margin, not a control.
  const { height } = page.viewportSize() ?? DESKTOP;
  await page.mouse.click(2, height - 2);
  if (!(await closes())) {
    add("open-after-click", "It stays open after a click elsewhere on the page.");
    await opener.click();
  }
  return findings;
}

// ---------------------------------------------------------------- motion

export async function motionFindings(page: Page, trap: Trap): Promise<Finding[]> {
  await settle(page);
  const { reduced, running } = await page.evaluate(() => ({
    reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    running: document.getAnimations().map((animation) => {
      const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      return target ? [target.tagName.toLowerCase(), ...target.classList].join(".") : "document";
    }),
  }));
  if (!reduced)
    throw new Error("The page does not ask for reduced motion, so this proves nothing.");

  const started = [...new Set(trap.takeMotion())];
  return [
    ...running.map((target) => ({
      check: "motion" as const,
      rule: "still-running",
      target,
      sentence: "An animation is running although the person asked for reduced motion.",
    })),
    ...started.map((what) => ({
      check: "motion" as const,
      rule: "started",
      target: what.slice(what.lastIndexOf(" on ") + 4),
      sentence: `It started although the person asked for reduced motion: ${what}.`,
    })),
  ];
}

// ---------------------------------------------------------------- a state

// Every check on one state, before its exceptions.
export async function stateFindings(
  page: Page,
  trap: Trap,
  screen: Screen,
  state: ScreenState,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const size = page.viewportSize() ?? DESKTOP;
  const wasDark = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);

  for (const theme of state.onlyLight === undefined ? THEMES : (["light"] as const)) {
    await setTheme(page, theme);
    for (const viewport of [DESKTOP, PHONE]) {
      await page.setViewportSize(viewport);
      await settle(page);
      const seenAt = `${theme} ${viewport.width}`;
      const found = await axeFindings(page, ...(state.floating ?? []));
      if (viewport === PHONE) found.push(...(await widthFindings(page)));
      findings.push(...found.map((finding) => ({ ...finding, seenAt })));
      if (SHOTS_FOLDER) await saveShot(page, SHOTS_FOLDER, screen, state, theme, viewport.width);
    }
  }
  for (const viewport of [DESKTOP, PHONE]) {
    await page.setViewportSize(viewport);
    if (viewport === PHONE && state.closesOnTab) await state.reach?.(page);
    const stops = (viewport === PHONE ? state.phoneStops : undefined) ?? state.stops;
    const found = await keyboardFindings(page, { skipLink: screen.skipLink, stops });
    findings.push(...found.map((finding) => ({ ...finding, seenAt: `${viewport.width}` })));
  }

  await page.setViewportSize(size);
  await setTheme(page, wasDark ? "dark" : "light");
  // Last, so that anything the checks above set moving counts too.
  findings.push(...(await motionFindings(page, trap)));
  for (const violation of trap.takeCsp()) {
    findings.push({
      check: "csp",
      rule: violation.split(" ")[0],
      target: violation.split(" ").slice(1).join(" "),
      sentence: "The browser blocked it under the Content Security Policy.",
    });
  }
  return findings;
}

// What a spec calls, at the moment its page shows the state.
export async function checkState(
  page: Page,
  trap: Trap,
  screenId: string,
  stateId: string,
): Promise<void> {
  const [screen, state] = findState(screenId, stateId);
  const spec = basename(test.info().file);
  if (spec !== state.checkedBy) {
    throw new Error(`The registry says ${state.checkedBy} checks this state, not ${spec}.`);
  }
  failOnFindings(screen, stateId, await stateFindings(page, trap, screen, state));
}

async function saveShot(
  page: Page,
  folder: string,
  screen: Screen,
  state: ScreenState,
  theme: Theme,
  width: number,
): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const file = `${screen.id}.${state.id}-${theme}-${width}.png`;
  // The whole page as one picture, from its top, with a finish bar where the
  // page ends. Held to the window's foot it would lie over the middle of it.
  const holdBar = (position: string) =>
    page.evaluate((position) => {
      const bar = document.querySelector<HTMLElement>(".finish-bar");
      bar?.style.setProperty("position", position);
      scrollTo(0, 0);
    }, position);
  await holdBar("static");
  await page.screenshot({ path: join(folder, file), fullPage: true });
  await holdBar("");
  const row = [file, screen.name, state.id, theme, width].join("\t");
  appendFileSync(join(folder, "INDEX.txt"), `${row}\n`);
}

// Asks until the answer is yes, for up to two seconds.
async function becomesTrue(ask: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + 2_000;
  for (;;) {
    if (await ask()) return true;
    if (Date.now() > end) return false;
    await new Promise((wait) => setTimeout(wait, 50));
  }
}
