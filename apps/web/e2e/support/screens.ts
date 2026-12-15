import type { Page } from "@playwright/test";

import type { ScreenException } from "./findings.js";

// The screens under the harness: every rebuilt screen, with each state that
// looks or behaves differently. A PR that rebuilds a screen adds it here.
//
// A state is checked in one of two places, named by `checkedBy`:
// - "harness.spec.ts", when a few clicks reach it. harness.spec.ts opens the
//   screen, runs the state's reach() and checks it;
// - the screen's own spec, when reaching it takes a long path (a run through
//   its reviews). That spec calls checkState(page, trap, "<screen>",
//   "<state>") at the moment the path gets there. screens.test.ts fails if
//   the call is missing.

export const HARNESS_SPEC = "harness.spec.ts";

export type ScreenState = {
  id: string;
  checkedBy: string;
  // From the screen as it opens to this state. Only for HARNESS_SPEC states.
  reach?: (page: Page) => Promise<void>;
  // Every Tab stop after the skip link, in reading order: role, name and
  // state as Playwright's aria snapshot writes them. This list is what says
  // the order is right, so read it against the screen in review.
  stops: string[];
};

export type Screen = {
  id: string;
  name: string;
  path: string;
  // The heading that shows the screen has loaded.
  heading: string;
  // The skip link's text, or null for a screen that has none.
  skipLink: string | null;
  states: ScreenState[];
  exceptions: ScreenException[];
};

export const SCREENS: Screen[] = [
  {
    id: "login",
    name: "Login",
    path: "/login",
    heading: "TenderOS",
    skipLink: null,
    states: [
      {
        id: "log-in",
        checkedBy: HARNESS_SPEC,
        stops: [
          'button "Log in" [pressed]',
          'button "Create organization"',
          'textbox "Email"',
          'textbox "Password"',
          'button "Log in"',
        ],
      },
      {
        id: "create-organization",
        checkedBy: HARNESS_SPEC,
        reach: async (page) => {
          await page.getByRole("button", { name: "Create organization" }).click();
          await page.getByLabel("Organization name").waitFor();
        },
        stops: [
          'button "Log in"',
          'button "Create organization" [pressed]',
          'textbox "Email"',
          'textbox "Password"',
          'textbox "Organization name"',
          'textbox "Your display name"',
          'button "Create organization"',
        ],
      },
      {
        id: "refused",
        checkedBy: HARNESS_SPEC,
        reach: async (page) => {
          await page.getByLabel("Email").fill("nobody@example.com");
          await page.getByLabel("Password").fill("not the password");
          await page.locator("form").getByRole("button", { name: "Log in" }).click();
          await page.getByRole("alert").waitFor();
        },
        stops: [
          'button "Log in" [pressed]',
          'button "Create organization"',
          'textbox "Email"',
          'textbox "Password"',
          'button "Log in"',
        ],
      },
    ],
    exceptions: [],
  },
];

export function findState(screenId: string, stateId: string): [Screen, ScreenState] {
  const screen = SCREENS.find((candidate) => candidate.id === screenId);
  const state = screen?.states.find((candidate) => candidate.id === stateId);
  if (!screen || !state) {
    throw new Error(`No state "${stateId}" of a screen "${screenId}" in e2e/support/screens.ts`);
  }
  return [screen, state];
}

function repeated(ids: string[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

// What is wrong with a registry, as sentences. readSpec returns a spec's
// source, or null when there is no such file in e2e/.
export function registryProblems(
  screens: readonly Screen[],
  readSpec: (file: string) => string | null,
): string[] {
  const problems = repeated(screens.map((screen) => screen.id)).map(
    (id) => `two screens are called ${id}`,
  );
  for (const screen of screens) {
    for (const id of repeated(screen.states.map((state) => state.id))) {
      problems.push(`${screen.id}: two states are called ${id}`);
    }
    if (screen.states.length === 0) problems.push(`${screen.id}: no states`);

    for (const state of screen.states) {
      const where = `${screen.id}, ${state.id}`;
      if (state.checkedBy === HARNESS_SPEC) continue;
      if (state.reach) problems.push(`${where}: reach is only for states ${HARNESS_SPEC} checks`);
      const source = readSpec(state.checkedBy);
      // From the start of a line, so a commented-out call does not count.
      const call = new RegExp(
        `^\\s*await checkState\\(\\s*[^,()]+,\\s*[^,()]+,\\s*"${screen.id}",\\s*"${state.id}",?\\s*\\)`,
        "m",
      );
      if (source === null) problems.push(`${where}: there is no e2e/${state.checkedBy}`);
      else if (!call.test(source)) {
        problems.push(`${where}: e2e/${state.checkedBy} never calls checkState for it`);
      }
    }

    for (const exception of screen.exceptions) {
      const where = `${screen.id}, exception for ${exception.rule}`;
      if (!screen.states.some((state) => state.id === exception.state)) {
        problems.push(`${where}: there is no state ${exception.state}`);
      }
      if (exception.reason.trim() === "") problems.push(`${where}: no reason`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exception.approved)) {
        problems.push(`${where}: no approval date`);
      }
    }
  }
  return problems;
}
