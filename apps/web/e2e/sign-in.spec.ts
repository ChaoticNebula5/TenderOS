import type { Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import { logInOn, registerPerson } from "./support/people.js";

// The letter beside the sign-in form, in a real browser: how it is drawn, and
// what happens once the password is accepted, when it is signed and leaves over
// the page that was asked for. The only spec that runs with motion. Every other
// one asks for less (playwright.config.ts), so its sign-ins go straight to the
// page.

test.use({ reducedMotion: "no-preference" });

const SIGNATURE_FONT = "/fonts/mrs-saint-delafield-latin.woff2";
const ORGANIZATION = "Konark Infra Systems";
const letter = (page: Page) => page.locator(".sign-in--leaving");
const skipLink = (page: Page) => page.getByRole("link", { name: "Skip to content" });

// Asha Rao has an account, and this browser has never seen them.
async function ashaElsewhere(page: Page): Promise<string> {
  const other = await page.context().browser()!.newContext();
  const { email } = await registerPerson(other, { name: "Asha Rao", organization: ORGANIZATION });
  await other.close();
  return email;
}

type Frame = { at: number; path: string; hidden: boolean; inert: boolean; leaving: boolean };
// The sign-in layer at the instant the address was given to another page.
type Handover = { at: number; path: string; hidden: boolean; inert: boolean };
type Watched = { __letterFrames: Frame[]; __handovers: Handover[] };

// Every frame the sign-in layer is drawn in after the sign-in page's address is
// gone, and what the layer was at the instant the address was given to the
// next page. It runs in the page, so nothing between it and the test can miss
// one.
async function watchLetter(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: Frame[] = [];
    const handovers: Handover[] = [];
    Object.assign(window, { __letterFrames: frames, __handovers: handovers });
    const reach = (layer: Element) => ({
      hidden: layer.getAttribute("aria-hidden") === "true",
      inert: layer.firstElementChild!.hasAttribute("inert"),
    });
    const look = (at: number) => {
      const layer = document.querySelector(".sign-in");
      const path = window.location.pathname;
      if (layer && path !== "/sign-in") {
        const leaving = layer.classList.contains("sign-in--leaving");
        frames.push({ at, path, ...reach(layer), leaving });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);

    // The router gives the address to the next page with replaceState. A frame
    // may or may not be drawn in the moment after; this is the moment itself.
    const replace = history.replaceState.bind(history);
    history.replaceState = (data, unused, url) => {
      const layer = document.querySelector(".sign-in");
      const path = new URL(String(url), window.location.href).pathname;
      if (layer && path !== "/sign-in") {
        handovers.push({ at: performance.now(), path, ...reach(layer) });
      }
      replace(data, unused, url);
    };
  });
}
const lettersFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as Watched).__letterFrames);
const handovers = (page: Page) => page.evaluate(() => (window as unknown as Watched).__handovers);

test("the letter is signed and leaves while the page asked for loads under it", async ({
  page,
}) => {
  const email = await ashaElsewhere(page);
  await page.goto("/talent");
  await expect(page).toHaveURL("/sign-in");
  await watchLetter(page);
  await logInOn(page, email);

  await expect(letter(page)).toBeVisible();
  await expect(page).toHaveURL("/talent");
  // Signed with the account's name, in the signature's own face.
  const pen = letter(page).locator(".letter__pen--script");
  await expect(pen).toHaveText("Asha Rao");
  await expect(letter(page).locator(".letter__from")).toHaveText(ORGANIZATION);
  // Focus is on no part of the letter: it starts at the page, as after any move.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await expect(letter(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Talent and knowledge library" })).toBeVisible();

  const frames = await lettersFrames(page);
  expect(frames.length).toBeGreaterThan(10);
  // Out of reach in every one of them, the first included.
  expect(frames.filter((frame) => !frame.hidden || !frame.inert)).toEqual([]);
  // And it was so before the address was the page's: at the instant the address
  // was handed over, which no frame may happen to show.
  expect(await handovers(page)).toEqual([
    { at: expect.any(Number), path: "/talent", hidden: true, inert: true },
  ]);
  const [start, end] = [frames[0].at, frames.at(-1)!.at];
  expect(end - start).toBeGreaterThan(1500);
  expect(end - start).toBeLessThan(2300);

  // The page's own reads went out at once.
  const reads = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((entry) => /\/api\/organizations\//.test(entry.name))
      .map((entry) => entry.startTime),
  );
  expect(reads.length).toBeGreaterThan(0);
  expect(Math.min(...reads) - start).toBeLessThan(500);
});

