import { defineConfig } from "@playwright/test";

// The browser tests, against the production build with the page's Content Security
// Policy. The web server command builds first, so a test never opens an old dist/.
// Reduced motion is on: the world then stands still, and two pictures can be compared.
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/fontsReachable.ts",
  timeout: 120_000,
  fullyParallel: true,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    browserName: "chromium",
    contextOptions: { reducedMotion: "reduce" },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx vite build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false,
  },
});
