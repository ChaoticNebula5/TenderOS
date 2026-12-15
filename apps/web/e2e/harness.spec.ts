import { checkState } from "./support/checks.js";
import { expect, test } from "./support/harnessTest.js";
import { HARNESS_SPEC, SCREENS } from "./support/screens.js";

// The checks every rebuilt screen passes, over every state in the registry
// that a few clicks reach (support/screens.ts). A state on a longer path is
// checked from its screen's own spec instead. Needs the running stack, like
// every spec here; harness-proofs.spec.ts shows that each check can fail.

for (const screen of SCREENS) {
  for (const state of screen.states) {
    if (state.checkedBy !== HARNESS_SPEC) continue;

    test(`${screen.name}, ${state.id}: every screen check passes`, async ({ page, trap }) => {
      await page.goto(screen.path);
      await expect(page.getByRole("heading", { name: screen.heading })).toBeVisible();
      await state.reach?.(page);
      await checkState(page, trap, screen.id, state.id);
    });
  }
}
