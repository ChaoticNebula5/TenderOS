import { CANVAS_BIDS, showBids } from "./support/madeUpBids.js";
import { expect, test } from "./support/harnessTest.js";
import { signInAs } from "./support/people.js";

// Every other spec runs in India's time zone (playwright.config.ts). This one
// runs in London, the path for a person outside India: a time says IST after
// it, and the greeting follows the browser's own clock. The canvas's bids, at
// the harness's fixed clock: 14:00 IST on 30 Nov is 08:30 in London.

test.use({ timezoneId: "Europe/London" });

test("outside India, Home says IST after a time and greets by the browser's clock", async ({
  page,
}) => {
  await signInAs(page.context(), "one organisation");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome, Asha." })).toBeVisible();
  await showBids(page, { open: CANVAS_BIDS });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    /^Good morning, Asha\.\s*Two things need you today\.$/,
  );
  const yourBids = page.getByRole("region", { name: "Your bids" });
  await expect(
    yourBids.getByRole("link", { name: /^Port operations platform .* 12 days 12 Dec, 15:00 IST$/ }),
  ).toBeVisible();
});
