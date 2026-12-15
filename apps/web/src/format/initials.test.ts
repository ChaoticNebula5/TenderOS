import { describe, expect, it } from "vitest";

import { initials } from "./initials";

const ACUTE = String.fromCodePoint(0x301);
const JOINER = String.fromCodePoint(0x200d);

describe("initials", () => {
  it.each([
    ["first and last words", "Asha Rao", "AR"],
    ["the words between left out", "Asha Devi Krishnan Rao", "AR"],
    ["one word", "Asha", "A"],
    ["small letters", "asha rao", "AR"],
    ["spaces around and between", "  Asha   Rao ", "AR"],
    ["an accent typed as a letter and a mark", `E${ACUTE}milie Rao`, `E${ACUTE}R`],
    ["Greek", "Νίκος Παππάς", "ΝΠ"],
    ["Cyrillic", "Анна Петрова", "АП"],
    ["an opening bracket passed over", "(Asha) Rao", "AR"],
  ])("gives two letters, or one for one word: %s", (_case, name, letters) => {
    expect(initials(name)).toBe(letters);
  });

  it.each([
    ["Hindi, with its vowel sign", "आशा राव", "आ"],
    ["Hindi, with a vowel sign written before it", "किरण शर्मा", "कि"],
    ["a Hindi conjunct", "क्षितिज राव", "क्षि"],
    ["a Tamil conjunct the browser splits", "ஸ்ரீ ராம்", "ஸ்ரீ"],
    ["another Tamil conjunct", "க்ஷேமா ராவ்", "க்ஷே"],
    ["the same one with a joiner in it", `க்${JOINER}ஷேமா`, `க்${JOINER}ஷே`],
    ["Bengali", "অনন্যা রায়", "অ"],
    ["a Latin first word and a Hindi last", "Asha राव", "A"],
    ["a Hindi first word and a Latin last", "आशा Rao", "आ"],
  ])("gives one letter for any other script: %s", (_case, name, letter) => {
    expect(initials(name)).toBe(letter);
  });

  it("gives what there is for a name with no letter, and nothing for no name", () => {
    expect(initials("42")).toBe("4");
    expect(initials("(?)")).toBe("(");
    expect(initials("")).toBe("");
  });
});
