import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Runs public/theme-boot.js, the classic script index.html loads in <head>,
// against a stand-in page and storage. The script reads `window` and
// `document` as free names, so passing them as parameters of the function
// that runs it puts the stand-ins in their place.

const SCRIPT = readFileSync(resolve("public/theme-boot.js"), "utf8");
const KEY = "tenderos.theme";

interface Page {
  attributes: Map<string, string>;
}

function run(storage: { getItem(key: string): string | null }): Page {
  const attributes = new Map<string, string>();
  const documentStandIn = {
    documentElement: {
      setAttribute: (name: string, value: string) => attributes.set(name, value),
    },
  };
  const windowStandIn = { localStorage: storage };
  new Function("window", "document", SCRIPT)(windowStandIn, documentStandIn);
  return { attributes };
}

const storing = (value: string | null) => ({
  getItem: (key: string) => (key === KEY ? value : null),
});

describe("theme-boot.js", () => {
  it("sets no theme when nothing is stored, so the system setting applies", () => {
    expect(run(storing(null)).attributes.size).toBe(0);
  });

  it.each(["light", "dark"])("applies a stored %s", (value) => {
    expect(run(storing(value)).attributes).toEqual(new Map([["data-theme", value]]));
  });

  it.each(["system", "Dark", " light", "", "auto"])("ignores a stored %j", (value) => {
    expect(run(storing(value)).attributes.size).toBe(0);
  });

  it("does nothing, and throws nothing, when storage cannot be read", () => {
    const blocked = {
      getItem: () => {
        throw new Error("storage is blocked");
      },
    };
    expect(() => run(blocked)).not.toThrow();
    expect(run(blocked).attributes.size).toBe(0);
  });
});
