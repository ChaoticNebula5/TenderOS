import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { RequirementDetailResponse } from "../api/client";
import { run } from "../home/testBids";
import {
  actsOf,
  button,
  change,
  chips,
  comeBack,
  endPage,
  isOpen,
  join as joinThem,
  key,
  list,
  noButton,
  openCodes,
  press,
  pressAtOnce,
  row,
  rowItem,
  said,
  served,
  settle,
  show,
  split as splitIt,
  startPage,
  stateOf,
  type,
  wait,
} from "../requirements/testPage";
import {
  VIKRAM,
  decidedReview,
  looked,
  marked,
  needing,
  operation,
  otherReview,
  place,
  requirement,
  setAside,
} from "../requirements/testRequirements";

// "Split it" and "Join it" as a person meets them: what each form opens with,
// what stops it, what one press sends, and what the page looks like after. A
// join deletes a requirement, so every way it could go twice, or go wrong, is
// here. Every bid and person is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listGates: vi.fn(),
    listRequirements: vi.fn(),
    getRequirement: vi.fn(),
    patchRequirement: vi.fn(),
    splitRequirement: vi.fn(),
    mergeRequirements: vi.fn(),
    verifyRequirement: vi.fn(),
    checkCompliance: vi.fn(),
    listDocuments: vi.fn(),
    listActiveOperations: vi.fn(),
    getOperation: vi.fn(),
    listRolePermissions: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

const focused = () => document.activeElement;
const alerts = () => screen.queryAllByRole("alert").map((one) => one.textContent);
const noAnswer = () => new TypeError("Failed to fetch");
const READING = run({ status: "running", step: "extracting_requirements" });
const box = (label: string) => screen.getByLabelText<HTMLTextAreaElement>(label);
const noBox = (label: string) => screen.queryByLabelText(label);
const form = (name: string) => screen.queryByRole("group", { name });
const heading = () => screen.queryByRole("heading", { level: 3 })?.textContent ?? null;
const requests = () =>
  [api.getRequirement, api.splitRequirement, api.mergeRequirements, api.listRequirements].map(
    (one) => one.mock.calls.length,
  );
const forgetRequests = () => {
  for (const one of [
    api.getRequirement,
    api.splitRequirement,
    api.mergeRequirements,
    api.listRequirements,
  ]) {
    one.mockClear();
  }
};

