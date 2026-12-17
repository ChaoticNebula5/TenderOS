import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_KEY } from "./world/theme";

// public/theme-boot.js sets a stored theme before the page first paints. It is the
// web app's file, and the app's own tests run its cases (a junk value, blocked
// storage), so here it only has to be the same file, read the key this page writes,
// and come first in the page head.

const boot = readFileSync("public/theme-boot.js", "utf8");
const page = readFileSync("index.html", "utf8");

describe("theme-boot.js", () => {
  it("is the web app's file, unchanged", () => {
    expect(boot).toBe(readFileSync("../web/public/theme-boot.js", "utf8"));
  });

  it("reads the key the toggle writes", () => {
    expect(boot).toContain(`getItem("${THEME_KEY}")`);
  });

  it("is an ordinary script, ahead of every stylesheet", () => {
    const script = page.indexOf('<script src="/theme-boot.js"></script>');
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(page.search(/rel="stylesheet"/));
  });
});
