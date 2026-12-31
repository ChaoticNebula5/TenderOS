import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { RequirementDetailResponse } from "../api/client";
import { doc } from "../documents/page/testDocs";
import { bid, run } from "../home/testBids";
import { SAY_AFTER_MS } from "../requirementList/FindRow";
import { FIELD } from "../requirements/formWords";
import {
  REVIEWING,
  change,
  comeBack,
  endPage,
  key,
  list,
  openCodes,
  press as pressIt,
  pressAtOnce,
  said,
  served,
  settle,
  show,
  startPage,
  type,
  wait,
} from "../requirements/testPage";
import {
  decidedReview,
  needing,
  openReview,
  place,
  requirement,
  setAside,
  some,
} from "../requirements/testRequirements";

// Finding one in a long list, jumping in it, and what is said of the pages that
// gave none, as a person meets them. Where the page stands after each is a
// browser's test (e2e/requirements-find.spec.ts): jsdom has no layout. Every
// bid is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listGates: vi.fn(),
    listRequirements: vi.fn(),
    getRequirement: vi.fn(),
    patchRequirement: vi.fn(),
    verifyRequirement: vi.fn(),
    checkCompliance: vi.fn(),
    listDocuments: vi.fn(),
    listActiveOperations: vi.fn(),
    getOperation: vi.fn(),
    listRolePermissions: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
    decideGate: vi.fn(),
    getGate: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

