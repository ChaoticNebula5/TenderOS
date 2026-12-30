import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RequirementResponse } from "../api/client";
import { sectionTitle, useSections } from "./sections";
import type { Section } from "./sections";
import { ASHA, VIKRAM, looked, marked, needing, requirement, setAside } from "./testRequirements";
import { chipsOf, useFilter } from "./useFilter";
import type { Filter } from "./useFilter";
import { nextAfter } from "./useRowWork";

// The list's order, which is made once, and its chips, under which it keeps
// still as well.

const codes = (sections: readonly Section[]) =>
  sections.map(({ key, rows }) => [key, ...rows.map((one) => one.display_code)]);

const ALL = [
  requirement("ELIG-001"),
  needing("EXP-002"),
  requirement("TECH-001"),
  needing("STAFF-003", "not_checked"),
  setAside("SUB-004"),
];
const swap = (all: readonly RequirementResponse[], ...next: RequirementResponse[]) =>
  all.map((one) => next.find((each) => each.id === one.id) ?? one);

function sections(all: readonly RequirementResponse[] = ALL) {
  return renderHook(({ all, made, lookFirst }) => useSections(all, { made, lookFirst }), {
    initialProps: { all, made: 0, lookFirst: true },
  });
}

describe("the order", () => {
  it("those that need a look, the groups, then those set aside", () => {
    expect(codes(sections().result.current)).toEqual([
      ["look", "EXP-002", "STAFF-003"],
      ["eligibility", "ELIG-001"],
      ["technical", "TECH-001"],
      ["aside", "SUB-004"],
    ]);
  });

  it("does not move a row that is settled, moved to another group, marked or set aside", () => {
    const { result, rerender } = sections();
    const before = codes(result.current);
    const all = swap(
      ALL,
      looked("EXP-002"),
      setAside("STAFF-003"),
      requirement("ELIG-001", { category: "legal" }),
      marked("TECH-001"),
      requirement("SUB-004"),
    );
    rerender({ all, made: 0, lookFirst: true });
    expect(codes(result.current)).toEqual(before);
    expect(result.current[0].rows[0].last_review?.what).toBe("confirmed");
  });

  it("is made again for another list only", () => {
    const { result, rerender } = sections();
    const all = swap(ALL, looked("EXP-002"));
    rerender({ all, made: 1, lookFirst: true });
    expect(codes(result.current)[0]).toEqual(["look", "STAFF-003"]);
    // While a run reads, nothing needs a look yet.
    rerender({ all, made: 1, lookFirst: false });
    expect(codes(result.current).map(([key]) => key)).toEqual([
      "eligibility",
      "experience",
      "technical",
      "staffing",
      "aside",
    ]);
  });

  it("takes in a row that is new, and lets go of one that has gone", () => {
    const { result, rerender } = sections();
    rerender({ all: [...ALL.slice(1), requirement("TECH-002")], made: 0, lookFirst: true });
    expect(codes(result.current)).toEqual([
      ["look", "EXP-002", "STAFF-003"],
      ["technical", "TECH-001", "TECH-002"],
      ["aside", "SUB-004"],
    ]);
  });
});

describe("the new parts of a split", () => {
  const partOf = new Map([
    ["r-TECH-008", "r-EXP-002"],
    ["r-TECH-009", "r-EXP-002"],
  ]);
  const show = (before: readonly RequirementResponse[]) =>
    renderHook(({ all, made }) => useSections(all, { made, lookFirst: true, partOf }), {
      initialProps: { all: before, made: 0 },
    });
  // The api has them at the end of their own group.
  const eight = requirement("TECH-008");
  const nine = needing("TECH-009");

  it("stand right under the first, in its section, in the order they came", () => {
    const { result, rerender } = show(ALL);
    rerender({ all: [...ALL, eight, nine], made: 0 });
    expect(codes(result.current)).toEqual([
      ["look", "EXP-002", "TECH-008", "TECH-009", "STAFF-003"],
      ["eligibility", "ELIG-001"],
      ["technical", "TECH-001"],
      ["aside", "SUB-004"],
    ]);
    // They keep that place, as any row does.
    rerender({ all: [...ALL, nine, looked("TECH-008")], made: 0 });
    expect(codes(result.current)[0]).toEqual([
      "look",
      "EXP-002",
      "TECH-008",
      "TECH-009",
      "STAFF-003",
    ]);
  });

  it("are rows like any other when the order is made again", () => {
    const { result, rerender } = show(ALL);
    rerender({ all: [...ALL, eight], made: 0 });
    rerender({ all: [...ALL, eight], made: 1 });
    expect(codes(result.current)).toContainEqual(["technical", "TECH-001", "TECH-008"]);
  });

  it("are last like any new row when the first has gone", () => {
    const { result, rerender } = show(ALL);
    rerender({ all: [...ALL.filter(({ id }) => id !== "r-EXP-002"), eight], made: 0 });
    expect(codes(result.current)).toContainEqual(["technical", "TECH-001", "TECH-008"]);
  });
});

