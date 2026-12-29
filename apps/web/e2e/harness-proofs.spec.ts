import type { Page } from "@playwright/test";

import {
  axeFindings,
  checkState,
  dialogFindings,
  disclosureFindings,
  keyboardFindings,
  motionFindings,
  setTheme,
  stateFindings,
  widthFindings,
} from "./support/checks.js";
import type { Finding } from "./support/findings.js";
import { openFixture } from "./support/fixturePage.js";
import { expect, settle, test } from "./support/harnessTest.js";
import { addMember, addPerson, registerPerson } from "./support/people.js";
import { findState } from "./support/screens.js";

// Shows that each screen check can fail. A good page gives no finding; a page
// broken in one way gives that finding and no other. Without this, a check
// that stopped looking would pass on every screen.

const PHONE = { width: 380, height: 844 };

const GOOD_BODY = `
  <a class="skip" href="#content">Skip to content</a>
  <main id="content" tabindex="-1">
    <h1>Good</h1>
    <label>Name <input></label>
    <label>Notes <textarea wrap="off">${"A long line, scrolled inside its own field. ".repeat(4)}</textarea></label>
    <h2 id="table-title">Wide table</h2>
    <div data-scroll-x class="scroll" role="region" aria-labelledby="table-title" tabindex="0">
      <div class="wide">wide</div>
    </div>
    <div data-scroll-x class="scroll" role="region" aria-label="Wide row">
      <button>First cell</button>
      <div class="wide">wide</div>
    </div>
    <div data-scroll-x class="scroll">Fits at this width</div>
    <button>Save</button>
  </main>`;
const GOOD_CSS = `
  .scroll { overflow-x: auto; padding: 8px; }
  .wide { width: 900px; }
  .skip { position: absolute; top: 8px; left: 8px; transform: translateY(-200%); }
  .skip:focus-visible { transform: none; }`;
const GOOD_STOPS = [
  'textbox "Name"',
  'textbox "Notes"',
  'region "Wide table"',
  'button "First cell"',
  'button "Save"',
];

// "rule at target", so a proof names both and nothing extra can slip in.
const brief = (findings: Finding[]) => findings.map((f) => `${f.rule} at ${f.target}`);

const tabThrough = (page: Page, stops: string[]) =>
  keyboardFindings(page, { skipLink: null, stops });

test("a good page gives no finding", async ({ page, trap }) => {
  await page.setViewportSize(PHONE);
  await openFixture(page, { body: GOOD_BODY, css: GOOD_CSS });

  expect(await axeFindings(page)).toEqual([]);
  expect(await widthFindings(page)).toEqual([]);
  expect(await keyboardFindings(page, { skipLink: "Skip to content", stops: GOOD_STOPS })).toEqual(
    [],
  );
  expect(await motionFindings(page, trap)).toEqual([]);
});

test("axe: a rule of each WCAG level it has, and text it cannot decide", async ({ page }) => {
  await openFixture(page, {
    body: `<main><h1>Broken</h1><input class="bare"><p class="faint">Faint</p>
      <p><label>Email <input class="mail" autocomplete="nonsense"></label></p>
      <p><button class="misnamed" aria-label="Submit">Send</button></p>
      <button class="tiny one" aria-label="One"></button><button class="tiny two" aria-label="Two"></button>
      <p class="shaded">Shaded</p></main>`,
    css: `.faint { color: #bbb; }
      .tiny { min-width: 0; min-height: 0; width: 10px; height: 10px; padding: 0; border: 0; }
      .shaded { background-image: linear-gradient(#fff, #999); }`,
  });

  const findings = await axeFindings(page);
  expect(brief(findings).sort()).toEqual([
    "autocomplete-valid at .mail",
    "color-contrast (undecided) at .shaded",
    "color-contrast at .faint",
    "label at .bare",
    "label-content-name-mismatch at .misnamed",
    "target-size at .one",
    "target-size at .two",
  ]);
  expect(findings.find((f) => f.rule === "label")?.sentence).toContain("must have labels");
});

test("axe: a mouse left on a button does not stop it deciding", async ({ page }) => {
  await openFixture(page, {
    body: "<main><h1>Good</h1><button>Save</button></main>",
    css: "button:hover { background-image: linear-gradient(#fff, #999); }",
  });
  await page.getByRole("button").hover();

  expect(await axeFindings(page)).toEqual([]);
});