beforeEach(() => {
  startPage();
  // jsdom has none, and where the page stands is a browser's test.
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(endPage);

// testPage.tsx's own of these names look through every button on the page. With
// 66 rows on it that takes jsdom a second after each change, for the names. Here
// the one with these words is found first, and only its role and its name are
// asked for.
function noButton(name: string | RegExp): HTMLElement | null {
  const fits = (words: string) => (typeof name === "string" ? words === name : name.test(words));
  const all = [...document.querySelectorAll("button")].filter((one) =>
    fits((one.getAttribute("aria-label") ?? one.textContent!).trim()),
  );
  expect(all.length).toBeLessThan(2);
  return all.length === 0 ? null : within(all[0].parentElement!).getByRole("button", { name });
}
function button(name: string | RegExp): HTMLElement {
  const found = noButton(name);
  if (found === null) throw new Error(`No button ${String(name)}`);
  return found;
}
const press = (what: HTMLElement | string | RegExp) =>
  pressIt(what instanceof HTMLElement ? what : button(what));
const row = (code: string) => button(new RegExp(`\\b${code}\\b`));
const rowItem = (code: string) => row(code).closest("li")!;
const isOpen = (code: string) => row(code).getAttribute("aria-expanded") === "true";
const chips = () =>
  [...document.querySelectorAll('[role="group"][aria-label="Show"] button')].map(
    (one) => one.textContent,
  );
const box = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Find a requirement" });
const line = () => document.getElementById(box().getAttribute("aria-describedby")!)!.textContent;
const heading = (name: string) => screen.getByRole("heading", { level: 2, name });
const requests = () =>
  Object.values(api).reduce(
    (all, one) => all + (vi.isMockFunction(one) ? one.mock.calls.length : 0),
    0,
  );

const saying = (
  code: string,
  requirement_text: string,
  overrides: Partial<RequirementDetailResponse> = {},
) => requirement(code, { requirement_text, ...overrides });

// 66 of them: four say "turnover", one of those is optional and one set aside.
const LONG = () => [
  saying("ELIG-001", "An average annual turnover of ₹48 crore."),
  saying("ELIG-002", "A turnover certified by an accountant.", { mandatory: false }),
  needing("EXP-002"),
  needing("EXP-003", "not_checked"),
  saying("SUB-001", "The turnover certificate on the form."),
  setAside("SUB-002", { requirement_text: "A turnover in words." }),
  ...some(60),
];

async function searchable() {
  served.all = LONG();
  served.docs = [doc("tender.pdf", { page_count: 212 })];
  await show();
}
async function typeIn(words: string) {
  await act(async () => box().focus());
  await type("Find a requirement", words);
  await settle();
}

describe("when there is a search", () => {
  it.each([
    [60, false],
    [61, true],
  ])("a list of %i: %s, those set aside counted", async (count, isThere) => {
    served.all = [setAside("SUB-001"), ...some(count - 1)];
    await show();
    expect(screen.queryByRole("searchbox") !== null).toBe(isThere);
    expect(noButton("Jump to") !== null).toBe(isThere);
  });

  it("keeps still: it does not come because one more is listed", async () => {
    served.all = some(60);
    await show();
    served.all = some(61);
    await comeBack();
    expect(list()[0]).toHaveLength(62);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("is there on a bid that can only be read", async () => {
    served.bid = bid({ id: "b1", status: "won", run: null });
    served.gates = [];
    served.all = some(61);
    await show();
    await typeIn("TECH-06");
    expect(line()).toBe("2 of 61 have a code like TECH-06.");
  });
});

describe("typing", () => {
  it("narrows the list, underlines what was found and names it, with no request", async () => {
    await searchable();
    expect(line()).toBe("Words, a code like ELIG-001 or a page like p. 17.");
    const name = row("ELIG-001").textContent;
    const before = requests();
    await typeIn("turn");
    expect(list()).toEqual([
      ["Who may bid", "ELIG-001", "ELIG-002"],
      ["How to send it", "SUB-001"],
      ["Set aside", "SUB-002"],
    ]);
    expect(line()).toBe("3 of 65 say “turn”.");
    expect([...rowItem("ELIG-001").querySelectorAll("mark")].map((one) => one.textContent)).toEqual(
      ["turnover"],
    );
    expect(row("ELIG-001").textContent).toBe(name);
    // The first found does not open by itself: that would be a request a letter.
    expect(openCodes()).toEqual([]);
    expect(requests()).toBe(before);
    expect(document.activeElement).toBe(box());
  });

  it("closes the open row that does not match, and brings it back as it was", async () => {
    await searchable();
    expect(openCodes()).toEqual(["EXP-002"]);
    await press("Correct it");
    await type(FIELD.words, "Two similar works.");
    const before = requests();
    await typeIn("turnover");
    expect(openCodes()).toEqual([]);
    expect(document.querySelector(".paper-figure")).toBeNull();
    await key("Escape");
    expect(box().value).toBe("");
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(screen.getByLabelText<HTMLTextAreaElement>(FIELD.words).value).toBe(
      "Two similar works.",
    );
    expect(requests()).toBe(before);
  });

  it("leaves a found row open that a person opened, when it is cleared", async () => {
    await searchable();
    await typeIn("turnover");
    await press(row("SUB-001"));
    await press("Clear the search");
    expect(openCodes()).toEqual(["SUB-001"]);
    expect(list().flat()).toContain("EXP-002");
  });

  it("keeps a corrected one until the words are typed differently", async () => {
    await searchable();
    await typeIn("certified");
    await press(row("ELIG-002"));
    served.all = served.all.map((one) =>
      one.display_code === "ELIG-002"
        ? { ...one, requirement_text: "An audited turnover.", updated_at: "2026-12-21T06:20:00Z" }
        : one,
    );
    await comeBack();
    expect(list()).toEqual([["Who may bid", "ELIG-002"]]);
    // It says it no longer, and the line does not count it.
    expect(line()).toBe("0 of 65 say “certified”.");
    await typeIn("certifie");
    expect(heading("No requirement says “certifie”.")).toBeInTheDocument();
  });

  it("counts under each chip, and one with none stays", async () => {
    await searchable();
    expect(chips()).toEqual([
      "All 65",
      "Need a look 2",
      "Mandatory 64",
      "Optional 1",
      "Set aside 1",
    ]);
    await typeIn("turnover");
    expect(chips()).toEqual(["All 3", "Need a look 0", "Mandatory 2", "Optional 1", "Set aside 1"]);
  });
});

describe("under a chip", () => {
  it("names it, and goes to the full list with the words kept", async () => {
    await searchable();
    await press(/^Mandatory/);
    await typeIn("turnover");
    expect(line()).toBe("2 of 64 mandatory ones say “turnover”. See all 3");
    await press("See all 3");
    expect(box().value).toBe("turnover");
    expect(line()).toBe("3 of 65 say “turnover”.");
    expect(button(/^All/)).toHaveAttribute("aria-pressed", "true");
    // Not the box: on a phone its keyboard would cover what was found.
    expect(document.activeElement).toBe(heading("Who may bid"));
  });

  it("says that there is none here, and where there are some", async () => {
    await searchable();
    await press(/^Need a look/);
    await typeIn("turnover");
    expect(heading("None that need a look say “turnover”.")).toBeInTheDocument();
    expect(screen.getByText("Three in the full list do.")).toBeInTheDocument();
    expect(noButton("Jump to")).toBeNull();
    // Once on the page, under the heading and not in the line as well.
    await press("See all 3");
    expect(list()).toHaveLength(3);
  });
});

describe("nothing found", () => {
  it("is said in the list's place, with the way back", async () => {
    await searchable();
    await typeIn("annual revenue");
    expect(heading("No requirement says “annual revenue”.")).toBeInTheDocument();
    expect(document.querySelector(".requirement-list")).toBeNull();
    // Nowhere to go down to.
    await key("Enter");
    expect(document.activeElement).toBe(box());
    await press(within(document.querySelector<HTMLElement>(".reqs__none")!).getByRole("button"));
    expect(line()).toMatch(/^Words, a code like/);
    expect(document.activeElement).toBe(box());
  });
});

describe("the keys", () => {
  it.each(["Enter", "ArrowDown"])(
    "%s goes to the first found, and does not open it",
    async (which) => {
      await searchable();
      await typeIn("turnover");
      await key(which);
      expect(document.activeElement).toBe(row("ELIG-001"));
      // Held a little long, it is still going.
      const isLeft = fireEvent.keyDown(row("ELIG-001"), { key: "Enter", repeat: true });
      expect(isLeft).toBe(false);
      expect(fireEvent.keyDown(row("ELIG-001"), { key: "Enter" })).toBe(true);
      expect(isOpen("ELIG-001")).toBe(false);
    },
  );

  it("are left to a keyboard that is putting a letter together", async () => {
    await searchable();
    await typeIn("turnover");
    for (const which of ["Enter", "Escape"]) {
      fireEvent.keyDown(box(), { key: which, isComposing: true });
    }
    expect(box().value).toBe("turnover");
    expect(document.activeElement).toBe(box());
  });

  // Their hand is on the search, so no second press of it can reach the list.
  it.each([
    ["typing", () => typeIn("turnover certified")],
    ["Escape", () => key("Escape")],
    ["the cross", () => pressAtOnce(button("Clear the search"))],
  ])("%s leaves the list ready for the next press", async (_, does) => {
    await searchable();
    await typeIn("turnover");
    await wait(600);
    await does();
    await pressAtOnce(row("ELIG-002"));
    expect(isOpen("ELIG-002")).toBe(true);
  });

  it("the cross is no Tab stop, and has a name", async () => {
    await searchable();
    expect(noButton("Clear the search")).toBeNull();
    await typeIn("turnover");
    expect(button("Clear the search")).toHaveAttribute("tabindex", "-1");
  });
});

describe("what is read out", () => {
  it("is the line, a second after the last letter and once", async () => {
    await searchable();
    said.length = 0;
    await typeIn("turn");
    await wait(SAY_AFTER_MS - 100);
    await typeIn("turnover");
    await wait(SAY_AFTER_MS - 100);
    expect(said).toEqual([]);
    await wait(100);
    expect(said).toEqual(["3 of 65 say “turnover”."]);
    await key("Escape");
    await wait(5_000);
    expect(said.slice(1)).toEqual(["The search is cleared. 65 requirements."]);
  });
});

describe("a row that is being saved", () => {
  // The api answers when the test says so.
  function held() {
    let answer = () => {};
    api.patchRequirement.mockImplementation(
      (id, body) =>
        new Promise((done, refuse) => {
          answer = () => {
            try {
              done(change(id, body));
            } catch (error) {
              refuse(error as Error);
            }
          };
        }),
    );
    return async () => {
      await act(async () => answer());
      await settle();
    };
  }

  it("stays open whatever is typed, and nothing moves when the answer comes", async () => {
    await searchable();
    const answer = held();
    await press("It is right as it is");
    await typeIn("turnover");
    // The other that needs a look went, so the heading speaks of one.
    expect(list()[0]).toEqual(["Look at this one first", "EXP-002"]);
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(line()).toBe("3 of 65 say “turnover”.");
    await answer();
    // The next that needs a look does not open under their hands.
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(document.activeElement).toBe(box());
    // The next letter lets it go.
    await typeIn("turnove");
    expect(list().flat()).not.toContain("EXP-002");
  });

  it("stays too when it was not saved, with why", async () => {
    await searchable();
    api.patchRequirement.mockRejectedValue(new apiClient.ApiError(500, {}));
    await press("It is right as it is");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await typeIn("turnover");
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

describe("Jump to", () => {
  const lines = () => {
    const panel = button("Jump to").getAttribute("aria-controls");
    return panel === null
      ? null
      : within(document.getElementById(panel)!)
          .getAllByRole("button")
          .map((one) => one.textContent);
  };

  it("lists the sections as they are headed, and what is under the list", async () => {
    await searchable();
    expect(lines()).toBeNull();
    await press("Jump to");
    expect(lines()).toEqual([
      "Look at these first 2",
      "Who may bid 2",
      "The work itself 60",
      "How to send it 1",
      "Set aside 1",
      "Did TenderOS miss anything?",
    ]);
    await press("Who may bid 2");
    expect(lines()).toBeNull();
    expect(document.activeElement).toBe(heading("Who may bid"));
  });

  it("lists only what is found, and closes as typing starts", async () => {
    await searchable();
    await press("Jump to");
    await typeIn("turnover");
    expect(lines()).toBeNull();
    await press("Jump to");
    expect(lines()).toEqual([
      "Who may bid 2",
      "How to send it 1",
      "Set aside 1",
      "Did TenderOS miss anything?",
    ]);
  });

  it("has no line for the section where it is not on the page", async () => {
    served.gates = [decidedReview()];
    await searchable();
    await press("Jump to");
    expect(lines()).not.toContain("Did TenderOS miss anything?");
  });
});

describe("Did TenderOS miss anything?", () => {
  const section = () => screen.queryByRole("region", { name: "Did TenderOS miss anything?" });
  const TENDER = doc("tender.pdf", { page_count: 212 });

  it("is under the list while the review waits, for a short list too", async () => {
    served.docs = [TENDER];
    await show();
    expect(section()).toHaveTextContent("tender.pdf2 requirements");
    // Page 17 alone gave one.
    expect(section()).toHaveTextContent("No requirement came from p. 18 to 212.");
    expect(section()).toHaveTextContent("TenderOS reads the documents again.");
    expect(button("Open p. 18, tender.pdf")).toBeInTheDocument();
  });

  it("is not there, and its files are not read, once the review is decided", async () => {
    served.docs = [TENDER];
    served.gates = [decidedReview()];
    await show();
    expect(section()).toBeNull();
    expect(api.listDocuments).not.toHaveBeenCalled();
  });

  it("is there with nothing on the list: it says why", async () => {
    served.docs = [doc("tender.pdf", { extraction_state: "no_text" })];
    served.all = [];
    await show();
    expect(section()).toHaveTextContent("TenderOS found no text in this file");
  });

  it("says when the files could not be read, and reads them on a press", async () => {
    served.docs = [TENDER];
    api.listDocuments.mockRejectedValueOnce(new apiClient.ApiError(503, {}));
    await show();
    expect(within(section()!).getByRole("alert")).toHaveTextContent(
      "The bid's files could not be read.",
    );
    // Failed again: the button is still under their hand.
    api.listDocuments.mockRejectedValueOnce(new apiClient.ApiError(503, {}));
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(section()).toHaveTextContent("tender.pdf");
    expect(api.listDocuments).toHaveBeenCalledTimes(3);
    // The button has gone. Not the page's title: that is far above.
    expect(document.activeElement).toBe(heading("Did TenderOS miss anything?"));
  });

  it("reads the files again when the window comes back, and no more than once in 10 seconds", async () => {
    served.docs = [TENDER];
    await show();
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    await comeBack();
    await comeBack();
    expect(api.listDocuments).toHaveBeenCalledTimes(2);
  });

  it("reads them once where a file was replaced as well", async () => {
    served.docs = [TENDER];
    served.all = [
      requirement("ELIG-001"),
      requirement("ELIG-002", {
        needs_look: "source_changed",
        source_mark_reason: "replaced",
        source_marked_at: "2026-12-21T05:00:00Z",
      }),
    ];
    await show();
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["with a send-back left", {}, REVIEWING, /send the review back with a note/],
    [
      "with none left",
      {},
      run({ ...REVIEWING, send_back_count: 2, max_send_backs: 2 }),
      /This run has no send-back left\./,
    ],
    ["who may not decide", { can_decide: false }, REVIEWING, /tell Asha Rao or Vikram Menon\./],
  ])("speaks to a person %s", async (_who, gate, now, words) => {
    served.docs = [TENDER];
    served.gates = [openReview(gate)];
    served.bid = { ...served.bid, run: now };
    await show();
    expect(section()).toHaveTextContent(words);
  });
});

describe("on a wide window, the paper beside the list", () => {
  const beside = () => document.querySelector(".reqs__paper");
  const under = () => document.querySelector(".reqs__under")?.textContent ?? null;

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  it("goes with its row as that is not found, and is there again after a clear", async () => {
    await searchable();
    expect(beside()!.querySelector(".paper-figure")).not.toBeNull();
    await typeIn("turnover");
    expect(beside()).toBeNull();
    await key("Escape");
    expect(beside()!.querySelector(".paper-figure")).not.toBeNull();
  });

  it("has the pages that gave none under it, but not in a search or by an open form", async () => {
    await searchable();
    // Every one of them is from page 17.
    const words =
      "No requirement came from p. 18 to 212 of the tender. If one is there, TenderOS missed it. See where they all came from";
    expect(under()).toBe(words);
    await press("Correct it");
    expect(under()).toBeNull();
    await press("Leave it as it was");
    await typeIn("EXP-002");
    expect(beside()).not.toBeNull();
    expect(under()).toBeNull();
    await press("Clear the search");
    expect(under()).toBe(words);
    await press("See where they all came from");
    expect(document.activeElement).toBe(heading("Did TenderOS miss anything?"));
  });

  it("has nothing under it once the review is decided", async () => {
    served.gates = [decidedReview()];
    await searchable();
    expect(beside()).not.toBeNull();
    expect(under()).toBeNull();
  });
});

describe("the strip on the paper", () => {
  const strip = () => document.querySelector(".paper-figure .page-strip");

  it("marks each page of the file that gave one, and the one that is shown", async () => {
    served.all = [
      requirement("ELIG-001"),
      requirement("ELIG-002", { citations: [place({ chunk_id: "c2", page_num: 30 })] }),
    ];
    await show();
    expect(strip()!.querySelector(".page-strip__marks")).toHaveAttribute("d", "M16 17V7M29 17V7");
    expect(strip()!.querySelector(".page-strip__here")).toHaveAttribute("d", "M16 17V0");
    // It is a picture of what is said in words.
    expect(strip()).toHaveAttribute("aria-hidden", "true");
  });

  it("is not there while a run reads, nor for a file with no pages", async () => {
    served.bid = {
      ...served.bid,
      run: run({ status: "running", step: "extracting_requirements" }),
    };
    served.gates = [];
    await show();
    expect(document.querySelector(".paper-figure")).not.toBeNull();
    expect(strip()).toBeNull();
  });
});
