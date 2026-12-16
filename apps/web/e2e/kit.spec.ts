import { expect, test } from "./support/harnessTest.js";
import { kitFiles, serveKit } from "./support/kit.js";
import { SCREENS } from "./support/screens.js";

// What the harness does not ask of the shared components, on their gallery
// pages (kit/): how big their controls are, a button under the mouse, and where
// a confirm puts focus. Then that the gallery is not in the app, and that the
// button keeps focus on a real screen. Needs the running stack.

const KIT = SCREENS.filter((screen) => screen.id.startsWith("kit-"));
const pathOf = (id: string) => KIT.find((screen) => screen.id === id)!.path;

// axe asks for 24 px (WCAG 2.2, level AA). Ours is 44, 36 for a chip and 46 for
// a decision option.
for (const width of [1440, 380]) {
  test(`every control is as high as DESIGN.md says, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await serveKit(page);
    const heights: { control: string; height: number; least: number }[] = [];
    for (const { path, heading } of KIT) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      heights.push(
        ...(await page.locator("button, a.btn, input, select, textarea").evaluateAll((controls) =>
          controls.map((el) => ({
            control: `${el.className}: ${el.textContent}`,
            // A slip's title is the button, and all of the slip presses it.
            height: (el.closest(".slip") ?? el).getBoundingClientRect().height,
            least: el.matches(".chip") ? 36 : el.matches(".option") ? 46 : 44,
          })),
        )),
      );
    }

    // Buttons, fields, segments, chips and options were really there to measure.
    expect(new Set(heights.map(({ least }) => least))).toEqual(new Set([36, 44, 46]));
    expect(heights.length).toBeGreaterThan(40);
    expect(heights.filter(({ height, least }) => height < least - 0.01)).toEqual([]);
  });
}

// index.css tints every bare button under the mouse, so this is about which
// rule wins, and only a browser knows.
test("a button under the mouse takes its own hover colour, and a busy one does not", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await serveKit(page);
  await page.goto(pathOf("kit-button"));
  const AMBER = "rgb(133, 86, 32)";
  const INK = "rgb(30, 25, 19)";

  for (const [name, colour] of [
    ["Approve", AMBER],
    ["Approving...", INK],
  ]) {
    const button = page.getByRole("button", { name, exact: true }).first();
    await button.hover({ force: true });
    await expect(button).toHaveCSS("background-color", colour);
    await expect(button).toHaveCSS("background-image", "none");
  }
});

test("a confirm opens on its safe button, and gives focus back when it closes", async ({
  page,
}) => {
  await serveKit(page);
  await page.goto(pathOf("kit-confirm"));
  const opener = page.getByRole("button", { name: "Remove Priya" });
  const confirm = page.getByRole("group", { name: "Remove Priya Nair?" });
  const keep = confirm.getByRole("button", { name: "Keep them" });

  // Escape, the safe button and the real one all close it here.
  for (const close of ["Escape", "Enter", "Tab then Enter"]) {
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(keep, close).toBeFocused();
    for (const key of close.split(" then ")) await page.keyboard.press(key);
    await expect(confirm, close).toBeHidden();
    await expect(opener, close).toBeFocused();
  }
});

test("the gallery is not in what the app serves", async ({ page }) => {
  const MARK = "data-tenderos-kit";
  const gallery = [...(await kitFiles()).entries()].filter(([name]) => name.endsWith(".js"));
  expect(gallery.some(([, code]) => String(code).includes(MARK))).toBe(true);

  // nginx answers the gallery's address with the app itself.
  const read = async (path: string) => (await page.request.get(path)).text();
  const home = await read("/");
  expect(await read("/__kit__/")).toBe(home);

  // The app's scripts, and every script those name.
  const scripts = new Map<string, string>();
  const waiting: string[] = home.match(/assets\/[\w.-]+\.js/g) ?? [];
  while (waiting.length > 0) {
    const script = waiting.pop()!;
    if (scripts.has(script)) continue;
    const code = await read(`/${script}`);
    scripts.set(script, code);
    waiting.push(...(code.match(/assets\/[\w.-]+\.js/g) ?? []));
  }
  expect(scripts.size).toBeGreaterThan(0);
  // A word the app's own code does hold.
  expect([...scripts.values()].some((code) => code.includes("Skip to content"))).toBe(true);
  expect([...scripts].filter(([, code]) => code.includes(MARK)).map(([name]) => name)).toEqual([]);
});

// The busy button on a real screen. `disabled` would send focus to the page's
// body, and the next Tab out of the page.
for (const press of ["click", "Enter on it"]) {
  test(`a refused sign-in keeps focus on Log in, after ${press}`, async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("nobody@example.com");
    await page.getByLabel("Password").fill("not the password");
    const logIn = page.locator("form").getByRole("button", { name: "Log in" });
    if (press === "click") {
      await logIn.click();
    } else {
      await logIn.focus();
      await page.keyboard.press("Enter");
    }

    await expect(page.getByRole("alert")).toBeVisible();
    await expect(logIn).toBeFocused();
    await expect(logIn).toBeEnabled();
  });
}