test("axe: text under an open panel is checked as well, with the panel hidden", async ({
  page,
}) => {
  await openFixture(page, {
    body: `<main><h1>Under</h1><p class="fine">Fine</p><p class="faint">Faint</p>
      <p class="shaded">Shaded</p>
      <div class="panel"><p class="own">Own</p><div class="lid"></div></div></main>`,
    css: `.faint { color: #bbb; }
      .shaded { background-image: linear-gradient(#fff, #999); }
      .panel { position: absolute; inset: 0 0 auto 0; height: 400px; background: #fff; }
      .own { margin-top: 300px; }
      .lid { position: absolute; inset: 250px 0 0 0; background: #fff; }`,
  });

  // Without the panel named, nothing under it is decided.
  expect(brief(await axeFindings(page)).sort()).toEqual(
    [".faint", ".fine", ".own", ".shaded", "h1"].map(
      (target) => `color-contrast (undecided) at ${target}`,
    ),
  );
  // With it, each gets an answer of its own. The panel's own covered text is
  // not let off because the panel was hidden.
  expect(brief(await axeFindings(page, ".panel")).sort()).toEqual([
    "color-contrast (undecided) at .own",
    "color-contrast (undecided) at .shaded",
    "color-contrast at .faint",
  ]);
  await expect(page.locator(".panel")).toBeVisible();
});

test("axe: with two parts over the page, the text under each and in each is checked", async ({
  page,
}) => {
  const half = "position: absolute; left: 0; width: 60px; height: 200px;";
  await openFixture(page, {
    body: `<main><p class="high">Under the panel</p><p class="low">Under the bar</p>
      <div class="one"></div><div class="two"></div>
      <div class="panel"><p class="mine">One <b>two</b> three</p></div>
      <div class="bar"><p class="its">One <b>two</b> three</p></div></main>`,
    css: `.high, .low { position: absolute; left: 100px; margin: 0; }
      .high { top: 40px; color: #bbb; } .low { top: 440px; color: #bbb; }
      .one { ${half} top: 0; } .two { ${half} top: 400px; }
      .panel, .bar { position: absolute; left: 0; right: 0; height: 200px; background: #fff; }
      .panel { top: 0; } .bar { top: 400px; }
      .mine, .its { word-spacing: 40px; } .its { color: #bbb; }`,
  });

  const under = ["color-contrast at .high", "color-contrast at .low"];
  expect(brief(await axeFindings(page, ".panel", ".bar")).sort()).toEqual(
    [...under, "color-contrast at .its", "color-contrast at .its > b"].sort(),
  );
  await expect(page.locator(".bar")).toBeVisible();
  // Only one of them named: what the other covers stays undecided.
  expect(brief(await axeFindings(page, ".panel"))).toContain("color-contrast (undecided) at .low");
});

test("axe: one character under a panel is decided with the panel hidden, and a pale one found", async ({
  page,
}) => {
  await openFixture(page, {
    body: `<main><p class="good">2</p><p class="pale">3</p><div class="panel">Panel</div></main>`,
    css: `.good, .pale { position: absolute; left: 100px; margin: 0; }
      .good { top: 40px; } .pale { top: 80px; color: #bbb; }
      .panel { position: absolute; inset: 0; background: #fff; }`,
  });
  expect(brief(await axeFindings(page))).toContain("color-contrast (undecided) at .good");
  // Of one character axe never says that it fails, only that it cannot tell.
  expect(brief(await axeFindings(page, ".panel"))).toEqual(["color-contrast (undecided) at .pale"]);
});

test("axe: a panel's own text over two parts of the page is decided, if the panel is solid", async ({
  page,
}) => {
  const open = (ground: string) =>
    openFixture(page, {
      body: `<main><h1>Over</h1><div class="half"></div>
        <div class="panel"><p class="fine">One <b>two</b> three</p>
        <p class="faint">One <b>two</b> three</p></div></main>`,
      css: `.half { position: absolute; top: 200px; left: 0; width: 60px; height: 200px; }
        .panel { position: absolute; inset: 200px 0 auto 0; height: 200px; background: ${ground}; }
        .fine, .faint { word-spacing: 40px; }
        .faint { color: #bbb; }`,
    });
  const undecided = [".faint", ".fine"].map((at) => `color-contrast (undecided) at ${at}`);

  await open("#fff");
  expect(brief(await axeFindings(page)).sort()).toEqual([
    ...undecided,
    "color-contrast at .faint > b",
  ]);
  expect(brief(await axeFindings(page, ".panel")).sort()).toEqual([
    "color-contrast at .faint",
    "color-contrast at .faint > b",
  ]);
  await expect(page.getByRole("heading", { name: "Over" })).toBeVisible();

  // What shows through one that is not solid counts.
  await open("rgba(255, 255, 255, 0.9)");
  expect(brief(await axeFindings(page, ".panel"))).toEqual(expect.arrayContaining(undecided));
});

