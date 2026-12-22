import type { Page } from "@playwright/test";

// A small page made for one test, for harness-proofs.spec.ts: the checks run
// on a page that is right and on one broken for them. The test answers the
// request itself, on the app's own address, so nothing here reaches nginx or
// ships with the app.
//
// The page gets the app's real Content Security Policy, read from /sign-in, so
// its styles and script have to be files, as in the app.

const FOLDER = "/__harness__";

// The policy the running app sends, for a page a test answers itself. Only
// report-uri is left out: CI fails a run whose proxy log holds any request to
// /csp-report, and one proof breaks the policy on purpose.
export async function appPolicy(page: Page): Promise<string> {
  const signIn = await page.request.get("/sign-in");
  const policy = signIn.headers()["content-security-policy"];
  if (!policy) throw new Error("/sign-in has no Content-Security-Policy: is this the nginx build?");
  return policy.replace(/;\s*report-uri[^;]*/, "");
}

const BASE_CSS = `
:root { --amber: #855620; color-scheme: light dark; }
body { margin: 16px; color: #111; background: #fff; }
button, input { min-height: 32px; min-width: 32px; }
:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }
`;

export async function openFixture(
  page: Page,
  { body, css = "", js = "" }: { body: string; css?: string; js?: string },
): Promise<void> {
  const csp = await appPolicy(page);

  const html =
    '<!doctype html><html lang="en"><head><title>Fixture</title>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<link rel="stylesheet" href="${FOLDER}/page.css"></head>` +
    `<body>${body}<script src="${FOLDER}/page.js"></script></body></html>`;

  await page.unroute(`**${FOLDER}/**`);
  await page.route(`**${FOLDER}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".css")) {
      await route.fulfill({ contentType: "text/css", body: BASE_CSS + css });
    } else if (path.endsWith(".js")) {
      await route.fulfill({ contentType: "text/javascript", body: js });
    } else {
      await route.fulfill({
        contentType: "text/html",
        headers: { "content-security-policy": csp },
        body: html,
      });
    }
  });
  await page.goto(`${FOLDER}/page`);
}