test("a key ends it, and does its own work on the page", async ({ page }) => {
  const email = await ashaElsewhere(page);
  await page.goto("/sign-in");
  await logInOn(page, email);
  await expect(letter(page)).toBeVisible();
  await expect(skipLink(page)).toBeAttached();
  await page.keyboard.press("Tab");

  await expect(letter(page)).toHaveCount(0, { timeout: 500 });
  await expect(skipLink(page)).toBeFocused();
});

test("a click ends it, and presses nothing on the page", async ({ page }) => {
  const email = await ashaElsewhere(page);
  await page.goto("/sign-in");
  await logInOn(page, email);
  await expect(letter(page)).toBeVisible();
  // Where the page under it has its Bids link.
  const bids = page.getByRole("link", { name: "Bids", exact: true });
  const box = (await bids.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

  await expect(letter(page)).toHaveCount(0, { timeout: 500 });
  await expect(page).toHaveURL("/");
  // The next click does reach it.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page).toHaveURL("/bids");
});

for (const [who, width, motion] of [
  ["a person who asks for less motion", 1440, "reduce"],
  ["a phone", 380, "no-preference"],
] as const) {
  test(`${who} goes straight to the page`, async ({ page }) => {
    const email = await ashaElsewhere(page);
    await page.emulateMedia({ reducedMotion: motion });
    await page.setViewportSize({ width, height: 900 });
    const fonts: string[] = [];
    page.on("request", (request) => fonts.push(new URL(request.url()).pathname));
    await page.goto("/sign-in");
    await watchLetter(page);
    await logInOn(page, email);
    await expect(page.getByRole("heading", { name: "Welcome, Asha." })).toBeVisible();
    await expect(page.locator(".sign-in")).toHaveCount(0);
    // No letter is signed: the form stands, as it was, until the page is drawn.
    const frames = await lettersFrames(page);
    expect(frames.filter((frame) => frame.leaving)).toEqual([]);
    // And that is soon, on a slow machine too: a letter would take 1.9 seconds.
    const changed = await handovers(page);
    expect(changed.map(({ path }) => path)).toEqual(["/"]);
    expect((frames.at(-1)?.at ?? changed[0].at) - changed[0].at).toBeLessThan(1000);
    expect(fonts).not.toContain(SIGNATURE_FONT);
  });
}

test("the signature's face comes when a person starts on the form", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  expect(asked).not.toContain(SIGNATURE_FONT);
  const came = page.waitForResponse((answer) => answer.url().endsWith(SIGNATURE_FONT));
  await page.getByLabel("Email").focus();
  expect((await came).status()).toBe(200);
});

