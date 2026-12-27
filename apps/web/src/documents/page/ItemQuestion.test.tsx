import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../../api/client";
import { ApiError } from "../../api/client";
import type { DocumentResponse, SubmissionItemResponse } from "../../api/client";
import { bid, outcome } from "../../home/testBids";
import { doc, inHand, item, location, ours, replacedBy, requirement } from "./testDocs";
import {
  aFile,
  button,
  choose,
  endPage,
  escape,
  inputIn,
  noButton,
  paperOf,
  papers,
  press,
  questions,
  rowOf,
  rows,
  said,
  section,
  sent,
  served,
  settle,
  show,
  startPage,
  stateOf,
  title,
  wait,
} from "./testPage";

// What the tender asks for, on the real page: who may tick, "Which file is
// it?", what each answer sends, going through them, and a file added in the
// question. The words of every state are itemWords.test.ts's.

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listDocuments: vi.fn(),
    listSubmissionItems: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listRequirements: vi.fn(),
    listRolePermissions: vi.fn(),
    setDocumentKind: vi.fn(),
    answerSubmissionItem: vi.fn(),
    fetchDocumentFile: vi.fn(),
    openTabForFile: vi.fn(),
    presentDocumentFile: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

const LIST = "What this tender asks you to send";
const refusal = (status: number, code: string) =>
  new ApiError(status, { error: { code, message: "Refused." } });
const focused = () => document.activeElement;
const radio = (name: string | RegExp) => screen.getByRole("radio", { name });
const radios = () => screen.getAllByRole("radio").map((one) => one.closest("label")!.textContent);
const PAPER = "No file here: it goes in on paper";
const comeBack = async () => {
  await wait(10_000);
  window.dispatchEvent(new Event("focus"));
  await settle();
};

beforeEach(() => {
  startPage();
  // The api keeps what it is told, as the real one does.
  api.answerSubmissionItem.mockImplementation(async (id, answer) => {
    const was = served.items.find((one) => one.id === id)!;
    const now: SubmissionItemResponse = {
      ...was,
      status: answer.status,
      matched_document_id: answer.status === "present" ? answer.matched_document_id : null,
    };
    served.items = served.items.map((one) => (one.id === id ? now : one));
    return now;
  });
});
afterEach(endPage);

describe("the list", () => {
  it("has a button for a person who may tick, and the same words for one who may not", async () => {
    served.items = [item("Form A"), inHand("Form B", null)];
    const { unmount } = await show();
    expect(button("We have it: Form A")).toBeInTheDocument();
    expect(button("Change: Form B")).toBeInTheDocument();
    const words = section(LIST).querySelector("ul")!.textContent;
    unmount();
    for (const role of ["commercial_reviewer", "talent_reviewer"]) {
      const view = await show({ role });
      expect(noButton(/Form [AB]/)).toBeNull();
      expect(section(LIST).querySelector("ul")!.textContent).toBe(
        words!.replace("We have it", "").replace("Change", ""),
      );
      view.unmount();
    }
  });

  it("opens the tender where it asks, and says which file that is", async () => {
    served.items = [item("Form A", { location: location() })];
    api.fetchDocumentFile.mockResolvedValue({ blob: new Blob(), viewable: true } as never);
    await show();
    await press("asked for on p. 14, in rfp.pdf");
    expect(api.fetchDocumentFile).toHaveBeenCalledWith("id-rfp.pdf");
    expect(api.presentDocumentFile).toHaveBeenCalledWith(expect.anything(), 14, undefined);
  });

  it("names a file this person cannot open, and gives no way in", async () => {
    served.docs = [doc("rfp.pdf"), ours("prices.xlsx", { doc_type: "pricing_workbook" })];
    served.items = [inHand("Price schedule", "id-prices.xlsx")];
    await show({ role: "proposal_writer" });
    expect(paperOf("Price schedule")).toHaveTextContent("In hand · prices.xlsx");
    expect(
      within(paperOf("Price schedule")).queryByRole("button", { name: "prices.xlsx" }),
    ).toBeNull();
  });

  it("holds forty papers", async () => {
    served.items = Array.from({ length: 40 }, (_, at) => item(`Form ${at}`));
    await show();
    expect(papers()).toHaveLength(40);
    expect(title()).toHaveTextContent("40 things are still missing");
  });
});

