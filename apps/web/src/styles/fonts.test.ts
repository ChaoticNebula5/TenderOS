import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Reads the @font-face rules in styles/tokens.css and the files in
// public/fonts/, and checks they agree: every rule's file is there, every
// font file is used by exactly one rule, every family ships its OFL text,
// and every rule is fetched only for its own characters. DESIGN.md "Font
// loading" is the spec.

const TOKENS_PATH = resolve("src", "styles", "tokens.css");
const FONTS_DIR = resolve("public", "fonts");
const tokensCss = readFileSync(TOKENS_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const fontFiles = readdirSync(FONTS_DIR);

interface FontFace {
  family: string;
  file: string;
  style: string | undefined;
  weight: string | undefined;
  display: string | undefined;
  unicodeRange: string | undefined;
}

function fontFaces(css: string): FontFace[] {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => {
    const body = match[1];
    const read = (name: string): string | undefined => {
      const found = new RegExp(`(?:^|;)\\s*${name}\\s*:([^;]*)`).exec(body);
      return found ? found[1].trim() : undefined;
    };
    const src = read("src") ?? "";
    const url = /url\("\/fonts\/([^"]+)"\)/.exec(src);
    return {
      family: (read("font-family") ?? "").replace(/"/g, ""),
      file: url ? url[1] : src,
      style: read("font-style"),
      weight: read("font-weight"),
      display: read("font-display"),
      unicodeRange: read("unicode-range"),
    };
  });
}

// A unicode-range as [first, last] code points. Only the U+X and U+X-Y
// forms are used in tokens.css; anything else fails here rather than being
// read wrongly.
function codePointRanges(unicodeRange: string): [number, number][] {
  return unicodeRange.split(",").map((part) => {
    const found = /^U\+([0-9A-F]+)(?:-([0-9A-F]+))?$/i.exec(part.trim());
    if (!found) throw new Error(`unicode-range part not read: ${part.trim()}`);
    const first = parseInt(found[1], 16);
    return [first, found[2] ? parseInt(found[2], 16) : first];
  });
}

const faces = fontFaces(tokensCss);
const families = [...new Set(faces.map((face) => face.family))];
const licenceName = (family: string) => `OFL-${family.replace(/ /g, "")}.txt`;

describe("self-hosted fonts", () => {
  it("finds the @font-face rules in tokens.css", () => {
    expect(faces.length).toBeGreaterThan(0);
    expect(families).toEqual(
      expect.arrayContaining(["Archivo", "Newsreader", "Noto Sans Devanagari", "Noto Sans Tamil"]),
    );
  });

  it("has every rule's file in public/fonts", () => {
    for (const face of faces) {
      expect(fontFiles, `${face.family} names ${face.file}`).toContain(face.file);
    }
  });

  it("uses every font file in public/fonts in exactly one rule", () => {
    for (const file of fontFiles.filter((name) => name.endsWith(".woff2"))) {
      const users = faces.filter((face) => face.file === file);
      expect(users.length, `${file} is named by ${users.length} rules`).toBe(1);
    }
  });

  it("ships the OFL text of every family, and no text without a family", () => {
    const licences = fontFiles.filter((name) => name.startsWith("OFL-"));
    for (const family of families) {
      expect(licences, `the licence for ${family}`).toContain(licenceName(family));
      const text = readFileSync(join(FONTS_DIR, licenceName(family)), "utf8");
      expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1");
    }
    expect(licences.sort()).toEqual(families.map(licenceName).sort());
  });

  it("gives every rule font-display: swap and a unicode-range", () => {
    for (const face of faces) {
      expect(face.display, `${face.file} font-display`).toBe("swap");
      expect(face.unicodeRange, `${face.file} unicode-range`).toBeTruthy();
    }
  });

  it("has no italic: nothing is set in one, and a file nobody uses is still shipped", () => {
    expect(faces.filter((face) => face.style !== "normal")).toEqual([]);
  });

  it("offers Newsreader from 400 to 500, so no title can be drawn thinner", () => {
    const serif = faces.filter((face) => face.family === "Newsreader");
    expect(serif.map((face) => face.weight)).toEqual(["400 500", "400 500"]);
  });

  // The Noto files hold no Latin glyphs. If a Noto range reached Basic
  // Latin, every page with plain text or a digit would fetch the file.
  it("never sends Basic Latin (letters and digits) to a Noto face", () => {
    for (const face of faces.filter((item) => item.family.startsWith("Noto "))) {
      for (const [first] of codePointRanges(face.unicodeRange ?? "")) {
        expect(first, `${face.file} range starting U+${first.toString(16)}`).toBeGreaterThan(0x7f);
      }
    }
  });
});
