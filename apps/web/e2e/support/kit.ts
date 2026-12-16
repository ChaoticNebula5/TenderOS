import { join } from "node:path";
import react from "@vitejs/plugin-react";
import type { Page } from "@playwright/test";
import { build } from "vite";

import { appPolicy } from "./fixturePage.js";
import { KIT_FOLDER } from "./screens.js";

// The component gallery (kit/), for the specs. It is built here in memory and
// answered from here on the app's own address, so nginx never serves it, and
// nothing is written to disk. The fonts are the only thing nginx sends.

// The built files by address: "__kit__/index-abc.js", and "index.html".
type Files = Map<string, string | Uint8Array>;

async function buildKit(): Promise<Files> {
  const result = await build({
    configFile: false,
    logLevel: "error",
    root: join(process.cwd(), "kit"),
    publicDir: false,
    plugins: [react()],
    // The API where the app's own build finds it, for what on a page calls it.
    define: { "import.meta.env.VITE_API_BASE_URL": JSON.stringify("/api") },
    build: { write: false, assetsDir: KIT_FOLDER.replaceAll("/", "") },
  });
  if (!("output" in result)) throw new Error("Vite gave more than one build of kit/.");
  return new Map(
    result.output.map((file) => [file.fileName, file.type === "chunk" ? file.code : file.source]),
  );
}

// Once for all the specs one worker runs.
let built: Promise<Files> | undefined;
export const kitFiles = (): Promise<Files> => (built ??= buildKit());

// After this, `page` finds the gallery under KIT_FOLDER, and gets the Content
// Security Policy the running app sends.
export async function serveKit(page: Page): Promise<void> {
  const files = await kitFiles();
  const csp = await appPolicy(page);

  await page.route(`**${KIT_FOLDER}**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pathname === KIT_FOLDER ? "index.html" : pathname.slice(1);
    const body = files.get(file);
    if (body === undefined) return route.fulfill({ status: 404, body: `No ${file} in the kit.` });
    const contentType = file.endsWith(".css")
      ? "text/css"
      : file.endsWith(".js")
        ? "text/javascript"
        : "text/html";
    await route.fulfill({
      contentType,
      headers: { "content-security-policy": csp },
      body: typeof body === "string" ? body : Buffer.from(body),
    });
  });
}