test("axe: text scrolled out of sight is decided, and one that is faint is found", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await openFixture(page, {
    body: `<main><h1>Wide</h1><div class="scroll" data-scroll-x role="region" aria-label="Wide" tabindex="0">
      <table><tr><td>First</td><td>Second</td><td>Third</td><td class="faint">Faint</td></tr>
      </table></div></main>`,
    css: `${GOOD_CSS} table { width: 1200px; table-layout: fixed; } .faint { color: #bbb; }`,
  });

  // axe on its own decides only the first cell.
  expect(brief(await axeFindings(page))).toEqual(["color-contrast at .faint"]);
  // The page is as it was.
  expect(await page.locator(".scroll").evaluate((el) => el.clientWidth)).toBeLessThan(380);
});

test("width: a page wider than the phone", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await openFixture(page, {
    // What scrolls in a marked part is not what makes the page wide.
    body: `<main><div data-scroll-x class="scroll" aria-label="Wide" tabindex="0">
      <div class="wide">wide</div></div><div class="block">Wide</div></main>`,
    css: `${GOOD_CSS} .block { width: 600px; }`,
  });

  const findings = await widthFindings(page);
  expect(brief(findings)).toEqual(["page-too-wide at div.block"]);
  expect(findings[0].sentence).toBe("The page is 616 px wide in a 380 px window.");
});

test.describe("width: a part that scrolls sideways", () => {
  const wide = '<div class="wide">wide</div>';
  for (const [name, region, rules] of [
    ["is not marked", `<div class="scroll" tabindex="0">${wide}</div>`, ["unmarked-scroller"]],
    [
      "has no name",
      `<div data-scroll-x class="scroll" tabindex="0">${wide}</div>`,
      ["scroller-without-name"],
    ],
    [
      "cannot be reached",
      `<div data-scroll-x class="scroll" aria-label="Wide">${wide}</div>`,
      ["scroller-not-reachable"],
    ],
  ] as const) {
    test(name, async ({ page }) => {
      await page.setViewportSize(PHONE);
      await openFixture(page, { body: `<main>${region}</main>`, css: GOOD_CSS });

      expect(brief(await widthFindings(page))).toEqual(
        rules.map((rule) => `${rule} at div.scroll`),
      );
    });
  }

  test("does not move with the arrow key", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await openFixture(page, {
      body: GOOD_BODY,
      css: GOOD_CSS,
      js: 'document.querySelector(".scroll").onkeydown = (event) => event.preventDefault();',
    });

    expect(brief(await widthFindings(page))).toEqual(["scroller-stuck at div.scroll"]);
  });
});

test.describe("keyboard: the focus ring", () => {
  for (const [name, css, sentence] of [
    ["is missing", "outline: none;", "no focus ring (outline-style is none)"],
    ["is too thin", "outline-width: 1px;", "1 px, not 2"],
    ["is another colour", "outline-color: #00f;", "not --amber"],
    ["leaves the window", "position: absolute; left: 0;", "cut off by the edge of the window"],
  ] as const) {
    test(name, async ({ page }) => {
      await openFixture(page, {
        body: '<main><button>One</button><button class="broken">Two</button></main>',
        css: `.broken:focus-visible { ${css} }`,
      });

      const findings = await tabThrough(page, ['button "One"', 'button "Two"']);
      expect(brief(findings)).toEqual(['focus-ring at button "Two"']);
      expect(findings[0].sentence).toContain(sentence);
    });
  }

  test("is clipped by a parent", async ({ page }) => {
    await openFixture(page, {
      body: '<main><div class="tight"><button>One</button></div></main>',
      css: ".tight { overflow: hidden; } .tight button { display: block; }",
    });

    const findings = await tabThrough(page, ['button "One"']);
    expect(brief(findings)).toEqual(['focus-ring at button "One"']);
    expect(findings[0].sentence).toBe("Its focus ring is cut off by div.tight.");
  });

  test("is not clipped by a parent the control is placed outside of", async ({ page }) => {
    await openFixture(page, {
      body: '<main><div class="tight"><button class="over">One</button><button class="pinned">Two</button></div></main>',
      css: `.tight { overflow: hidden; height: 4px; } .over { position: absolute; top: 100px; }
        .pinned { position: fixed; top: 200px; }`,
    });

    expect(await tabThrough(page, ['button "One"', 'button "Two"'])).toEqual([]);
  });

  test("has a colour of its own on paper, and only there", async ({ page }) => {
    await openFixture(page, {
      body: `<main><div class="paper"><button class="paper-ring">Good</button><button>Page's ring</button></div>
        <button class="paper-ring">Paper's ring</button></main>`,
      css: `:root { --paper-amber: #7a4e1c; }
        .paper-ring:focus-visible { outline-color: var(--paper-amber); }`,
    });

    const findings = await tabThrough(page, [
      'button "Good"',
      'button "Page\'s ring"',
      'button "Paper\'s ring"',
    ]);
    expect(brief(findings)).toEqual([
      'focus-ring at button "Page\'s ring"',
      'focus-ring at button "Paper\'s ring"',
    ]);
    expect(findings[0].sentence).toContain("not --paper-amber");
    expect(findings[1].sentence).toContain("not --amber");
  });
});

