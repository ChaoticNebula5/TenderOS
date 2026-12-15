import { checkState } from "./support/checks.js";
import { expect, test } from "./support/harnessTest.js";
import { serveKit } from "./support/kit.js";
import { signInAs } from "./support/people.js";
import { HARNESS_SPEC, KIT_FOLDER, SCREENS } from "./support/screens.js";

// The checks every rebuilt screen passes, over every state in the registry
// that a few clicks reach (support/screens.ts). A state on a longer path is
// checked from its screen's own spec instead. Needs the running stack, like
// every spec here; harness-proofs.spec.ts shows that each check can fail.

for (const screen of SCREENS) {
  for (const state of screen.states) {
    if (state.checkedBy !== HARNESS_SPEC) continue;

    test(`${screen.name}, ${state.id}: every screen check passes`, async ({ page, trap }) => {
      if (screen.signedInAs) await signInAs(page.context(), screen.signedInAs);
      if (screen.path.startsWith(KIT_FOLDER)) await serveKit(page);
      await page.goto(screen.path);
      await expect(page.getByRole("heading", { name: screen.heading })).toBeVisible();
      if (!screen.staysBusy) await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await state.reach?.(page);
      await checkState(page, trap, screen.id, state.id);
    });
  }
}
