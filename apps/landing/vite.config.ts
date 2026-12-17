import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { configDefaults } from "vitest/config";

// The Content Security Policy the page needs: its own files, and Google's two font
// hosts. `npm run preview` sends it, and every browser test fails on a violation
// (e2e/support.ts). It is not a production header: whatever hosts the page must send
// the same value (README, "Hosting").
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  preview: {
    headers: { "Content-Security-Policy": CSP },
  },
  test: {
    // The Playwright specs match vitest's own *.spec.ts pattern.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
