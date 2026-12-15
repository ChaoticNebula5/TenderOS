import { expect, test as base } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

// Playwright's `test` with the trap built in. A spec that imports `test` from
// here fails at its end if any page it opened broke the Content Security
// Policy, with nothing to call. The trap also records every transition and
// animation that starts, which motionFindings (checks.ts) reads.
//
// Each event is sent to the test as it happens, so a reload or a move to
// another page does not lose what came before it.

export type Trap = {
  // The violations so far, "directive blocked-address", and clears them.
  takeCsp(): string[];
  // The transitions and animations started so far, and clears them.
  takeMotion(): string[];
  // Watches another person's browser context too, and closes it at the end.
  watch(context: BrowserContext): Promise<void>;
};

type Report = (kind: "csp" | "motion", text: string) => void;

// Runs in every page before the page's own scripts.
function listen() {
  const report = (window as unknown as { __harnessReport: Report }).__harnessReport;
  const name = (target: EventTarget | null) =>
    target instanceof Element
      ? [target.tagName.toLowerCase(), ...target.classList].join(".")
      : "document";

  document.addEventListener("securitypolicyviolation", (event) => {
    report("csp", `${event.violatedDirective} ${event.blockedURI}`);
  });
  document.addEventListener(
    "transitionrun",
    (event) => report("motion", `transition of ${event.propertyName} on ${name(event.target)}`),
    true,
  );
  document.addEventListener(
    "animationstart",
    (event) => report("motion", `animation ${event.animationName} on ${name(event.target)}`),
    true,
  );
  // An animation started from script fires neither event.
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    report("motion", `animation from script on ${name(this)}`);
    return animate.apply(this, args);
  };
}

// Waits until the page has drawn twice, so events already fired have reached
// the test. The timer covers a page that is not being drawn.
export async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        setTimeout(done, 250);
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

export const test = base.extend<{ trap: Trap }>({
  trap: [
    // Built on `page`, not `context`, so that the page is still open at this
    // fixture's end and its last events can be read.
    async ({ page }, use) => {
      const context = page.context();
      const csp: string[] = [];
      const motion: string[] = [];
      const others: BrowserContext[] = [];

      const attach = async (watched: BrowserContext) => {
        await watched.exposeBinding("__harnessReport", (_source, kind: string, text: string) => {
          (kind === "csp" ? csp : motion).push(text);
        });
        await watched.addInitScript(listen);
      };

      await attach(context);
      await use({
        takeCsp: () => csp.splice(0),
        takeMotion: () => motion.splice(0),
        watch: async (other) => {
          await attach(other);
          others.push(other);
        },
      });

      for (const open of [context, ...others].flatMap((watched) => watched.pages())) {
        await settle(open);
      }
      for (const other of others) await other.close();
      expect(csp, "Content Security Policy violations in this test").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
