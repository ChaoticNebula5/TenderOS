import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { HARNESS_SPEC, SCREENS, registryProblems } from "./screens.js";
import type { Screen } from "./screens.js";

const E2E = join(process.cwd(), "e2e");

const good: Screen = {
  id: "compliance",
  name: "Compliance",
  path: "/compliance",
  heading: "Compliance",
  skipLink: "Skip to content",
  states: [{ id: "open", checkedBy: "compliance.spec.ts", stops: [] }],
  exceptions: [],
};
const goodSpec = 'await checkState(page, trap, "compliance", "open");';

describe("the registry", () => {
  it("is complete: unique names, approved exceptions, and every state really checked", () => {
    const readSpec = (file: string) => {
      const path = join(E2E, file);
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    };

    expect(registryProblems(SCREENS, readSpec)).toEqual([]);
  });

  it("checks every state in both themes, but for these", () => {
    const light = SCREENS.flatMap(({ id, states }) =>
      states.filter((state) => state.onlyLight !== undefined).map((state) => `${id}, ${state.id}`),
    );
    expect(light).toEqual(["requirements, three-hundred"]);
  });
});

describe("registryProblems", () => {
  it("accepts a state its spec checks, on one line or several", () => {
    const wrapped = 'await checkState(\n  other.page,\n  trap,\n  "compliance",\n  "open",\n);';

    expect(registryProblems([good], () => goodSpec)).toEqual([]);
    expect(registryProblems([good], () => wrapped)).toEqual([]);
  });

  it.each([
    ["only another state's call", 'await checkState(page, trap, "compliance", "closed");'],
    ["a commented-out call", `  // ${goodSpec}`],
  ])("reports a state whose spec holds %s", (_name, source) => {
    expect(registryProblems([good], () => source)).toEqual([
      "compliance, open: e2e/compliance.spec.ts never calls checkState for it",
    ]);
  });

  it("reports a spec that is not there", () => {
    expect(registryProblems([good], () => null)).toEqual([
      "compliance, open: there is no e2e/compliance.spec.ts",
    ]);
  });

  it("reports repeated names and a screen with no states", () => {
    const twice: Screen = { ...good, states: [...good.states, ...good.states] };

    expect(registryProblems([twice], () => goodSpec)).toEqual([
      "compliance: two states are called open",
    ]);
    expect(registryProblems([good, good], () => goodSpec)).toEqual([
      "two screens are called compliance",
    ]);
    expect(registryProblems([{ ...good, states: [] }], () => goodSpec)).toEqual([
      "compliance: no states",
    ]);
  });

  it("reports reach on a state another spec checks, where nothing would run it", () => {
    const unreachable: Screen = {
      ...good,
      states: [{ ...good.states[0], reach: async () => {} }],
    };

    expect(registryProblems([unreachable], () => goodSpec)).toEqual([
      `compliance, open: reach is only for states ${HARNESS_SPEC} checks`,
    ]);
  });

  it("reports a state that Tab closes with no way to open it again", () => {
    const state = { ...good.states[0], checkedBy: HARNESS_SPEC, closesOnTab: true as const };

    expect(registryProblems([{ ...good, states: [state] }], () => null)).toEqual([
      "compliance, open: closesOnTab needs a reach to open it again",
    ]);
    const opens: Screen = { ...good, states: [{ ...state, reach: async () => {} }] };
    expect(registryProblems([opens], () => null)).toEqual([]);
  });

  it("reports an exception with no reason, no approval date or no such state", () => {
    const loose: Screen = {
      ...good,
      exceptions: [
        {
          state: "shut",
          check: "axe",
          rule: "label",
          target: "input",
          reason: " ",
          approved: "soon",
        },
      ],
    };

    expect(registryProblems([loose], () => goodSpec)).toEqual([
      "compliance, exception for label: there is no state shut",
      "compliance, exception for label: no reason",
      "compliance, exception for label: no approval date",
    ]);
  });
});