test.describe("keyboard: something that stays in place over the control with focus", () => {
  const bar = '<div class="bar">Bar</div>';
  const css = "main { height: 3000px; } .bar { position: fixed; inset: auto 0 0; height: 90px; }";

  for (const [name, position] of [
    ["a fixed bar", "fixed"],
    ["a sticky bar", "sticky"],
  ]) {
    test(name, async ({ page }) => {
      await openFixture(page, {
        body: `<main><button>One</button><button class="low">Two</button></main>${bar}`,
        css: `${css} .bar { position: ${position}; bottom: 0; }
          .low { position: absolute; left: 20px; top: calc(100vh - 100px); }`,
      });

      const findings = await tabThrough(page, ['button "One"', 'button "Two"']);
      expect(brief(findings)).toEqual(['focus-covered at button "Two"']);
      expect(findings[0].sentence).toBe("div.bar lies over part of it.");
    });
  }

  test("a bar under the control, one beside it and one it is in give no finding", async ({
    page,
  }) => {
    await openFixture(page, {
      body: `<main><button class="low">One</button><button>Two</button></main>
        <div class="bar"><button class="inside">Three</button></div>`,
      css: `${css} .bar { z-index: 1; }
        .low { position: absolute; z-index: 2; left: 20px; top: calc(100vh - 60px); }
        .inside { margin: 20px 300px; }`,
    });

    expect(await tabThrough(page, ['button "One"', 'button "Two"', 'button "Three"'])).toEqual([]);
  });
});

test.describe("keyboard: a list moved through with the arrow keys", () => {
  const list = (first: string) =>
    `<main><ul data-arrow-keys class="rows"><li>${first}</li>
      <li><button tabindex="-1">Two</button></li><li><button tabindex="-1">Three</button></li></ul></main>`;
  const move = `const rows = [...document.querySelectorAll(".rows button")];
    document.onkeydown = (event) => {
      const to = rows.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : 0);
      rows[Math.min(to, LAST)]?.focus();
    };`;
  const good = list("<button>One</button>");

  test("gives no finding when Tab stops once and Down reaches them all", async ({ page }) => {
    await openFixture(page, { body: good, js: move.replace("LAST", "2") });

    expect(await tabThrough(page, ['button "One"'])).toEqual([]);
  });

  test("with a row Down never reaches", async ({ page }) => {
    await openFixture(page, { body: good, js: move.replace("LAST", "1") });

    const findings = await tabThrough(page, ['button "One"']);
    expect(brief(findings)).toEqual(["arrow-keys at ul.rows"]);
    expect(findings[0].sentence).toBe("The down arrow key reaches 2 of its 3 controls.");
  });

  test("with no Tab stop, so nobody gets into it", async ({ page }) => {
    await openFixture(page, {
      body: list('<button tabindex="-1">One</button>'),
      js: move.replace("LAST", "2"),
    });

    expect(brief(await tabThrough(page, []))).toEqual(["arrow-list-stops at ul.rows"]);
  });

  // A list whose rows open: only a row's own button is moved to with the
  // arrows, and Tab goes on into the row that is open.
  const opening = (inside: string) =>
    `<main><ul data-arrow-keys class="rows"><li><button data-arrow-row>One</button>${inside}</li>
      <li><button data-arrow-row tabindex="-1">Two</button></li></ul></main>`;
  const moveRows = `const rows = [...document.querySelectorAll("[data-arrow-row]")];
    document.onkeydown = (event) => {
      if (event.key === "ArrowDown") rows[rows.indexOf(document.activeElement) + 1]?.focus();
    };`;

  test("gives no finding for what an open row holds, when Tab reaches it", async ({ page }) => {
    await openFixture(page, { body: opening("<button>Change it</button>"), js: moveRows });

    expect(await tabThrough(page, ['button "One"', 'button "Change it"'])).toEqual([]);
  });

  test("with a button in an open row that Tab never reaches", async ({ page }) => {
    await openFixture(page, {
      body: opening('<button class="lost" tabindex="-1">Change it</button>'),
      js: moveRows,
    });

    expect(brief(await tabThrough(page, ['button "One"']))).toEqual(["not-reached at button.lost"]);
  });
});

