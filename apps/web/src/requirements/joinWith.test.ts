import { describe, expect, it } from "vitest";
import type { RequirementDetailResponse } from "../api/client";
import { nearest, offered, whyNotJoin } from "./joinWith";
import { marked, needing, place, requirement, setAside, some } from "./testRequirements";

// Which requirements a join offers: none with a doubt on it, those of the same
// page first, five at most, and any of the bid by what is typed.

const FREE = { isBusy: false, isUnsaved: false };
const codes = (rows: readonly { display_code: string }[]) => rows.map((one) => one.display_code);
const onPage = (page_num: number, chunk_id = `c-${page_num}`) => ({
  citations: [place({ page_num, chunk_id })],
});

describe("why one is not offered", () => {
  it.each([
    ["set aside", setAside("A-1"), FREE, "aside"],
    ["it does not match its page", needing("A-1"), FREE, "look"],
    ["its file was replaced", marked("A-1"), FREE, "look"],
    // The api marks it before it says that it needs a look.
    ["only its mark says so", marked("A-1", { needs_look: null }), FREE, "look"],
    ["being checked or saved", requirement("A-1"), { ...FREE, isBusy: true }, "checking"],
    ["something is typed in it", requirement("A-1"), { ...FREE, isUnsaved: true }, "unsaved"],
    ["nothing", requirement("A-1"), FREE, null],
  ])("%s", (_what, one, now, why) => {
    expect(whyNotJoin(one, now)).toBe(why);
  });
});

describe("the nearest", () => {
  // ELIG-005 is the one to join. p. 30 is its page.
  const all: RequirementDetailResponse[] = [
    requirement("ELIG-001", onPage(30)),
    requirement("ELIG-002", onPage(2)),
    requirement("ELIG-003", onPage(3)),
    requirement("ELIG-004", onPage(4)),
    requirement("ELIG-005", onPage(30)),
    requirement("ELIG-006", onPage(6)),
    requirement("ELIG-007", onPage(7)),
    requirement("LEGAL-001", onPage(30)),
    requirement("LEGAL-002", onPage(8)),
  ];
  const one = all[4];
  const others = all.filter((each) => each !== one);

  it("are those of its page, nearest first, then of its group, five at most", () => {
    expect(codes(nearest(one, all, others))).toEqual([
      "LEGAL-001",
      "ELIG-001",
      "ELIG-004",
      "ELIG-006",
      "ELIG-003",
    ]);
  });

  it("the same page of another file is another page", () => {
    const annexure = requirement("LEGAL-009", {
      citations: [place({ page_num: 30, document_id: "id-annexure.pdf" })],
    });
    expect(codes(nearest(one, [...all, annexure], [annexure]))).toEqual([]);
  });

  it("without pages, the same piece of text counts, and nothing does not", () => {
    const word = (code: string, chunk_id: string) =>
      requirement(code, { citations: [place({ page_num: null, chunk_id })] });
    const mine = word("LEGAL-001", "c-1");
    const rows = [mine, word("TECH-001", "c-1"), word("TECH-002", "c-2")];
    expect(codes(nearest(mine, rows, rows.slice(1)))).toEqual(["TECH-001"]);
  });

  it("only those that are free", () => {
    expect(codes(nearest(one, all, [all[1]]))).toEqual(["ELIG-002"]);
  });
});

describe("what the form lists", () => {
  const all = [...some(20), requirement("LEGAL-001", { requirement_text: "What the law asks." })];
  const [one, ...free] = all;
  const list = (typed: string, ...kept: (string | null)[]) => {
    const { rows, ...rest } = offered(one, all, free, typed, kept);
    return { rows: codes(rows), ...rest };
  };

  it("is the nearest while nothing is typed, and says that there are others", () => {
    expect(list("")).toEqual({
      rows: ["TECH-002", "TECH-003", "TECH-004", "TECH-005", "TECH-006"],
      more: 0,
      hasOthers: true,
    });
    expect(offered(one, all, free.slice(0, 5), "", [null]).hasOthers).toBe(false);
  });

  it("is looked for in the whole bid, five at a time, with how many more", () => {
    expect(list("law").rows).toEqual(["LEGAL-001"]);
    expect(list("asks")).toMatchObject({ more: 15 });
    expect(list("nowhere")).toMatchObject({ rows: [], more: 0 });
    // The one itself is not in it.
    expect(list("TECH-001").rows).toEqual([]);
  });

  it("keeps the chosen one, once, whatever is typed", () => {
    expect(list("law", "r-TECH-003").rows).toEqual(["TECH-003", "LEGAL-001"]);
    expect(list("", "r-TECH-003").rows).toHaveLength(5);
    // It is one of the matches that are not shown, so there is one less of those.
    expect(list("asks", "r-TECH-015")).toMatchObject({ more: 14 });
    expect(list("asks", "r-TECH-015").rows[0]).toBe("TECH-015");
    // Not when it cannot be joined any more.
    expect(codes(offered(one, all, free.slice(5), "", ["r-TECH-003"]).rows)).not.toContain(
      "TECH-003",
    );
  });

  it("keeps the one chosen before as well, so that no line moves with a choice", () => {
    const before = list("law", "r-TECH-003", "r-TECH-003").rows;
    expect(list("law", "r-TECH-003", "r-LEGAL-001").rows).toEqual(before);
  });
});