test("this browser greets the person it knows, until they say it is not them", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const email = await ashaElsewhere(page);
  await page.goto("/sign-in");
  await logInOn(page, email);
  await page.getByRole("button", { name: "AR, account: Asha Rao" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();

  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(/^Good (morning|afternoon|evening), Asha\.$/);
  await expect(page.locator(".letter__from")).toHaveText(ORGANIZATION);
  // The email, the two names, and nothing else.
  const kept = await page.evaluate(() => localStorage.getItem("tenderos.last_person"));
  expect(JSON.parse(kept!)).toEqual({ email, name: "Asha Rao", organisation: ORGANIZATION });

  await page.getByRole("button", { name: "Not you?" }).click();
  await expect(title).toHaveText("Sign in");
  await expect(page.getByLabel("Email")).toBeFocused();
  await page.reload();
  await expect(title).toHaveText("Sign in");
  await expect(page.locator("body")).not.toContainText(/Asha|Konark/);
});

// As a browser that remembers these names draws it.
async function openAs(page: Page, name: string, organisation: string): Promise<void> {
  await page.addInitScript(
    (entry) => localStorage.setItem("tenderos.last_person", JSON.stringify(entry)),
    { email: "someone@coastalinfra.in", name, organisation },
  );
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Not you?" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
}
const LONG_NAME = "Venkatanarasimharajuvaripeta Lakshmi Subrahmanyam Chandrasekharan Iyer Raghavan";
const LONG_ORGANISATION =
  "Southern Regional Construction, Engineering and Infrastructure Consortium, Ltd.";

for (const width of [760, 1024, 1440]) {
  test(`the letter fits a window ${width} px wide and 800 high, with long names`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openAs(page, LONG_NAME, LONG_ORGANISATION);
    const sheet = (await page.locator(".letter__sheet").boundingBox())!;
    expect(sheet.y).toBeGreaterThanOrEqual(0);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(800);
    // No text of it is under 12px, or outside the sheet.
    const text = await page.evaluate(() => {
      const { left, right } = document.querySelector(".letter__sheet")!.getBoundingClientRect();
      const walk = document.createTreeWalker(
        document.querySelector(".letter__text")!,
        NodeFilter.SHOW_TEXT,
      );
      const wrong: string[] = [];
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!node.textContent?.trim() || node.parentElement!.closest("svg")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        const size = parseFloat(getComputedStyle(node.parentElement!).fontSize);
        if (size < 12 || box.left < left || box.right > right) wrong.push(node.textContent);
      }
      return wrong;
    });
    expect(text).toEqual([]);
  });

  test(`the refused stamp is clear of every word, ${width} px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/api/auth/login", (route) =>
      route.fulfill({
        status: 401,
        json: { error: { code: "INVALID_CREDENTIALS", message: "No." } },
      }),
    );
    await openAs(page, "Asha Rao", "Coastal Infra Projects");
    await page.getByLabel("Password").fill("not the password");
    await page.getByRole("button", { name: "Sign in" }).click();
    const stamp = page.locator(".letter__differs");
    await expect(stamp).toBeVisible();

    // Once it has landed: the boxes of the words it lies over.
    const under = await stamp.evaluate(async (stamp) => {
      await Promise.all(stamp.getAnimations().map((moving) => moving.finished));
      const mark = stamp.getBoundingClientRect();
      const walk = document.createTreeWalker(
        document.querySelector(".letter__text")!,
        NodeFilter.SHOW_TEXT,
      );
      const words: string[] = [];
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (stamp.contains(node) || node.parentElement!.closest("svg")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const touches = [...range.getClientRects()].some(
          (box) =>
            box.width > 0 &&
            box.left < mark.right &&
            box.right > mark.left &&
            box.top < mark.bottom &&
            box.bottom > mark.top,
        );
        if (touches) words.push(node.textContent!);
      }
      return words;
    });
    expect(under).toEqual([]);

    await page.getByLabel("Password").press("a");
    await expect(stamp).toHaveCount(0);
  });
}

test("the price cannot be read while the password is typed", async ({ page }) => {
  await openAs(page, "Asha Rao", "Coastal Infra Projects");
  const prices = page.locator(".letter__price");
  await expect(prices).toHaveCount(2);
  // How many colours each price is drawn in. The words in the cover's own
  // colour leave one, but for the soft edge of the box.
  const contrast = async (index: number) => {
    const shot = (await prices.nth(index).screenshot()).toString("base64");
    return page.evaluate(async (shot) => {
      const image = new Image();
      image.src = `data:image/png;base64,${shot}`;
      await image.decode();
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      let [least, most] = [255, 0];
      // The middle of the line, clear of the box's edge.
      for (let y = Math.floor(height * 0.3); y < height * 0.7; y += 1) {
        for (let x = 6; x < width - 6; x += 1) {
          const green = pixels[(y * width + x) * 4 + 1];
          least = Math.min(least, green);
          most = Math.max(most, green);
        }
      }
      return most - least;
    }, shot);
  };

  expect(await contrast(0)).toBeGreaterThan(150);
  await page.getByLabel("Password").focus();
  for (const index of [0, 1]) await expect.poll(() => contrast(index)).toBe(0);
  // Seen through the cover while the person looks at the password.
  await page.getByRole("button", { name: "Show" }).click();
  await expect.poll(() => contrast(0)).toBeGreaterThan(80);
});

// ---- The signing, held at one moment ----
//
// Every transition of the letter is held from its first frame and then set to
// one time, so a moment of the 1.9 seconds can be looked at for as long as a
// picture takes. The page's clock is stopped as well, so the timer that takes
// the letter away never fires.

type Held = { __held: Animation[] };

async function holdTheSigning(page: Page): Promise<void> {
  await page.evaluate(() => {
    const held: Animation[] = [];
    Object.assign(window, { __held: held });
    const watch = new MutationObserver(() => {
      if (!document.querySelector(".sign-in--leaving")) return;
      watch.disconnect();
      // Asking for them works out the new styles first, which starts them.
      for (const moving of document.getAnimations()) {
        moving.pause();
        held.push(moving);
      }
    });
    watch.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  });
}

const holdAt = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    for (const moving of (window as unknown as Held).__held) moving.currentTime = ms;
  }, ms);

// How far along the signature line the pen has got, in px: the last column of
// the line's box with the pen's blue in it. The paper and the rule under the
// name are brown, with more red than blue.
async function writtenTo(page: Page): Promise<number> {
  const clip = (await page.locator(".letter__pad").boundingBox())!;
  const shot = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async (shot) => {
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();
    const { width, height } = image;
    const context = new OffscreenCanvas(width, height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let x = width - 1; x >= 0; x -= 1) {
      for (let y = 0; y < height; y += 1) {
        const at = (y * width + x) * 4;
        if (pixels[at + 2] - pixels[at] > 10) return x + 1;
      }
    }
    return 0;
  }, shot);
}

for (const { width, height, name, organisation } of [
  { width: 1440, height: 900, name: "Asha Rao", organisation: ORGANIZATION },
  { width: 1366, height: 600, name: LONG_NAME, organisation: LONG_ORGANISATION },
]) {
  test(`the name is written over its own width, and the form and the letter are gone before the ground goes, ${width} by ${height}`, async ({
    page,
  }) => {
    const other = await page.context().browser()!.newContext();
    const { email } = await registerPerson(other, { name, organization: organisation });
    await other.close();
    await page.setViewportSize({ width, height });
    await page.clock.install();
    await page.goto("/sign-in");
    await holdTheSigning(page);
    await page.getByLabel("Password").waitFor();
    await page.clock.pauseAt(Date.now() + 1000);
    try {
      await logInOn(page, email);
      await expect(letter(page)).toBeVisible();
      await expect(letter(page).locator(".letter__pen--script")).toHaveText(name);

      // 0.45 s: the pen is part of the way along the name, short or long.
      await holdAt(page, 450);
      const partly = await writtenTo(page);
      // 0.80 s: the name is whole, and nothing is added to it afterwards.
      await holdAt(page, 800);
      const whole = await writtenTo(page);
      await holdAt(page, 1200);
      expect(await writtenTo(page)).toBe(whole);
      expect(whole).toBeGreaterThan(40);
      expect(partly).toBeGreaterThan(whole * 0.2);
      expect(partly).toBeLessThan(whole * 0.8);

      // 1.68 s: the letter is above the window and the form is not to be seen,
      // and only now does the ground start to go, with the page under it.
      await holdAt(page, 1680);
      const seen = await letter(page).evaluate((layer) => ({
        letterEnds: layer.querySelector(".letter")!.getBoundingClientRect().bottom,
        form: [...layer.querySelectorAll(".sign-in__panel > *")].map(
          (part) => getComputedStyle(part).opacity,
        ),
        ground: getComputedStyle(layer).opacity,
      }));
      expect(seen.letterEnds).toBeLessThanOrEqual(0);
      expect(seen.form.length).toBeGreaterThan(0);
      expect(seen.form.filter((opacity) => opacity !== "0")).toEqual([]);
      expect(seen.ground).toBe("1");
    } finally {
      // The harness waits on a timer of the page's as each test ends.
      await page.clock.resume();
    }
  });
}