describe("Which file is it?", () => {
  it("opens with nothing chosen on a missing paper, and asks for a choice", async () => {
    served.items = [item("Form A")];
    await show();
    await press("We have it: Form A");
    expect(questions()[0]).toHaveAccessibleName("Form A Which file is it?");
    expect(radios()).toEqual(["form.pdf", "Add a file", PAPER, "This bid does not need it"]);
    for (const one of screen.getAllByRole("radio")) expect(one).not.toBeChecked();
    expect(focused()).toBe(radio("form.pdf"));
    await press("It is in hand");
    expect(within(questions()[0]).getByRole("alert")).toHaveTextContent("Pick one first.");
    expect(focused()).toBe(radio("form.pdf"));
    expect(api.answerSubmissionItem).not.toHaveBeenCalled();
    await press("Not yet");
    expect(focused()).toBe(button("We have it: Form A"));
  });

  it.each<[string, string, object, string]>([
    [
      "form.pdf",
      "It is in hand",
      { status: "present", matched_document_id: "id-form.pdf" },
      "Form A is in hand.",
    ],
    [
      PAPER,
      "It is in hand",
      { status: "present", matched_document_id: null },
      "Form A is in hand.",
    ],
    [
      "This bid does not need it",
      "Save",
      { status: "not_applicable" },
      "Form A is marked as not needed.",
    ],
  ])("sends exactly this for %s", async (choice, save, answer, words) => {
    served.items = [item("Form A")];
    await show();
    await press("We have it: Form A");
    await press(radio(choice));
    await press(save);
    expect(api.answerSubmissionItem).toHaveBeenCalledExactlyOnceWith("item-Form-A", answer);
    expect(said.filter((one) => one === words)).toHaveLength(1);
    expect(questions()).toEqual([]);
    expect(focused()).toBe(button("Change: Form A"));
  });

  it("has a way back, and sends nothing for the answer it has", async () => {
    served.items = [inHand("Form A", "id-form.pdf")];
    await show();
    expect(stateOf("form.pdf")).toBe("Goes in the pack");
    await press("Change: Form A");
    expect(radio("form.pdf")).toBeChecked();
    expect(focused()).toBe(radio("form.pdf"));
    await press("It is in hand");
    expect(api.answerSubmissionItem).not.toHaveBeenCalled();
    await press("Change: Form A");
    await press(radio("It is still missing"));
    expect(questions()[0]).toHaveTextContent("It blocks the sign-off again.");
    await press("Save");
    expect(api.answerSubmissionItem).toHaveBeenCalledExactlyOnceWith("item-Form-A", {
      status: "missing",
    });
    expect(title()).toHaveTextContent("one thing is still missing");
    expect(stateOf("form.pdf")).toBe("Not in the pack yet");
  });

  it("opens on the new version of a file that was replaced", async () => {
    const [was, now] = replacedBy(ours("form.pdf"), "form v2.pdf");
    served.docs = [doc("rfp.pdf"), was, now];
    served.items = [item("Form A", { status: "needs_review", matched_document_id: was.id })];
    await show();
    await press("Choose its file: Form A");
    expect(radio(/^form v2\.pdf/)).toBeChecked();
    expect(radios()[0]).toBe("form v2.pdfThe new version, added today");
    await press("It is in hand");
    expect(api.answerSubmissionItem).toHaveBeenCalledWith("item-Form-A", {
      status: "present",
      matched_document_id: now.id,
    });
  });

  it("shows eight files, and the rest on a press with focus on the first of them", async () => {
    served.docs = [
      doc("rfp.pdf"),
      ...Array.from({ length: 30 }, (_, at) => ours(`ours ${at}.pdf`)),
    ];
    served.items = [item("Form A")];
    await show();
    await press("We have it: Form A");
    expect(radios()).toHaveLength(8 + 3);
    await press("Show all 30 files");
    expect(radios()).toHaveLength(30 + 3);
    expect(focused()).toBe(screen.getAllByRole("radio")[8]);
  });
});