test("keyboard: controls Tab is right to pass by give no finding", async ({ page }) => {
  await openFixture(page, {
    body: `<main><button disabled>Off</button><div inert><button>Inert</button></div>
      <button hidden>Hidden</button><button class="unseen">Unseen</button>
      <label><input type="radio" name="size" checked>Small</label>
      <label><input type="radio" name="size">Large</label>
      <div role="menu" aria-label="Actions"><button role="menuitem">Open</button>
        <button role="menuitem" tabindex="-1">Close</button></div></main>`,
    css: ".unseen { visibility: hidden; }",
  });

  expect(await tabThrough(page, ['radio "Small" [checked]', 'menuitem "Open"'])).toEqual([]);
});

test("keyboard: an open dialog that goes round, with the page behind it out of reach", async ({
  page,
}) => {
  await openFixture(page, {
    body: `<main><button>Behind</button></main><div role="dialog" aria-modal="true" aria-label="Confirm">
      <button id="one">One</button><button id="two">Two</button></div>`,
    js: `const one = document.getElementById("one");
      const two = document.getElementById("two");
      document.onkeydown = (event) => {
        if (event.key !== "Tab") return;
        event.preventDefault();
        (document.activeElement === one ? two : one).focus();
      };`,
  });

  expect(await tabThrough(page, ['button "One"', 'button "Two"'])).toEqual([]);
});

test("keyboard: an order on screen that Tab does not follow", async ({ page }) => {
  await openFixture(page, {
    body: '<main class="row"><button class="late">Second</button><button>First</button></main>',
    css: ".row { display: flex; } .late { order: 1; }",
  });

  // As a person reads it, left to right.
  const findings = await tabThrough(page, ['button "First"', 'button "Second"']);
  expect(findings.map((f) => f.sentence)).toEqual([
    'Tab stop 1 is button "Second"; the registry says button "First".',
  ]);
});

test("keyboard: a control Tab never reaches", async ({ page }) => {
  await openFixture(page, {
    body: '<main><button>One</button><button class="lost" tabindex="-1">Two</button></main>',
  });

  expect(brief(await tabThrough(page, ['button "One"']))).toEqual(["not-reached at button.lost"]);
});

test("keyboard: the cross in a search box is no stop, and any other control there is", async ({
  page,
}) => {
  const search = (after: string) =>
    openFixture(page, {
      body: `<main><div role="search"><input type="search" aria-label="Find">
        <button class="cross" tabindex="-1">Clear</button>${after}</div></main>`,
    });
  await search("");
  expect(await tabThrough(page, ['searchbox "Find"'])).toEqual([]);

  await search('<button class="lost" tabindex="-1">Search</button>');
  expect(brief(await tabThrough(page, ['searchbox "Find"']))).toEqual([
    "not-reached at button.lost",
  ]);
});

test("keyboard: a tabindex above 0", async ({ page }) => {
  await openFixture(page, {
    body: '<main><button>One</button><button class="first" tabindex="1">Two</button></main>',
  });

  // Walked from the top of the page, Tab passes it by altogether.
  expect(brief(await tabThrough(page, ['button "One"']))).toEqual([
    "not-reached at button.first",
    "tabindex-above-0 at button.first",
  ]);
});

test("keyboard: a part of the page Tab cannot leave", async ({ page }) => {
  await openFixture(page, {
    body: "<main><button>One</button><button>Two</button><button id='three'>Three</button><button>Four</button></main>",
    js: `document.getElementById("three").onkeydown = (event) => {
      if (event.key !== "Tab") return;
      event.preventDefault();
      event.target.previousElementSibling.focus();
    };`,
  });

  const findings = await tabThrough(page, [
    'button "One"',
    'button "Two"',
    'button "Three"',
    'button "Four"',
  ]);
  expect(findings.map((f) => f.rule)).toEqual(["focus-trapped", "tab-order", "not-reached"]);
});