describe("the heading over those that need a look", () => {
  const title = (rows: RequirementResponse[], open = true) =>
    sectionTitle({ key: "look", rows }, { open, myId: ASHA.id });

  it("says what is left to do with them, or who did it", () => {
    expect(title([needing("A-1"), needing("A-2")])).toBe("Look at these first");
    expect(title([needing("A-1")])).toBe("Look at this one first");
    expect(title([looked("A-1"), needing("A-2")])).toBe("Look at these first");
    expect(title([looked("A-1"), setAside("A-2")])).toBe("You settled these");
    expect(title([looked("A-1")])).toBe("You settled this one");
    expect(title([looked("A-1"), looked("A-2", "changed", VIKRAM)])).toBe("These are settled");
    expect(title([looked("A-1", "changed", VIKRAM)])).toBe("This one is settled");
  });

  it("of a file that was replaced, and after the review", () => {
    for (const open of [true, false]) {
      expect(title([marked("A-1"), marked("A-2")], open)).toBe("Look at these again");
    }
    expect(title([marked("A-1"), needing("A-2")])).toBe("Look at these first");
    expect(title([needing("A-1"), needing("A-2")], false)).toBe("These still need a look");
    expect(title([needing("A-1")], false)).toBe("This one still needs a look");
  });
});

describe("the chips", () => {
  const labels = (...args: Parameters<typeof chipsOf>) =>
    chipsOf(...args).map(({ label, count }) => `${label} ${count}`);

  it("count the live ones, and an empty one is not there", () => {
    expect(labels(ALL, "change")).toEqual(["All 4", "Need a look 2", "Mandatory 4", "Set aside 1"]);
    expect(labels([], "change")).toEqual(["All 0"]);
    expect(labels([marked("A-1"), requirement("A-2", { mandatory: false })], "look")).toEqual([
      "All 2",
      "Look again 1",
      "Mandatory 1",
      "Optional 1",
    ]);
  });

  it.each(["reading", "kept"] as const)("none asks for a look: %s", (mode) => {
    expect(labels(ALL, mode)).toEqual(["All 4", "Mandatory 4", "Set aside 1"]);
  });

  function chosen(value: Filter) {
    const hook = renderHook(
      ({ all }: { all: readonly RequirementResponse[] }) => {
        const filter = useFilter(all, "change");
        return {
          ...filter,
          shown: codes(filter.shownOf(useSections(all, { made: 0, lookFirst: true }))),
        };
      },
      { initialProps: { all: ALL as readonly RequirementResponse[] } },
    );
    act(() => hook.result.current.choose(value));
    return hook;
  }

  it("a row that is settled, made optional or set aside stays under the chosen one", () => {
    const look = chosen("look");
    look.rerender({ all: swap(ALL, setAside("EXP-002")) });
    expect(look.result.current.shown).toEqual([["look", "EXP-002", "STAFF-003"]]);
    const must = chosen("mandatory");
    must.rerender({ all: swap(ALL, requirement("TECH-001", { mandatory: false })) });
    expect(must.result.current.shown).toContainEqual(["technical", "TECH-001"]);
    // Pressed again, it shows what is so now.
    act(() => look.result.current.choose("look"));
    expect(look.result.current.shown).toEqual([["look", "STAFF-003"]]);
  });

  it("one that comes to match joins, and an empty chip goes back to All", () => {
    const { result, rerender } = chosen("look");
    rerender({ all: swap(ALL, marked("TECH-001")) });
    expect(result.current.shown).toContainEqual(["technical", "TECH-001"]);
    rerender({ all: swap(ALL, looked("EXP-002"), looked("STAFF-003")) });
    expect(result.current.value).toBe("all");
    expect(result.current.shown).toHaveLength(4);
  });
});

describe("the next one", () => {
  it("is the next from here on, and round to the top; never this one", () => {
    const order = ["a", "b", "c", "d"];
    const next = (id: string, ...wanted: string[]) =>
      nextAfter(order, id, (each) => wanted.includes(each));
    expect(next("b", "a", "d")).toBe("d");
    expect(next("d", "a", "b")).toBe("a");
    expect(next("b", "b")).toBeNull();
    // It is not on the page under this chip.
    expect(next("x", "c")).toBe("c");
  });
});