describe("going through them", () => {
  it("opens the next one that is missing, then what to look at, and ends at the title", async () => {
    served.items = [
      item("Form A"),
      inHand("Done", null),
      item("Form B"),
      item("Look", { status: "needs_review" }),
      item("Brochure", { mandatory: false }),
    ];
    await show();
    await press("Go through them");
    for (const name of ["Form A", "Form B", "Look"]) {
      expect(questions()).toHaveLength(1);
      expect(questions()[0]).toHaveAccessibleName(`${name} Which file is it?`);
      expect(questions()[0]).toContainElement(focused() as HTMLElement);
      await press(radio(PAPER));
      await press("It is in hand");
    }
    expect(questions()).toEqual([]);
    expect(focused()).toBe(title());
    expect(title()).toHaveTextContent("Everything is read, Asha, and nothing required is missing.");
  });

  it("ends with Not yet, and a paper's own button opens no other", async () => {
    served.items = [item("Form A"), item("Form B")];
    await show();
    await press("Go through them");
    await press("Not yet");
    expect(questions()).toEqual([]);
    await press("We have it: Form B");
    await press(radio(PAPER));
    await press("It is in hand");
    expect(questions()).toEqual([]);
    expect(focused()).toBe(button("Change: Form B"));
  });

  it("moves nothing on the list, whatever is ticked", async () => {
    served.items = [inHand("Done", null), item("Form A"), item("Form B")];
    await show();
    const order = ["Form A", "Form B", "Done"];
    expect(papers()).toEqual(order);
    await press("We have it: Form A");
    await press(radio(PAPER));
    await press("It is in hand");
    expect(papers()).toEqual(order);
    await comeBack();
    expect(papers()).toEqual(order);
  });
});

describe("a save that did not work", () => {
  beforeEach(async () => {
    served.items = [item("Form A")];
    await show();
    await press("We have it: Form A");
    await press(radio("form.pdf"));
  });
  const alert = () => within(questions()[0]).getByRole("alert");

  it("keeps the choice and says why", async () => {
    api.answerSubmissionItem.mockRejectedValueOnce(new ApiError(403, {}));
    await press("It is in hand");
    expect(alert()).toHaveTextContent("Your role cannot tick this list.");
    expect(radio("form.pdf")).toBeChecked();
    expect(paperOf("Form A")).toHaveTextContent("Missing");
  });

  it("looks at the list when no answer came: not saved", async () => {
    api.answerSubmissionItem.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await press("It is in hand");
    expect(alert()).toHaveTextContent("TenderOS could not be reached. It may not be saved.");
    expect(radio("form.pdf")).toBeChecked();
  });

  it("looks at the list when no answer came: saved after all", async () => {
    api.answerSubmissionItem.mockImplementationOnce(async () => {
      served.items = [inHand("Form A", "id-form.pdf")];
      throw new TypeError("Failed to fetch");
    });
    await press("It is in hand");
    expect(questions()).toEqual([]);
    expect(said).toContain("Form A is in hand.");
  });

  it("lets go of a file that has left the bid", async () => {
    api.answerSubmissionItem.mockRejectedValueOnce(
      refusal(422, "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID"),
    );
    served.docs = [doc("rfp.pdf")];
    await press("It is in hand");
    expect(alert()).toHaveTextContent(
      "That file has been replaced or removed since the page read it. Choose again.",
    );
    for (const one of screen.getAllByRole("radio")) expect(one).not.toBeChecked();
    expect(radios()).not.toContain("form.pdf");
  });

  it("says that a colleague has changed it, and keeps what was chosen here", async () => {
    served.items = [inHand("Form A", null)];
    await comeBack();
    expect(questions()[0]).toHaveTextContent(
      "Somebody has changed this since you opened it. It now says: In hand, goes in on paper.",
    );
    expect(radio("form.pdf")).toBeChecked();
  });
});