// Tab goes through a date field part by part, and last to its calendar
// button. The field stays the focused element for each press.
const DATE_AND_TIME = `<main><button>Before</button>
  <label>Due date <input type="date"></label>
  <label>Time <input type="time"></label>
  <button>After</button></main>`;
const DATE_AND_TIME_STOPS = [
  'button "Before"',
  'textbox "Due date"',
  'textbox "Time"',
  'button "After"',
];

test("keyboard: a date and a time field are one stop each, whatever their parts", async ({
  page,
}) => {
  await openFixture(page, {
    body: DATE_AND_TIME,
    // As the app's fields do (FormFields.css).
    css: "input:focus-within { outline: 2px solid var(--amber); outline-offset: 2px; }",
  });

  expect(await tabThrough(page, DATE_AND_TIME_STOPS)).toEqual([]);
});

test("keyboard: a date field that drops its ring on its calendar button", async ({ page }) => {
  await openFixture(page, { body: DATE_AND_TIME });

  expect(brief(await tabThrough(page, DATE_AND_TIME_STOPS))).toEqual([
    'focus-ring at textbox "Due date"',
    'focus-ring at textbox "Time"',
  ]);
});

test("keyboard: a date field Tab cannot leave is still a trap", async ({ page }) => {
  await openFixture(page, {
    body: `<main><button>Before</button><label>Due date <input type="date" id="due"></label>
      <button class="after">After</button></main>`,
    js: `document.getElementById("due").onkeydown = (event) => {
      if (event.key === "Tab") event.preventDefault();
    };`,
  });

  const findings = await tabThrough(page, ['button "Before"', 'textbox "Due date"']);
  expect(brief(findings)).toEqual([
    'focus-trapped at textbox "Due date"',
    "not-reached at button.after",
  ]);
});

test("keyboard: a skip link that is not first, and one that leads nowhere", async ({ page }) => {
  const skipLink = "Skip to content";
  await openFixture(page, {
    body: '<button>Before</button><a href="#content">Skip to content</a><main id="content" tabindex="-1">x</main>',
  });
  expect(
    (await keyboardFindings(page, { skipLink, stops: ['button "Before"'] })).map((f) => f.sentence),
  ).toEqual(['Tab stop 1 is button "Before"; the registry says link "Skip to content".']);

  await openFixture(page, {
    body: '<a href="#gone">Skip to content</a><main id="content" tabindex="-1">x</main>',
  });
  expect(brief(await keyboardFindings(page, { skipLink, stops: [] }))).toEqual([
    'skip-link at link "Skip to content"',
  ]);
});

test.describe("dialog", () => {
  const body = (dialog: string) =>
    `<main><button id="show">Show</button>${dialog}<button>Behind</button></main>`;
  const inside = "<button id='one'>One</button><button>Two</button>";
  const check = (page: Page) =>
    dialogFindings(page, { opener: page.getByRole("button", { name: "Show" }), name: "Confirm" });
  const native = body(`<dialog id="box" aria-label="Confirm">${inside}</dialog>`);
  const drawn = body(
    `<div id="box" role="dialog" aria-modal="true" aria-label="Confirm" hidden>${inside}</div>`,
  );
  const elements =
    'const show = document.getElementById("show"); const box = document.getElementById("box"); const one = document.getElementById("one");';

  test("a native modal dialog gives no finding", async ({ page }) => {
    await openFixture(page, {
      body: native,
      js: `${elements} show.onclick = () => box.showModal();`,
    });

    expect(await check(page)).toEqual([]);
  });

  for (const [name, markup, js, rules] of [
    ["does not open", native, "", ["does-not-open"]],
    [
      "opens with focus left outside, lets Tab out, and ignores Escape",
      drawn,
      "show.onclick = () => { box.hidden = false; };",
      ["focus-stays-out", "focus-escapes", "focus-escapes", "escape-ignored"],
    ],
    [
      "does not return focus",
      native,
      "show.onclick = () => box.showModal(); box.onclose = () => document.activeElement.blur();",
      ["focus-not-returned"],
    ],
  ] as const) {
    test(name, async ({ page }) => {
      await openFixture(page, { body: markup, js: `${elements} ${js}` });

      expect(brief(await check(page))).toEqual(rules.map((rule) => `${rule} at dialog "Confirm"`));
    });
  }
});