beforeEach(() => {
  startPage();
  // jsdom has none, and it draws nothing. Where the page stands is
  // requirements-find.spec.ts's.
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(endPage);

const FIRST = "First part";
const SECOND = "Second part";
const THIRD = "Third part";

describe("the two buttons", () => {
  it("are on a row that needs no look, after the ones that were there", async () => {
    served.all = [requirement("ELIG-001"), looked("ELIG-002"), needing("EXP-002")];
    await show();
    expect(actsOf("EXP-002")).not.toContain("Split it");
    await press(row("ELIG-001"));
    expect(actsOf("ELIG-001")).toEqual([
      "Change it",
      "It is right as it is",
      "Split it",
      "Join it",
      "Set it aside",
    ]);
  });

  it("'Join it' is not there when there is none to join it with", async () => {
    served.all = [requirement("ELIG-001"), needing("EXP-002"), setAside("SUB-001")];
    await show();
    await press(row("ELIG-001"));
    expect(actsOf("ELIG-001")).toEqual([
      "Change it",
      "It is right as it is",
      "Split it",
      "Set it aside",
    ]);
  });

  it("are not there while its compliance is being checked, nor for who may only look", async () => {
    served.gates = [decidedReview(), otherReview("compliance_review")];
    served.bid = {
      ...served.bid,
      run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
    };
    await show();
    expect(actsOf("ELIG-001")).toContain("Split it");
    await press("Check its compliance");
    expect(actsOf("ELIG-001")).not.toContain("Split it");
    expect(actsOf("ELIG-001")).toContain("Change it");
  });

  it("are not there for a role that may not change them", async () => {
    await show({ role: "approver" });
    expect(noButton("Split it")).toBeNull();
    expect(noButton("Join it")).toBeNull();
  });
});

describe("splitting", () => {
  const WHOLE = "Give security of ₹96 lakh as a guarantee.";
  const open = async (more: Partial<RequirementDetailResponse> = {}) => {
    served.all = [
      requirement("ELIG-001"),
      requirement("ELIG-005", { requirement_text: WHOLE, ...more }),
      requirement("ELIG-006"),
    ];
    await show();
    await press(row("ELIG-005"));
    await press("Split it");
  };
  const cut = async () => {
    await type(FIRST, "Give security of ₹96 lakh.");
    await type(SECOND, " The security is a guarantee. ");
  };

  it("opens with all of the words twice, and focus in the first", async () => {
    await open();
    expect(heading()).toBe("Make two of it?");
    expect(form("Make two of it?")).toHaveTextContent("keeps the page it came from");
    expect([box(FIRST).value, box(SECOND).value]).toEqual([WHOLE, WHOLE]);
    expect(focused()).toBe(box(FIRST));
    expect(actsOf("ELIG-005")).toEqual([]);
    // The page it came from has no line under it while a form is open.
    expect(noButton("Take it away, the third part")).toBeNull();
  });

  it("sends one request, keeps the row open, and puts the new one right under it", async () => {
    await open();
    await cut();
    forgetRequests();
    await press("Split it");
    expect(api.splitRequirement).toHaveBeenCalledExactlyOnceWith("r-ELIG-005", {
      expected_text: WHOLE,
      new_items: [
        { requirement_text: "Give security of ₹96 lakh." },
        { requirement_text: "The security is a guarantee." },
      ],
    });
    // It was read as the row opened.
    expect(requests()).toEqual([0, 1, 0, 0]);
    expect(list()).toEqual([["Who may bid", "ELIG-001", "ELIG-005", "ELIG-007", "ELIG-006"]]);
    expect(openCodes()).toEqual(["ELIG-005"]);
    expect(focused()).toBe(row("ELIG-005"));
    expect(rowItem("ELIG-005")).toHaveTextContent(
      "Split by you today. The new part is ELIG-007, right under it.",
    );
    expect(stateOf("ELIG-007")).toBe("Mandatory");
    expect(said).toEqual(["Split in two. The new part is ELIG-007."]);
    expect(chips()[0]).toBe("All 4");

    // The answer had the new one, with its page.
    await press(row("ELIG-007"));
    expect(requests()).toEqual([0, 1, 0, 0]);
  });

  it("reads it again first when the last read is older than ten seconds", async () => {
    await open();
    await cut();
    forgetRequests();
    await wait(11_000);
    await press("Split it");
    expect(requests()).toEqual([1, 1, 0, 0]);
  });

  it("does not open the next one that needs a look", async () => {
    served.all = [requirement("ELIG-001"), needing("EXP-002")];
    await show();
    await press(row("ELIG-001"));
    await press("Split it");
    await cut();
    await press("Split it");
    expect(openCodes()).toEqual(["ELIG-001"]);
  });

  it("sends nothing while a part is empty, says all of it, or says what another does", async () => {
    await open();
    await press("Split it");
    const all = "This part still says all of it. Cut it down to its own part.";
    expect(screen.getAllByText(all)).toHaveLength(2);
    expect(focused()).toBe(box(FIRST));
    // What is wrong has moved the buttons, maybe under the second press.
    await pressAtOnce("Keep it as one");
    expect(heading()).toBe("Make two of it?");
    await type(FIRST, "Give security.");
    // Each goes as it is put right.
    expect(screen.getAllByText(all)).toHaveLength(1);
    await type(SECOND, "GIVE SECURITY");
    await press("Split it");
    expect(screen.getByText("This says the same as the first part.")).toBeInTheDocument();
    expect(focused()).toBe(box(SECOND));
    await type(SECOND, " ");
    expect(screen.getByText("Write what this part asks for.")).toBeInTheDocument();
    await press("Split it");
    expect(api.splitRequirement).not.toHaveBeenCalled();
  });

  it("adds parts up to five, and takes them away again", async () => {
    await open();
    await press("Add a part");
    expect(heading()).toBe("Make three of it?");
    expect(focused()).toBe(box(THIRD));
    expect(box(THIRD).value).toBe(WHOLE);
    // The hand is still where the button was.
    await pressAtOnce("Add a part");
    expect(noBox("Fourth part")).toBeNull();
    await press("Add a part");
    await press("Add a part");
    expect(heading()).toBe("Make five of it?");
    expect(noButton("Add a part")).toBeNull();
    await type(THIRD, "Third.");
    await press("Take it away, the fourth part");
    expect(focused()).toBe(box(THIRD));
    expect(box("Fourth part").value).toBe(WHOLE);
    await pressAtOnce("Take it away, the fourth part");
    expect(noBox("Fourth part")).not.toBeNull();
    await press("Take it away, the fourth part");
    await press("Take it away, the third part");
    expect(focused()).toBe(box(SECOND));
    expect(noButton(/^Take it away/)).toBeNull();
  });

  it("makes three, and says so", async () => {
    await open();
    await cut();
    await press("Add a part");
    await type(THIRD, "It is valid for 225 days.");
    await press("Split it");
    expect(said).toEqual(["Split in three. The new parts are ELIG-007 and ELIG-008."]);
    expect(list()[0]).toEqual([
      "Who may bid",
      "ELIG-001",
      "ELIG-005",
      "ELIG-007",
      "ELIG-008",
      "ELIG-006",
    ]);
  });

  it("says what becomes of the compliance answers", async () => {
    await open({ compliance_checked: true });
    expect(screen.getByText(/first part's compliance answer is asked again/)).toBeInTheDocument();
    // Compliance has not been checked on this run.
    expect(screen.queryByText(/other part has no compliance answer/)).toBeNull();
  });

  it("says that a new one needs a look, and counts it at once", async () => {
    await open();
    await cut();
    api.splitRequirement.mockImplementationOnce(async (id, body) => {
      const [first, part] = splitIt(id, body);
      return [first, marked(part.display_code, { requirement_text: part.requirement_text })];
    });
    await press("Split it");
    expect(said).toEqual([
      "Split in two. The new part is ELIG-007. ELIG-007 needs a look: its file was replaced.",
    ]);
    expect(document.getElementById("requirement-r-ELIG-007")).toHaveTextContent(/Look again$/);
    expect(chips()).toContain("Look again 1");
    expect(openCodes()).toEqual(["ELIG-005"]);
  });

  it("stays on the page under a chip it does not match", async () => {
    served.all = [
      requirement("ELIG-001", { mandatory: false }),
      requirement("ELIG-002", { requirement_text: WHOLE }),
    ];
    await show();
    await press(/^Mandatory/);
    await press("Split it");
    await cut();
    api.splitRequirement.mockImplementationOnce(async (id, body) => {
      const [first, part] = splitIt(id, body);
      return [first, { ...part, mandatory: false }];
    });
    await press("Split it");
    expect(list()).toEqual([["Who may bid", "ELIG-002", "ELIG-003"]]);
  });

  it("a double click opens the form and sends nothing, nor sends twice", async () => {
    await open();
    await cut();
    await press("Keep it as one");
    // The row's buttons are back, and the rows under it have moved up.
    await pressAtOnce("Set it aside");
    await pressAtOnce(row("ELIG-006"));
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(openCodes()).toEqual(["ELIG-005"]);
    await wait(600);
    await pressAtOnce("Split it");
    await pressAtOnce("Split it");
    expect(alerts()).toEqual([]);
    expect(screen.queryByText(/still says all of it/)).toBeNull();
    await wait(600);
    await cut();
    await press("Split it");
    // What stands there now is not what they pressed.
    await pressAtOnce("Set it aside");
    await pressAtOnce(row("ELIG-007"));
    expect(api.splitRequirement).toHaveBeenCalledOnce();
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(openCodes()).toEqual(["ELIG-005"]);
  });

  it("Escape closes it while nothing was changed, and does nothing after", async () => {
    await open();
    await key("Escape");
    expect(heading()).toBeNull();
    expect(focused()).toBe(button("Split it"));
    await press("Split it");
    await type(FIRST, "Give security.");
    await key("Escape");
    expect(heading()).toBe("Make two of it?");
  });

  it("keeps the parts while another row is open, and says they are not saved", async () => {
    await open();
    await type(FIRST, "Give security.");
    await press(row("ELIG-001"));
    expect(stateOf("ELIG-005")).toBe("Not saved");
    await press(row("ELIG-005"));
    expect(box(FIRST).value).toBe("Give security.");
    // Untouched, it closes.
    await press("Keep it as one");
    await press("Split it");
    await press(row("ELIG-001"));
    await press(row("ELIG-005"));
    expect(heading()).toBeNull();
  });

  describe("when it does not go through", () => {
    it("a colleague's words are shown, and mine go over them or are begun again", async () => {
      await open();
      await cut();
      await wait(11_000);
      change("r-ELIG-005", { requirement_text: "Their words." }, VIKRAM);
      await press("Split it");
      expect(api.splitRequirement).not.toHaveBeenCalled();
      const theirs = screen.getByRole("group", {
        name: "Vikram Menon changed this while you were writing.",
      });
      expect(focused()).toBe(theirs);
      expect(theirs).toHaveTextContent("Their words.");
      expect(box(FIRST).value).toBe("Give security of ₹96 lakh.");
      await pressAtOnce("Keep my parts and split");
      expect(api.splitRequirement).not.toHaveBeenCalled();
      await press("Keep my parts and split");
      expect(api.splitRequirement.mock.calls[0][1].expected_text).toBe("Their words.");
      expect(said).toEqual(["Split in two. The new part is ELIG-007."]);
    });

    it("begun again, both boxes have their words", async () => {
      await open();
      await cut();
      change("r-ELIG-005", { requirement_text: "Their words." }, VIKRAM);
      await comeBack();
      await press("Split it");
      await press("Start again from theirs");
      expect([box(FIRST).value, box(SECOND).value]).toEqual(["Their words.", "Their words."]);
      expect(focused()).toBe(box(FIRST));
      expect(button("Split it")).toBeInTheDocument();
    });

    it("who set it aside leaves the parts in sight, and they come back with it", async () => {
      await open();
      await cut();
      change("r-ELIG-005", { action: "reject" }, VIKRAM);
      await press("Split it");
      expect(alerts()).toEqual(["Vikram Menon set this one aside while you were writing."]);
      expect(rowItem("ELIG-005")).toHaveTextContent(
        "What you wrote is not saved: First part: Give security of ₹96 lakh. " +
          "Second part: The security is a guarantee.",
      );
      await press("Bring it back");
      expect(box(FIRST).value).toBe("Give security of ₹96 lakh.");
    });

    it("no answer: it was split all the same", async () => {
      await open();
      await cut();
      api.splitRequirement.mockImplementationOnce(async (id, body) => {
        splitIt(id, body);
        throw noAnswer();
      });
      forgetRequests();
      await press("Split it");
      expect(requests()).toEqual([1, 1, 0, 1]);
      expect(said).toEqual(["Split in two. The new part is ELIG-007."]);
      expect(list()[0]).toEqual(["Who may bid", "ELIG-001", "ELIG-005", "ELIG-007", "ELIG-006"]);
    });

    it("no answer: it was not, and nothing goes again without a press", async () => {
      await open();
      await cut();
      api.splitRequirement.mockRejectedValueOnce(noAnswer());
      await press("Split it");
      expect(alerts()).toEqual(["TenderOS did not answer, and nothing was split. Try again."]);
      expect(api.splitRequirement).toHaveBeenCalledOnce();
      expect(box(FIRST).value).toBe("Give security of ₹96 lakh.");
      // The second press of a double click on a refusal that came at once.
      await pressAtOnce("Split it");
      expect(api.splitRequirement).toHaveBeenCalledOnce();
      await press("Split it");
      expect(api.splitRequirement).toHaveBeenCalledTimes(2);
      expect(alerts()).toEqual([]);
    });

    it("nobody can say: 'Check again' only reads", async () => {
      await open();
      await cut();
      api.splitRequirement.mockRejectedValueOnce(noAnswer());
      api.listRequirements.mockRejectedValueOnce(noAnswer());
      await press("Split it");
      expect(alerts()).toEqual(["It is not known whether it was split."]);
      await press("Check again");
      expect(alerts()).toEqual(["TenderOS did not answer, and nothing was split. Try again."]);
      expect(api.splitRequirement).toHaveBeenCalledOnce();
    });

    it("the requirement has gone: its parts are still this person's", async () => {
      await open();
      await cut();
      served.all = served.all.filter(({ display_code }) => display_code !== "ELIG-005");
      await press("Split it");
      expect(screen.getByText(/ELIG-005 is not on the bid any more/)).toHaveTextContent(
        /What you wrote is not saved: First part: Give security/,
      );
    });
  });

  it("waits while a run reads the tender, and the words stay", async () => {
    await open();
    await cut();
    served.bid = { ...served.bid, run: READING };
    served.gates = [];
    await comeBack();
    expect(screen.getByRole("status")).toHaveTextContent(
      "TenderOS has started reading the tender. You can split this when it is done.",
    );
    expect(noButton("Split it")).toBeNull();
    expect(box(FIRST).value).toBe("Give security of ₹96 lakh.");
    expect(button("Keep it as one")).toBeInTheDocument();
  });
});

describe("joining", () => {
  const WORDS = "What the one requirement says";
  const choice = (code: string) => screen.getByRole("radio", { name: new RegExp(`${code}$`) });
  const choices = () =>
    within(screen.getByRole("radiogroup"))
      .getAllByRole("radio")
      .map((one) => /[A-Z]+-\d+$/.exec(one.closest("label")!.textContent!)![0]);
  const open = async (all?: RequirementDetailResponse[]) => {
    served.all = all ?? [
      requirement("ELIG-002", { requirement_text: "Turnover of ₹48 crore." }),
      requirement("ELIG-008", { requirement_text: "A positive net worth." }),
      requirement("ELIG-009", { requirement_text: "Not debarred." }),
    ];
    await show();
    await press("Join it");
  };

  it("opens with none chosen, focus on the first, and nothing said of a join yet", async () => {
    await open();
    expect(heading()).toBe("Join it with which one?");
    expect(choices()).toEqual(["ELIG-008", "ELIG-009"]);
    expect(screen.getAllByRole("radio").every((one) => !(one as HTMLInputElement).checked)).toBe(
      true,
    );
    expect(focused()).toBe(choice("ELIG-008"));
    expect(noBox(WORDS)).toBeNull();
    expect(screen.queryByText(/This cannot be undone/)).toBeNull();
    expect(choice("ELIG-008").closest("label")).toHaveTextContent(
      "A positive net worth. p. 17 · ELIG-008",
    );
  });

  it("'Join them' with none chosen says so, and sends nothing", async () => {
    await open();
    forgetRequests();
    await press("Join them");
    expect(alerts()).toEqual(["Choose the one to join it with."]);
    expect(focused()).toBe(choice("ELIG-008"));
    expect(requests()).toEqual([0, 0, 0, 0]);
    // What it says has moved the choices, maybe under the second press.
    await pressAtOnce(choice("ELIG-009"));
    expect(choice("ELIG-009")).not.toBeChecked();
    expect(alerts()).toEqual(["Choose the one to join it with."]);
    await press(choice("ELIG-008"));
    expect(alerts()).toEqual([]);
  });

  it("the choice brings both sentences, and says which one is deleted", async () => {
    await open();
    await press(choice("ELIG-008"));
    expect(box(WORDS).value).toBe("Turnover of ₹48 crore. A positive net worth.");
    expect(screen.getByText(/This cannot be undone/).closest("p")).toHaveTextContent(
      "This cannot be undone. ELIG-008 is deleted. ELIG-002 stays, and shows where both came from.",
    );
    // The words follow the choice until somebody writes.
    await press(choice("ELIG-009"));
    expect(box(WORDS).value).toBe("Turnover of ₹48 crore. Not debarred.");
    await type(WORDS, "Mine.");
    await press(choice("ELIG-008"));
    expect(box(WORDS).value).toBe("Mine.");
    expect(screen.getByText("The words are still the ones you wrote.")).toBeInTheDocument();
    await press("Start from these two");
    expect(box(WORDS).value).toBe("Turnover of ₹48 crore. A positive net worth.");
    expect(screen.queryByText("The words are still the ones you wrote.")).toBeNull();
    expect(focused()).toBe(box(WORDS));
  });

  it("'Start from these two' goes, and 'Join them' takes no press that was meant for it", async () => {
    await open();
    await press(choice("ELIG-009"));
    await type(WORDS, "Mine.");
    await press(choice("ELIG-008"));
    await press("Start from these two");
    forgetRequests();
    await pressAtOnce("Join them");
    expect(requests()).toEqual([0, 0, 0, 0]);
    await press("Join them");
    expect(requests()).toEqual([2, 0, 1, 0]);
  });

  it("reads both again, sends one, and the other is gone from everywhere", async () => {
    await open(
      [
        requirement("ELIG-002", { mandatory: false }),
        requirement("LEGAL-001", { citations: [place()] }),
        needing("EXP-002"),
      ].slice(0, 2),
    );
    await press(choice("LEGAL-001"));
    expect(
      screen.getByText("It is mandatory, because LEGAL-001 is. It stays in Who may bid."),
    ).toBeInTheDocument();
    await type(WORDS, " Both in one. ");
    forgetRequests();
    await press("Join them");
    expect(requests()).toEqual([2, 0, 1, 0]);
    expect(api.mergeRequirements).toHaveBeenCalledExactlyOnceWith({
      requirement_ids: ["r-ELIG-002", "r-LEGAL-001"],
      merged_text: "Both in one.",
      category: "eligibility",
      mandatory: true,
    });
    expect(list()).toEqual([["Who may bid", "ELIG-002"]]);
    expect(chips()[0]).toBe("All 1");
    expect(openCodes()).toEqual(["ELIG-002"]);
    expect(focused()).toBe(row("ELIG-002"));
    expect(rowItem("ELIG-002")).toHaveTextContent(
      "Joined by you today. LEGAL-001 is part of it now.",
    );
    expect(said).toEqual(["Joined. LEGAL-001 is part of ELIG-002 now."]);
  });

  it("is sent once, however often it is pressed", async () => {
    await open();
    // The first press opens the form, and the second lands in it.
    await press(choice("ELIG-008"));
    let answer: () => void = () => {};
    api.mergeRequirements.mockImplementationOnce(
      (body) =>
        new Promise((resolve) => {
          answer = () => resolve(joinThem(body));
        }),
    );
    // Two before the page is drawn again, and one after.
    await wait(600);
    await act(async () => {
      const send = button("Join them");
      fireEvent.click(send);
      fireEvent.click(send);
    });
    await settle();
    await pressAtOnce("Joining...");
    expect(api.mergeRequirements).toHaveBeenCalledOnce();
    await act(async () => answer());
    await settle();
    // The buttons of the row are where the form's were.
    await pressAtOnce("Set it aside");
    await pressAtOnce(row("ELIG-009"));
    expect(api.mergeRequirements).toHaveBeenCalledOnce();
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(openCodes()).toEqual(["ELIG-002"]);
  });

  it("a double click on 'Join it' chooses nothing and says nothing", async () => {
    served.all = [requirement("ELIG-002"), requirement("ELIG-008")];
    await show();
    await press("Join it");
    await pressAtOnce("Join them");
    await pressAtOnce("Keep them apart");
    expect(alerts()).toEqual([]);
    expect(heading()).toBe("Join it with which one?");
  });

  it("does not send empty words", async () => {
    await open();
    await press(choice("ELIG-008"));
    await type(WORDS, "  ");
    forgetRequests();
    await press("Join them");
    expect(screen.getByText("Write what the one requirement says.")).toBeInTheDocument();
    expect(focused()).toBe(box(WORDS));
    expect(requests()).toEqual([0, 0, 0, 0]);
  });

  it("offers none that needs a look, is set aside, or has words that are not saved", async () => {
    served.all = [
      requirement("ELIG-002"),
      requirement("ELIG-003"),
      requirement("ELIG-004"),
      needing("ELIG-005"),
      marked("ELIG-006"),
      setAside("ELIG-007"),
    ];
    await show();
    await press(row("ELIG-003"));
    await press("Change it");
    await type("What you have to meet", "Mine.");
    await press(row("ELIG-002"));
    await press("Join it");
    expect(choices()).toEqual(["ELIG-004"]);
  });

  it("finds another over the whole bid, and Enter there sends nothing", async () => {
    await open([
      ...["001", "002", "003", "004", "005", "006", "007"].map((number) =>
        requirement(`TECH-${number}`),
      ),
      requirement("LEGAL-001", { requirement_text: "What the law asks.", citations: [] }),
    ]);
    expect(choices()).toHaveLength(5);
    expect(choices()).not.toContain("LEGAL-001");
    await type("Find another", "asks");
    expect(screen.getByText("2 more match. Type more to see them.")).toBeInTheDocument();
    await type("Find another", "law");
    expect(choices()).toEqual(["LEGAL-001"]);
    await press(choice("LEGAL-001"));
    // The chosen one stays over what is found, and as another is chosen no line
    // moves. It goes with the next letter.
    await type("Find another", "TECH-007");
    expect(choices()).toEqual(["LEGAL-001", "TECH-007"]);
    await press(choice("TECH-007"));
    expect(choices()).toEqual(["LEGAL-001", "TECH-007"]);
    await type("Find another", "nowhere");
    expect(choices()).toEqual(["TECH-007"]);
    forgetRequests();
    act(() => screen.getByLabelText("Find another").focus());
    await key("Enter");
    expect(requests()).toEqual([0, 0, 0, 0]);
    // Escape clears the box first, and closes the form after.
    await key("Escape");
    expect(screen.getByLabelText("Find another")).toHaveValue("");
    expect(heading()).toBe("Join it with which one?");
    await key("Escape");
    expect(heading()).toBeNull();
  });

  it("'Find another' is not there when all are shown", async () => {
    await open();
    expect(noBox("Find another")).toBeNull();
  });

  it("a choice alone is not kept as unsaved words, and written words are", async () => {
    await open();
    await press(choice("ELIG-008"));
    await press(row("ELIG-009"));
    expect(stateOf("ELIG-002")).toBe("Mandatory");
    await press(row("ELIG-002"));
    await press("Join it");
    await press(choice("ELIG-008"));
    await type(WORDS, "Mine.");
    await press(row("ELIG-009"));
    expect(stateOf("ELIG-002")).toBe("Not saved");
  });

  describe("when it does not go through", () => {
    const ready = async (words: string | null = "Mine.") => {
      await open();
      await press(choice("ELIG-008"));
      if (words !== null) await type(WORDS, words);
    };

    it("the other was changed: its words are in the list, and it takes a press more", async () => {
      await ready();
      change("r-ELIG-008", { requirement_text: "Their words." }, VIKRAM);
      await press("Join them");
      expect(api.mergeRequirements).not.toHaveBeenCalled();
      expect(alerts()).toEqual([
        "Vikram Menon changed ELIG-008 while you were writing. Read it again before you join them.",
      ]);
      expect(choice("ELIG-008").closest("label")).toHaveTextContent("Their words.");
      expect(box(WORDS).value).toBe("Mine.");
      await pressAtOnce("Join them");
      expect(api.mergeRequirements).not.toHaveBeenCalled();
      await press("Join them");
      expect(api.mergeRequirements).toHaveBeenCalledOnce();
    });

    it.each(["Sathish Kumar", "Nithish Rao"])("it was changed by %s", async (name) => {
      await ready();
      change("r-ELIG-008", { requirement_text: "Their words." }, { id: "u-x", name });
      await press("Join them");
      expect(alerts()).toEqual([
        `${name} changed ELIG-008 while you were writing. Read it again before you join them.`,
      ]);
    });

    it.each([
      ["set aside", () => change("r-ELIG-008", { action: "reject" }, VIKRAM), "is set aside now."],
      [
        "marked",
        () => {
          served.all = served.all.map((one) =>
            one.display_code === "ELIG-008" ? marked("ELIG-008") : one,
          );
        },
        "needs a look now. Settle that first, or choose another.",
      ],
      [
        "gone",
        () => {
          served.all = served.all.filter(({ display_code }) => display_code !== "ELIG-008");
        },
        "is not on the bid any more.",
      ],
    ])(
      "the other is %s: none is chosen then, and the words stay",
      async (_what, happens, words) => {
        await ready();
        happens();
        await press("Join them");
        expect(api.mergeRequirements).not.toHaveBeenCalled();
        expect(alerts()[0]).toContain(`ELIG-008 ${words}`);
        expect(choices()).toEqual(["ELIG-009"]);
        expect((choice("ELIG-009") as HTMLInputElement).checked).toBe(false);
        expect(box(WORDS).value).toBe("Mine.");
        expect(screen.queryByText(/This cannot be undone/)).toBeNull();
      },
    );

    it("the page hears of it before the press as well", async () => {
      await ready();
      change("r-ELIG-008", { action: "reject" }, VIKRAM);
      await comeBack();
      expect(alerts()).toEqual(["ELIG-008 is set aside now. Choose another."]);
      expect(box(WORDS).value).toBe("Mine.");
    });

    it("the open one was changed: theirs is shown, and mine go over it", async () => {
      await ready();
      change("r-ELIG-002", { requirement_text: "Their words." }, VIKRAM);
      await press("Join them");
      expect(
        screen.getByRole("group", { name: "Vikram Menon changed this while you were writing." }),
      ).toHaveTextContent("Their words.");
      await press("Keep my words and join");
      expect(api.mergeRequirements).toHaveBeenCalledOnce();
      expect(served.all[0].requirement_text).toBe("Mine.");
    });

    it("the open one was changed and nothing was written: the words follow theirs", async () => {
      await ready(null);
      change("r-ELIG-002", { requirement_text: "Their words." }, VIKRAM);
      await press("Join them");
      expect(box(WORDS).value).toBe("Their words. A positive net worth.");
      await press("Join them");
      expect(served.all[0].requirement_text).toBe("Their words. A positive net worth.");
    });

    it("begun again, the box has both sentences as they are now", async () => {
      await ready();
      change("r-ELIG-002", { requirement_text: "Their words." }, VIKRAM);
      await press("Join them");
      await press("Start again from theirs");
      expect(box(WORDS).value).toBe("Their words. A positive net worth.");
      expect(focused()).toBe(box(WORDS));
    });

    it("their compliance answers differ: both are said, with the way there", async () => {
      await ready();
      api.mergeRequirements.mockRejectedValueOnce(
        new ApiError(409, {
          error: {
            code: "MERGE_COMPLIANCE_CONFLICT",
            message: "These requirements have different compliance decisions.",
            details: {
              "ELIG-002": "fully_compliant, decided by reviewer, approved",
              "ELIG-008": "non_compliant, decided by analysis, not approved",
            },
          },
        }),
      );
      await press("Join them");
      expect(alerts()).toEqual([
        "Their compliance answers differ, so they cannot be joined yet. ELIG-002: Met, confirmed. " +
          "ELIG-008: Not met, not confirmed yet. Make them the same on the Compliance page first.",
      ]);
      expect(screen.getByRole("link", { name: "Go to compliance" })).toHaveAttribute(
        "href",
        "/tenders/b1/compliance",
      );
      expect(box(WORDS).value).toBe("Mine.");
    });

    it("no answer: they were joined all the same", async () => {
      await ready();
      api.mergeRequirements.mockImplementationOnce(async (body) => {
        joinThem(body);
        throw noAnswer();
      });
      forgetRequests();
      await press("Join them");
      expect(requests()).toEqual([4, 0, 1, 0]);
      expect(said).toEqual(["Joined. ELIG-008 is part of ELIG-002 now."]);
      expect(list()).toEqual([["Who may bid", "ELIG-002", "ELIG-009"]]);
    });

    it("no answer: they are still two, and it goes again only on a press", async () => {
      await ready();
      api.mergeRequirements.mockRejectedValueOnce(noAnswer());
      await press("Join them");
      expect(alerts()).toEqual(["TenderOS did not answer, and they are still two. Try again."]);
      await pressAtOnce("Join them");
      expect(api.mergeRequirements).toHaveBeenCalledOnce();
      await press("Join them");
      expect(api.mergeRequirements).toHaveBeenCalledTimes(2);
    });

    it("nobody can say: 'Check again' reads, also after the page has heard it itself", async () => {
      await ready();
      api.mergeRequirements.mockImplementationOnce(async (body) => {
        joinThem(body);
        api.getRequirement.mockRejectedValueOnce(noAnswer());
        throw noAnswer();
      });
      await press("Join them");
      expect(alerts()).toEqual(["It is not known whether they were joined."]);
      await wait(11_000);
      await comeBack();
      expect(alerts()).toEqual(["It is not known whether they were joined."]);
      await press("Check again");
      expect(api.mergeRequirements).toHaveBeenCalledOnce();
      expect(said).toEqual(["Joined. ELIG-008 is part of ELIG-002 now."]);
    });

    it("the other has gone and the first says something else: the words are kept", async () => {
      await ready(null);
      api.mergeRequirements.mockImplementationOnce(async (body) => {
        joinThem({ ...body, merged_text: "A colleague's join." }, VIKRAM);
        throw noAnswer();
      });
      await press("Join them");
      expect(alerts()).toEqual([
        "ELIG-008 is not on the bid any more, and ELIG-002 says something else now.",
      ]);
      expect(box(WORDS).value).toBe("Turnover of ₹48 crore. A positive net worth.");
      expect(row("ELIG-002")).toHaveTextContent("A colleague's join.");
    });

    // The box has the first one's own words then, and they prove nothing.
    describe("when both say the same", () => {
      const SAME = "Turnover of ₹48 crore.";
      const readySame = async () => {
        await open([
          requirement("ELIG-002", { requirement_text: SAME }),
          requirement("ELIG-008", { requirement_text: "TURNOVER of ₹48 crore" }),
          requirement("ELIG-009"),
        ]);
        await press(choice("ELIG-008"));
        expect(box(WORDS).value).toBe(SAME);
      };
      const joinedElsewhere = () =>
        joinThem(
          {
            requirement_ids: ["r-ELIG-009", "r-ELIG-008"],
            merged_text: "Theirs.",
            category: "eligibility",
            mandatory: true,
          },
          VIKRAM,
        );
      const nothingJoined = () => {
        expect(alerts()).toEqual(["ELIG-008 is not on the bid any more. Choose another."]);
        expect(said).toEqual([]);
        expect(rowItem("ELIG-002")).not.toHaveTextContent("part of it now");
        expect(heading()).toBe("Join it with which one?");
      };

      it("a colleague joined the other into a third: nothing is sent, nor said to be joined", async () => {
        await readySame();
        joinedElsewhere();
        await press("Join them");
        expect(api.mergeRequirements).not.toHaveBeenCalled();
        nothingJoined();
      });

      it("the same while an answer was lost", async () => {
        await readySame();
        api.mergeRequirements.mockImplementationOnce(async () => {
          joinedElsewhere();
          throw noAnswer();
        });
        await press("Join them");
        nothingJoined();
      });

      it("the same found by 'Check again'", async () => {
        await readySame();
        api.mergeRequirements.mockImplementationOnce(async () => {
          joinedElsewhere();
          api.getRequirement.mockRejectedValueOnce(noAnswer());
          throw noAnswer();
        });
        await press("Join them");
        await press("Check again");
        expect(api.mergeRequirements).toHaveBeenCalledOnce();
        nothingJoined();
      });

      it("this person's own join is known, though its answer was lost", async () => {
        await readySame();
        api.mergeRequirements.mockImplementationOnce(async (body) => {
          joinThem(body);
          throw noAnswer();
        });
        await press("Join them");
        expect(alerts()).toEqual([]);
        expect(said).toEqual(["Joined. ELIG-008 is part of ELIG-002 now."]);
        expect(row("ELIG-002")).toHaveTextContent(SAME);
      });
    });
  });

  it("a colleague joins it away under the form: the words are still this person's", async () => {
    await open();
    await press(choice("ELIG-008"));
    await type(WORDS, "Mine.");
    joinThem(
      {
        requirement_ids: ["r-ELIG-009", "r-ELIG-002"],
        merged_text: "Theirs.",
        category: "eligibility",
        mandatory: true,
      },
      VIKRAM,
    );
    await comeBack();
    expect(screen.getByText(/ELIG-002 is not on the bid any more/)).toHaveTextContent(
      "What you wrote is not saved: Mine.",
    );
  });

  it("waits while a run reads the tender, and the words stay", async () => {
    await open();
    await press(choice("ELIG-008"));
    await type(WORDS, "Mine.");
    served.bid = { ...served.bid, run: READING };
    served.gates = [];
    await comeBack();
    expect(screen.getByRole("status")).toHaveTextContent("You can join them when it is done.");
    expect(noButton("Join them")).toBeNull();
    expect(box(WORDS).value).toBe("Mine.");
    expect(isOpen("ELIG-002")).toBe(true);
  });

  it("a check that is running on the other keeps it from being joined", async () => {
    served.operations = [operation("r-ELIG-008", { status: "running" })];
    served.all = [requirement("ELIG-002"), requirement("ELIG-008"), requirement("ELIG-009")];
    await show();
    await press("Join it");
    expect(choices()).toEqual(["ELIG-009"]);
  });
});

// The next row comes up under the hand then, and the second press of a double
// click would open it. That it does come there is requirements-page.spec.ts's.
describe("as a form gets shorter, the next row takes no press for half a second", () => {
  const splitting = async () => {
    await press("Split it");
    await press("Add a part");
    await type(FIRST, "One.");
    await type(SECOND, "Two.");
    await type(THIRD, "Three.");
  };
  const joining = async () => {
    await press("Join it");
    await press(screen.getByRole("radio", { name: /ELIG-008$/ }));
    await type("What the one requirement says", "Mine.");
  };
  const theirs = async () => {
    change("r-ELIG-002", { requirement_text: "Their words." }, VIKRAM);
    await comeBack();
  };
  const never = () => new Promise<never>(() => {});

  it.each<[string, () => Promise<void>]>([
    [
      "a part is taken away",
      async () => {
        await splitting();
        await press("Take it away, the third part");
      },
    ],
    [
      "the one that was chosen has gone",
      async () => {
        await joining();
        served.all = served.all.filter(({ display_code }) => display_code !== "ELIG-008");
        await press("Join them");
      },
    ],
    [
      "the box starts from these two",
      async () => {
        await joining();
        await press(screen.getByRole("radio", { name: /ELIG-009$/ }));
        await press("Start from these two");
      },
    ],
    [
      "a colleague's words are shown",
      async () => {
        await splitting();
        await theirs();
        await press("Split it");
      },
    ],
    [
      "the parts are begun again from theirs",
      async () => {
        await splitting();
        await theirs();
        await press("Split it");
        await press("Start again from theirs");
      },
    ],
    [
      "mine go over theirs, before there is an answer",
      async () => {
        await splitting();
        await theirs();
        await press("Split it");
        api.splitRequirement.mockImplementationOnce(never);
        await press("Keep my parts and split");
      },
    ],
    [
      "a second try takes away why the first failed",
      async () => {
        await splitting();
        api.splitRequirement.mockRejectedValueOnce(noAnswer());
        await press("Split it");
        api.splitRequirement.mockImplementationOnce(never);
        await press("Split it");
      },
    ],
    [
      "nobody can say whether it was split",
      async () => {
        await splitting();
        api.splitRequirement.mockRejectedValueOnce(noAnswer());
        api.listRequirements.mockRejectedValueOnce(noAnswer());
        await press("Split it");
      },
    ],
    [
      "nobody can say whether they were joined",
      async () => {
        await joining();
        api.mergeRequirements.mockImplementationOnce(async () => {
          api.getRequirement.mockRejectedValueOnce(noAnswer());
          throw noAnswer();
        });
        await press("Join them");
      },
    ],
  ])("%s", async (_what, happens) => {
    served.all = [
      requirement("ELIG-002"),
      requirement("ELIG-008"),
      requirement("ELIG-009"),
      requirement("ELIG-010"),
    ];
    await show();
    await happens();
    await pressAtOnce(row("ELIG-010"));
    expect(openCodes()).toEqual(["ELIG-002"]);
    await press(row("ELIG-010"));
    expect(openCodes()).toEqual(["ELIG-010"]);
  });
});