describe("adding a file in the question", () => {
  const input = () => inputIn(questions()[0]);
  async function open(role = "bid_manager") {
    served.items = [item("Form A")];
    await show({ role });
    await press("We have it: Form A");
    await press(radio("Add a file"));
  }
  const arrives = async (document: DocumentResponse, existed = false) => {
    if (!existed) served.docs = [...served.docs, document];
    await sent[0].arrive(document, existed);
  };

  it("sends it as ours, chooses it once it is in, and matches nothing by itself", async () => {
    await open();
    await choose(input(), aFile("signed.pdf"));
    expect(sent[0]).toMatchObject({ to: "b1", kind: "bidder_document" });
    // Here, and not in the list beside it too.
    expect(document.querySelectorAll("[data-upload-row]")).toHaveLength(1);
    expect(questions()[0].querySelector("[data-upload-row]")).toHaveTextContent("signed.pdf");
    expect(questions()[0]).toHaveTextContent("You can choose it once it is in.");
    await press("It is in hand");
    expect(api.answerSubmissionItem).not.toHaveBeenCalled();

    await arrives(ours("signed.pdf", { parse_status: "queued" }));
    expect(radio("signed.pdf")).toBeChecked();
    expect(said).toContain("signed.pdf is in, and chosen.");
    expect(rows("What is ours")).toEqual(["form.pdf", "signed.pdf"]);
    expect(api.answerSubmissionItem).not.toHaveBeenCalled();
    await press("It is in hand");
    expect(api.answerSubmissionItem).toHaveBeenCalledExactlyOnceWith("item-Form-A", {
      status: "present",
      matched_document_id: "id-signed.pdf",
    });
  });

  it("leaves what the person has chosen meanwhile", async () => {
    await open();
    await choose(input(), aFile("signed.pdf"));
    await press(radio(PAPER));
    await arrives(ours("signed.pdf"));
    expect(radio(PAPER)).toBeChecked();
    expect(radio("signed.pdf")).not.toBeChecked();
    expect(said).not.toContain("signed.pdf is in, and chosen.");
  });

  it("chooses a file that was on the bid already, one of the client's too", async () => {
    await open();
    await choose(input(), aFile("rfp copy.pdf"));
    await arrives(doc("rfp.pdf"), true);
    expect(radio("rfp.pdf")).toBeChecked();
  });

  it("keeps the line of one that was not taken, with a way to try again", async () => {
    await open();
    await choose(input(), aFile("signed.pdf"));
    await sent[0].refuse(new ApiError(408, {}));
    await press("Try again");
    expect(sent[1]).toMatchObject({ kind: "bidder_document" });
  });

  // Correction 4: whether an Excel file holds our prices decides who can open
  // it, so it is asked once, before anything goes.
  describe("that is an Excel file", () => {
    const YES = "Yes. Only pricing roles can open it.";
    const NO = "No. Everyone in Example Org can open it.";
    const CANNOT = "You will not be able to open it, or to change this back.";
    const prices = ours("rates.xlsx", { doc_type: "pricing_workbook" });

    it("asks first, with nothing chosen, and sends nothing on the way out", async () => {
      await open();
      await choose(input(), aFile("rates.xlsx"));
      expect(questions()).toHaveLength(1);
      expect(questions()[0]).toHaveAccessibleName("Form A Does rates.xlsx hold our prices?");
      expect(focused()).toBe(button("Do not add it"));
      expect(questions()[0]).not.toHaveTextContent(CANNOT);
      expect(sent).toEqual([]);
      await press("Do not add it");
      expect(questions()[0]).toHaveTextContent("Which file is it?");
      await choose(input(), aFile("rates.xlsx"));
      await escape();
      expect(questions()[0]).toHaveTextContent("Which file is it?");
      expect(sent).toEqual([]);
    });

    it.each([
      [YES, "pricing_workbook"],
      [NO, "bidder_document"],
    ])("sends it as what was answered, and it is the one chosen (%s)", async (answer, kind) => {
      await open();
      await choose(input(), aFile("rates.xlsx"));
      await press(answer);
      expect(sent).toHaveLength(1);
      expect(sent[0].kind).toBe(kind);
      await arrives(ours("rates.xlsx", { doc_type: kind }));
      expect(radio(/^rates\.xlsx/)).toBeChecked();
      // It has the kind it was sent with: nothing more to say.
      expect(noButton("Keep it to the pricing roles")).toBeNull();
      expect(questions()[0]).not.toHaveTextContent("on this bid already");
    });

    it("warns a person who may not see prices, at Yes", async () => {
      await open("proposal_writer");
      await choose(input(), aFile("rates.xlsx"));
      expect(button(YES)).toHaveAccessibleDescription(CANNOT);
      expect(button(NO)).not.toHaveAccessibleDescription(CANNOT);
    });

    describe("and was on the bid already", () => {
      const KEEP = "Keep it to the pricing roles";
      const WAS_OPEN =
        "rates.xlsx was on this bid already, and everyone in Example Org can open it.";

      async function there(document: DocumentResponse, answer: string, role?: string) {
        served.docs = [...served.docs, document];
        await open(role);
        await choose(input(), aFile("rates.xlsx"));
        await press(answer);
        await arrives(document, true);
      }

      it("says that everyone can open it, and one press keeps it to the pricing roles", async () => {
        await there(ours("rates.xlsx"), YES);
        expect(questions()[0]).toHaveTextContent(WAS_OPEN);
        expect(said.at(-1)).toBe(`rates.xlsx is in, and chosen. ${WAS_OPEN}`);
        api.setDocumentKind.mockImplementation(async () => {
          served.docs = [doc("rfp.pdf"), ours("form.pdf"), prices];
          return prices;
        });
        await press(KEEP);
        expect(api.setDocumentKind).toHaveBeenCalledExactlyOnceWith(
          "id-rates.xlsx",
          "pricing_workbook",
        );
        expect(questions()[0]).not.toHaveTextContent("on this bid already");
        expect(noButton(KEEP)).toBeNull();
        expect(said).toContain(
          "rates.xlsx is now the price workbook. Only pricing roles can open it.",
        );
        // Still the one chosen, and focus is on it.
        expect(radio(/^rates\.xlsx/)).toBeChecked();
        expect(focused()).toBe(radio(/^rates\.xlsx/));
        expect(rowOf("rates.xlsx")).toHaveTextContent("Price workbook");
        await press("It is in hand");
        expect(api.answerSubmissionItem).toHaveBeenCalledExactlyOnceWith("item-Form-A", {
          status: "present",
          matched_document_id: "id-rates.xlsx",
        });
      });

      it("can be in hand without it", async () => {
        await there(ours("rates.xlsx"), YES);
        await press("It is in hand");
        expect(api.setDocumentKind).not.toHaveBeenCalled();
        expect(api.answerSubmissionItem).toHaveBeenCalledTimes(1);
      });

      it("says why it could not be kept, and leaves the button", async () => {
        await there(ours("rates.xlsx"), YES);
        api.setDocumentKind.mockRejectedValue(refusal(409, "PRICING_CHECK_RUNNING"));
        await press(KEEP);
        expect(within(questions()[0]).getByRole("alert")).toHaveTextContent(
          "TenderOS is checking the pricing. Say what it is once that ends.",
        );
        expect(button(KEEP)).toBeEnabled();
        expect(radio("rates.xlsx")).toBeChecked();
      });

      it("warns a person who may not see prices, beside the button", async () => {
        await there(ours("rates.xlsx"), YES, "proposal_writer");
        expect(button(KEEP)).toHaveAccessibleDescription(CANNOT);
      });

      it("says what it does to the requirements of a file the client sent", async () => {
        api.listRequirements.mockResolvedValue([requirement("1", ["id-rates.xlsx"])]);
        await there(doc("rates.xlsx", { doc_type: "annexure" }), YES);
        expect(button(KEEP)).toHaveAccessibleDescription(
          "The one requirement TenderOS took from it needs another look. Until then it blocks the sign-off.",
        );
      });

      it("says that it is the price workbook, after No, with no button", async () => {
        await there(prices, NO);
        expect(questions()[0]).toHaveTextContent(
          "rates.xlsx was on this bid already, as the price workbook. Only pricing roles can open it.",
        );
        expect(noButton(KEEP)).toBeNull();
      });
    });
  });
});

describe("a bid that is not open", () => {
  it("has a list to read and not to tick once it is closed", async () => {
    served.bid = bid({ id: "b1", status: "won", run: served.bid.run });
    served.items = [item("Form A"), inHand("Form B", null)];
    await show();
    expect(section(LIST)).toHaveTextContent(
      "This bid is closed, so the list can be read and not ticked.",
    );
    expect(noButton(/Form [AB]/)).toBeNull();
  });

  it("says in the question that a sign-off stands", async () => {
    served.bid = bid({ id: "b1", run: served.bid.run, outcome: outcome("signed_off") });
    served.items = [item("Form A")];
    await show();
    await press("Go to it");
    expect(questions()[0]).toHaveTextContent(
      "The sign-off stands. A pack made before this is out of date.",
    );
  });
});