test.describe("disclosure", () => {
  const button = (controls = "box") =>
    `<button id="show" aria-expanded="false" aria-controls="${controls}">Show</button>`;
  const panel = '<div id="box" hidden><button>One</button><button>Two</button></div>';
  const body = (parts: string) => `<main>${parts}<button>After</button></main>`;

  // A panel that does everything right, in parts a proof can leave out.
  const outside = "e.target !== show && !box.contains(e.target)";
  const GOOD = {
    set: 'const set = (open) => { box.hidden = !open; show.setAttribute("aria-expanded", open); };',
    button: "show.onclick = () => set(box.hidden);",
    escape:
      'document.onkeydown = (e) => { if (e.key === "Escape" && !box.hidden) { set(false); show.focus(); } };',
    tab: `document.addEventListener("focusin", (e) => { if (${outside}) set(false); });`,
    click: `document.addEventListener("pointerdown", (e) => { if (${outside}) set(false); });`,
  };
  const elements =
    'const show = document.getElementById("show"); const box = document.getElementById("box");';

  async function check(page: Page, markup: string, parts: typeof GOOD) {
    await openFixture(page, { body: markup, js: [elements, ...Object.values(parts)].join("\n") });
    return disclosureFindings(page, {
      opener: page.getByRole("button", { name: "Show" }),
      panel: page.locator("#box"),
    });
  }

  test("a panel that does everything right gives no finding, and is left closed", async ({
    page,
  }) => {
    expect(await check(page, body(button() + panel), GOOD)).toEqual([]);
    await expect(page.locator("#box")).toBeHidden();
  });

  for (const [name, markup, broken, rule] of [
    ["does not open", body(button() + panel), { button: "" }, "does-not-open"],
    [
      "opens with Space only",
      body(button() + panel),
      { button: 'show.onkeydown = (e) => { if (e.key === " ") set(box.hidden); };' },
      "does-not-open",
    ],
    [
      "does not close from its button",
      body(button() + panel),
      { button: "show.onclick = () => set(true);" },
      "does-not-close",
    ],
    [
      "does not say it is open",
      body(button() + panel),
      { set: "const set = (open) => { box.hidden = !open; };" },
      "says-the-wrong-state",
    ],
    ["names another panel", body(button("other") + panel), {}, "names-another-panel"],
    ["is not next in Tab's path", body(panel + button()), {}, "tab-misses-it"],
    ["ignores Escape", body(button() + panel), { escape: "" }, "escape-ignored"],
    [
      "does not return focus",
      body(button() + panel),
      { escape: 'document.onkeydown = (e) => { if (e.key === "Escape") set(false); };' },
      "focus-not-returned",
    ],
    ["stays open when Tab leaves", body(button() + panel), { tab: "" }, "open-after-tab"],
    ["stays open after a click outside", body(button() + panel), { click: "" }, "open-after-click"],
  ] as const) {
    test(name, async ({ page }) => {
      const findings = await check(page, markup, { ...GOOD, ...broken });

      expect(brief(findings)).toEqual([`${rule} at button "Show"`]);
    });
  }
});

test("motion: an animation that is still running", async ({ page, trap }) => {
  await openFixture(page, {
    body: '<main><p class="pulse">x</p></main>',
    css: "@keyframes pulse { to { opacity: 0.5; } } .pulse { animation: pulse 1s infinite; }",
  });

  // Its start is usually reported too, but Chromium may report it later.
  expect(brief(await motionFindings(page, trap))).toContain("still-running at p.pulse");
});

test("motion: a transition and two animations that have already ended", async ({ page, trap }) => {
  await openFixture(page, {
    body: '<main><button class="fade">Go</button><p class="nudge">x</p><p class="blink">x</p></main>',
    css: `.fade { color: #000; transition: color 60ms; } .fade:focus { color: #800; }
      @keyframes blink { to { opacity: 0.5; } } .blink { animation: blink 60ms; }`,
    js: 'document.querySelector(".nudge").animate([{ opacity: 0 }, { opacity: 1 }], 60);',
  });
  await page.getByRole("button").focus();
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);

  expect(brief(await motionFindings(page, trap)).sort()).toEqual([
    "started at button.fade",
    "started at p.blink",
    "started at p.nudge",
  ]);
  // Read once: the next state on the same page starts clean.
  expect(await motionFindings(page, trap)).toEqual([]);
});

test("motion: a page that does not ask for reduced motion is refused", async ({ page, trap }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openFixture(page, { body: "<main>x</main>" });

  await expect(motionFindings(page, trap)).rejects.toThrow("does not ask for reduced motion");
});

test("CSP: a violation is kept after the page is left", async ({ page, trap }) => {
  await openFixture(page, { body: '<main><p style="color: red">x</p></main>' });
  await settle(page);
  await openFixture(page, { body: "<main>Clean</main>" });

  expect(trap.takeCsp()).toEqual(["style-src-attr inline"]);
});

test("CSP: a violation nobody asked about fails the test", async ({ page }) => {
  test.fail();
  await openFixture(page, { body: '<main><p style="color: red">x</p></main>' });
});

test("theme: a theme stored in the browser is refused, not checked twice", async ({ page }) => {
  await page.goto("/sign-in");
  await page.evaluate(() => localStorage.setItem("tenderos.theme", "light"));
  await page.reload();

  await setTheme(page, "light");
  await expect(setTheme(page, "dark")).rejects.toThrow('The page is in "light", not dark');
});

test("a whole state: a sign-in page broken in every way is reported in every way", async ({
  page,
  trap,
}) => {
  // The violation comes first, on a test page: one on the real page would be
  // reported to nginx, and CI fails a run whose log holds a report.
  await openFixture(page, { body: '<main><p style="color: red">x</p></main>' });
  await settle(page);

  const [screen, state] = findState("sign-in", "new-device");
  await page.goto(screen.path);
  await expect(page.getByRole("heading", { name: screen.heading })).toBeVisible();
  await page.evaluate(() => {
    const wide = document.createElement("div");
    wide.textContent = "Wide";
    // Too wide for a phone, and not for the form's side of a wide window.
    wide.style.width = "420px";
    document.querySelector("main")!.append(document.createElement("input"), wide);
    wide.animate([{ opacity: 0.9 }, { opacity: 1 }], 60);
  });

  const size = page.viewportSize();
  const findings = await stateFindings(page, trap, screen, state);
  // The test that called it goes on with the window and theme it had.
  expect(page.viewportSize()).toEqual(size);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  const seen = (check: string) =>
    findings.filter((f) => f.check === check).map((f) => `${f.rule}, ${f.seenAt}`);
  expect(seen("axe")).toEqual(
    ["light 1440", "light 380", "dark 1440", "dark 380"].map((at) => `label, ${at}`),
  );
  expect(seen("width")).toEqual(["page-too-wide, light 380", "page-too-wide, dark 380"]);
  expect(seen("keyboard")).toEqual(["tab-order, 1440", "tab-order, 380"]);
  expect(seen("motion")).toEqual(["started, undefined"]);
  expect(seen("csp")).toEqual(["style-src-attr, undefined"]);
});

test("a state is refused from a spec the registry does not name", async ({ page, trap }) => {
  await expect(checkState(page, trap, "sign-in", "new-device")).rejects.toThrow(
    "The registry says harness.spec.ts checks this state, not harness-proofs.spec.ts.",
  );
  await expect(checkState(page, trap, "sign-in", "nowhere")).rejects.toThrow('No state "nowhere"');
});

test("people: a second person joins with a role, and an unknown one is refused", async ({
  page,
  trap,
}) => {
  const organization = `E2E Harness Org ${Date.now()}`;
  await registerPerson(page.context(), { name: "First Person", organization });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "FP, account: First Person" })).toBeVisible();

  const second = await addPerson(page, trap, { role: "approver", name: "Second Person" });
  const account = second.page.getByRole("button", { name: "SP, account: Second Person" });
  // Handed over with the menu closed, on that organization's Home.
  await expect(account).toHaveAttribute("aria-expanded", "false");
  await account.click();
  await expect(second.page.getByText(`Approver at ${organization}`)).toBeVisible();
  const shown = second.page.getByLabel("Organisation you are working in").locator("option:checked");
  await expect(shown).toHaveText(organization);
  // Their role there is the one asked for: an approver may not add people.
  await expect(addMember(second.page, { email: second.email, role: "admin" })).rejects.toThrow(
    "Adding a person as admin answered 403",
  );
  await expect(
    addMember(page, { email: "e2e-never-registered@example.com", role: "approver" }),
  ).rejects.toThrow("Adding a person as approver answered 404");

  // Their browser asks for reduced motion and is watched, like the first one.
  expect(await motionFindings(second.page, trap)).toEqual([]);
  await openFixture(second.page, { body: '<main><p style="color: red">x</p></main>' });
  await settle(second.page);
  expect(trap.takeCsp()).toEqual(["style-src-attr inline"]);
});
