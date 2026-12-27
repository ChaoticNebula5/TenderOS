import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { DocumentResponse } from "../api/client";
import {
  doc,
  failed,
  inHand,
  item,
  ours,
  replacedBy,
  requirement,
} from "../documents/page/testDocs";
import {
  aFile,
  button,
  choose,
  endPage,
  escape,
  inputIn,
  noButton,
  press,
  questions,
  replacer,
  rowOf,
  rows,
  said,
  section,
  sent,
  sentence,
  served,
  settle,
  show,
  startPage,
  stateOf,
  title,
  uploadsNow,
  wait,
} from "../documents/page/testPage";
import { bid, outcome, run } from "../home/testBids";

// The Documents page as a person meets it: the files. What the tender asks for
// is ItemQuestion.test.tsx's. The words of each case are the word files' own
// tests; here are the presses, where focus goes, what is sent and what is said
// aloud. Every bid, person and file is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listDocuments: vi.fn(),
    listSubmissionItems: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listRequirements: vi.fn(),
    listRolePermissions: vi.fn(),
    reprocessDocument: vi.fn(),
    removeDocument: vi.fn(),
    setDocumentKind: vi.fn(),
    answerSubmissionItem: vi.fn(),
    fetchDocumentFile: vi.fn(),
    openTabForFile: vi.fn(),
    presentDocumentFile: vi.fn(),
    createWorkflowRun: vi.fn(),
    cancelWorkflowRun: vi.fn(),
    listWorkflowTasks: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    listGates: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

const CLIENT = "What the client sent";
const OURS = "What is ours";
const refusal = (status: number, code: string, details = {}) =>
  new ApiError(status, { error: { code, message: "Refused.", details } });
const pressIn = (scope: HTMLElement, name: string) =>
  press(within(scope).getByRole("button", { name }));
const focused = () => document.activeElement;

beforeEach(startPage);
afterEach(endPage);

describe("the Documents page", () => {
  it("has one title, which speaks to the person, and the way back to the bid", async () => {
    await show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(title()).toHaveTextContent("Everything is read, Asha.");
    expect(document.title).toBe("Documents, TenderOS");
    expect(screen.getByRole("link", { name: "Port operations platform" })).toHaveAttribute(
      "href",
      "/tenders/b1",
    );
  });

  it("makes three reads and the role table's, and starts, follows and decides nothing", async () => {
    await show();
    await wait(60_000);
    expect(api.getTender).toHaveBeenCalledTimes(1);
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    expect(api.listSubmissionItems).toHaveBeenCalledTimes(1);
    expect(api.listRolePermissions).toHaveBeenCalledTimes(1);
    for (const never of [
      api.createWorkflowRun,
      api.cancelWorkflowRun,
      api.listWorkflowTasks,
      api.mintWorkflowEventsTicket,
      api.listGates,
      api.listWorkflowRuns,
      api.listRequirements,
    ]) {
      expect(never).not.toHaveBeenCalled();
    }
  });

  it("says nothing of the files before they are read", async () => {
    api.listDocuments.mockReturnValue(new Promise<DocumentResponse[]>(() => {}));
    await show();
    expect(document.querySelector("main")).toHaveAttribute("aria-busy", "true");
    expect(document.body).not.toHaveTextContent(/no documents/i);
  });

  it("says that it could not be opened, and opens when it is checked again", async () => {
    api.listDocuments.mockRejectedValueOnce(new ApiError(503, {}));
    await show();
    expect(document.body).not.toHaveTextContent(/no documents/i);
    await press("Check again");
    expect(rows(CLIENT)).toEqual(["rfp.pdf"]);
  });

  it("is not here for a bid that is gone", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    await show();
    expect(title()).toHaveTextContent("This bid is not here");
    expect(document.querySelector("[data-file-row]")).toBeNull();
  });

  it("shows the files when the list alone could not be read, and asks again on a press", async () => {
    api.listSubmissionItems.mockRejectedValueOnce(new ApiError(503, {}));
    served.items = [item("Form A")];
    await show();
    expect(rows(CLIENT)).toEqual(["rfp.pdf"]);
    const list = section("What this tender asks you to send");
    expect(list).toHaveTextContent("This could not be read just now.");
    await pressIn(list, "Check again");
    expect(list).toHaveTextContent("One is still missing.");
  });

  it("shows nothing of one bid on another", async () => {
    await show();
    served.bid = bid({ id: "b2", name: "Canal automation" });
    api.listDocuments.mockReturnValue(new Promise<DocumentResponse[]>(() => {}));
    await press(screen.getByRole("link", { name: "another bid" }));
    expect(document.body).not.toHaveTextContent("rfp.pdf");
  });

  it("says that what it shows may be old when a later read fails, and keeps it", async () => {
    await show();
    await wait(10_000);
    api.listDocuments.mockRejectedValueOnce(new ApiError(503, {}));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(screen.getByText(/This page may be out of date/)).toBeInTheDocument();
    expect(rows(CLIENT)).toEqual(["rfp.pdf"]);
    await press("Check again");
    expect(screen.queryByText(/This page may be out of date/)).toBeNull();
  });
});

describe("the two lists", () => {
  it("go by a file's kind, and each has its own place to add one, the client's first", async () => {
    served.docs = [
      ours("prices.xlsx", { doc_type: "pricing_workbook" }),
      doc("rfp.pdf"),
      doc("corrigendum.pdf", { doc_type: "amendment" }),
    ];
    await show();
    expect(rows(CLIENT)).toEqual(["rfp.pdf", "corrigendum.pdf"]);
    expect(rows(OURS)).toEqual(["prices.xlsx"]);
    const inputs = document.querySelectorAll('input[type="file"]');
    expect(inputs[0]).toBe(inputIn(section(CLIENT)));
    expect(inputs[1]).toBe(inputIn(section(OURS)));
  });

  it("have a problem first as the page opens, and then nothing moves", async () => {
    served.docs = [
      doc("rfp.pdf"),
      failed("broken.pdf"),
      doc("late.pdf", { extraction_state: "not_read" }),
    ];
    await show();
    expect(rows(CLIENT)).toEqual(["broken.pdf", "late.pdf", "rfp.pdf"]);
    served.docs = [failed("rfp.pdf"), doc("broken.pdf"), failed("new.pdf"), doc("late.pdf")];
    await wait(10_000);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(rows(CLIENT)).toEqual(["broken.pdf", "late.pdf", "rfp.pdf", "new.pdf"]);
  });

  it("offer nothing to a person who may only look", async () => {
    served.docs = [failed("broken.pdf"), ours("form.pdf")];
    served.items = [item("Form A")];
    await show({ role: "talent_reviewer" });
    expect(document.querySelector("mark")).toBeNull();
    expect(noButton(/Change|We have it|Go to it|browse|Choose/)).toBeNull();
    expect(document.querySelector('section input[type="file"]')).toBeNull();
    expect(button("form.pdf")).toBeInTheDocument();
  });

  it("have no Change and no way in for a file only some can open", async () => {
    served.docs = [doc("rfp.pdf"), ours("prices.xlsx", { doc_type: "pricing_workbook" })];
    await show({ role: "proposal_writer" });
    expect(stateOf("prices.xlsx")).toBe("Only pricing roles can open it");
    expect(within(rowOf("prices.xlsx")).queryByRole("button")).toBeNull();
    expect(button("Change rfp.pdf")).toBeInTheDocument();
  });

  it("hold sixty files, and a name of 200 letters with no space", async () => {
    const long = `${"x".repeat(196)}.pdf`;
    served.docs = [doc(long), ...Array.from({ length: 59 }, (_, at) => doc(`file ${at}.pdf`))];
    await show();
    expect(rows(CLIENT)).toHaveLength(60);
    expect(rows(CLIENT)[0]).toBe(long);
  });
});

describe("a file's Change", () => {
  it("opens its choices with focus on the first, and gives focus back", async () => {
    await show();
    await press("Change rfp.pdf");
    expect(focused()).toBe(button("Replace it"));
    expect(noButton("Read it again")).toBeNull();
    expect(button("Close rfp.pdf")).toHaveAttribute("aria-expanded", "true");
    await escape();
    expect(noButton("Replace it")).toBeNull();
    expect(focused()).toBe(button("Change rfp.pdf"));
    await press("Change rfp.pdf");
    await press("Close rfp.pdf");
    expect(focused()).toBe(button("Change rfp.pdf"));
  });

  it("is one thing open on the whole page", async () => {
    served.items = [item("Form A")];
    await show();
    await press("Change rfp.pdf");
    await press("Remove it");
    expect(questions()).toHaveLength(1);
    await press("Change form.pdf");
    expect(questions()).toHaveLength(0);
    await press("We have it: Form A");
    expect(questions()).toHaveLength(1);
    expect(noButton("Replace it")).toBeNull();
    await press("Change form.pdf");
    await press("Say what it is");
    expect(questions()).toHaveLength(1);
    expect(questions()[0]).toHaveTextContent("What is this file?");
  });

  it("gives one sentence for a file a run is reading, and still its older versions", async () => {
    const [was, now] = replacedBy(doc("rfp.pdf"), "rfp v2.pdf", { being_read: true });
    served.docs = [was, now];
    await show();
    await press("Change rfp v2.pdf");
    expect(rowOf("rfp v2.pdf")).toHaveTextContent(
      "A run is reading this file now. You can change it when that is done.",
    );
    for (const name of ["Replace it", "Remove it", "Say what it is"]) {
      expect(noButton(name)).toBeNull();
    }
    expect(button("Open version 1")).toBeInTheDocument();
  });

  it("shows three older versions, and the rest on a press", async () => {
    let now = doc("v1.pdf");
    served.docs = [];
    for (const version of [2, 3, 4, 5, 6]) {
      const [was, next] = replacedBy(now, `v${version}.pdf`);
      served.docs.push(was);
      now = next;
    }
    served.docs.push(now);
    await show();
    await press("Change v6.pdf");
    const open = () =>
      within(rowOf("v6.pdf"))
        .getAllByRole("button", { name: /^Open version/ })
        .map((one) => one.textContent);
    expect(open()).toEqual(["Open version 5", "Open version 4", "Open version 3"]);
    await press("Show the older ones");
    expect(open()).toHaveLength(5);
  });
});

describe("Read it again", () => {
  beforeEach(() => {
    served.docs = [failed("rfp.pdf", { failure_code: "INTERNAL_ERROR" })];
  });

  it("sends once, says so, and the page follows the file", async () => {
    api.reprocessDocument.mockResolvedValue(doc("rfp.pdf", { parse_status: "queued" }));
    await show();
    await press("Change rfp.pdf");
    expect(focused()).toBe(within(rowOf("rfp.pdf")).getByRole("button", { name: "Read it again" }));
    await pressIn(rowOf("rfp.pdf"), "Read it again");
    expect(api.reprocessDocument).toHaveBeenCalledExactlyOnceWith("id-rfp.pdf");
    expect(stateOf("rfp.pdf")).toBe("Being read");
    expect(said).toContain("rfp.pdf is being read.");
    expect(focused()).toBe(button("Change rfp.pdf"));

    served.docs = [doc("rfp.pdf")];
    await wait(6_000);
    expect(stateOf("rfp.pdf")).toBe("In the bid");
  });

  it("says why it did nothing, and looks at the files again", async () => {
    api.reprocessDocument.mockRejectedValue(refusal(409, "DOCUMENT_BEING_READ"));
    await show();
    await press("Read it again");
    expect(screen.getByRole("alert")).toHaveTextContent("A run is reading this file now.");
    expect(api.listDocuments).toHaveBeenCalledTimes(2);
    api.reprocessDocument.mockRejectedValue(new TypeError("Failed to fetch"));
    await press("Read it again");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "TenderOS could not be reached. Try again.",
    );
  });
});

describe("Replace it", () => {
  async function replace(name: string, newer: string) {
    await press(`Change ${name}`);
    await press("Replace it");
    await choose(replacer(), aFile(newer));
  }

  it("asks first, and sends nothing when the old file is kept", async () => {
    api.listRequirements.mockResolvedValue([
      requirement("1", ["id-rfp.pdf"]),
      requirement("2", ["id-rfp.pdf"]),
    ]);
    await show();
    await replace("rfp.pdf", "rfp v2.pdf");
    const [question] = questions();
    expect(question).toHaveAccessibleName("Put rfp v2.pdf in its place?");
    expect(question).toHaveAccessibleDescription(
      "The old file is kept as version 1. The two requirements TenderOS took from it need another look, or a new run that reads the new file. Until then they block the sign-off.",
    );
    expect(focused()).toBe(button("Keep the old file"));
    await press("Keep the old file");
    expect(questions()).toEqual([]);
    expect(focused()).toBe(button("Change rfp.pdf"));
    expect(sent).toEqual([]);
  });

  it("sends the new one, shows it under the file, and the file stays where it was", async () => {
    const other = doc("annexure.pdf", { doc_type: "annexure" });
    served.docs = [doc("rfp.pdf"), other];
    await show();
    await replace("rfp.pdf", "rfp v2.pdf");
    await pressIn(questions()[0], "Replace it");
    expect(sent[0]).toMatchObject({ to: "id-rfp.pdf", kind: undefined });
    expect(focused()).toBe(button("rfp.pdf"));
    sent[0].progress(5, 10);
    expect(rowOf("rfp.pdf").querySelector("[data-upload-row]")).toHaveTextContent("rfp v2.pdf");

    const [was, now] = replacedBy(doc("rfp.pdf"), "rfp v2.pdf", { extraction_state: "not_read" });
    served.docs = [was, other, now];
    await sent[0].arrive(now);
    await wait(5_000);
    expect(rows(CLIENT)).toEqual(["rfp v2.pdf", "annexure.pdf"]);
    expect(document.querySelector("[data-upload-row]")).toBeNull();
    expect(uploadsNow().batches.flatMap(({ files }) => files)).toEqual([]);
    expect(title()).toHaveTextContent("one file is not in this bid yet");
  });

  it("takes no PDF for a price workbook, and says so where it was pressed", async () => {
    served.docs = [doc("rfp.pdf"), ours("prices.xlsx", { doc_type: "pricing_workbook" })];
    await show();
    await replace("prices.xlsx", "prices.pdf");
    expect(questions()).toEqual([]);
    expect(within(rowOf("prices.xlsx")).getByRole("alert")).toHaveTextContent(
      "A price workbook can only be replaced by an Excel (.xlsx) file.",
    );
    expect(sent).toEqual([]);
  });

  it("opens under the title when its button was there", async () => {
    served.docs = [failed("rfp.pdf")];
    await show();
    await press("Replace the file");
    await choose(replacer(), aFile("rfp v2.pdf"));
    expect(document.querySelector(".docs-now__question")).toContainElement(questions()[0]);
    await escape();
    expect(focused()).toBe(button("Replace the file"));
  });
});

const CANNOT = "You will not be able to open it, or to change this back.";

// The new file takes over the old one's kind, so an Excel file of our prices
// put in the place of an open file would be open too.
describe("an Excel file to take a file's place", () => {
  const YES = "Yes. Only pricing roles can open it.";
  const NO = "No. Everyone in Example Org can open it.";
  const BESIDE = "Yes. Add it under What is ours. Only pricing roles can open it.";
  const NEWER = "No. It is the client's newer version.";
  const PRICES = "Annexure_B_prices.xlsx";
  const sheet = doc("Annexure B.xlsx", { doc_type: "annexure" });

  // The three places a newer file is chosen from.
  const FROM = {
    "the row": async (name: string) => {
      await press(`Change ${name}`);
      await press("Replace it");
    },
    "the title": () => press("Replace the file"),
    "This file has to stay.": async (name: string) => {
      await press(`Change ${name}`);
      await press("Remove it");
      api.removeDocument.mockRejectedValue(
        refusal(409, "DOCUMENT_IN_USE", { used_by: { submission_item: 1 } }),
      );
      await pressIn(questions()[0], "Remove it");
      expect(questions()[0]).toHaveAccessibleName("This file has to stay.");
      await pressIn(questions()[0], "Replace it");
    },
  } as const;
  type Place = keyof typeof FROM;
  const PLACES = Object.keys(FROM) as Place[];

  async function given(place: Place, list: "client" | "ours", newer = PRICES, role?: string) {
    const whole = list === "ours" ? ours("form.pdf") : sheet;
    // The title offers it for a file that could not be read, and for no other.
    const old =
      place === "the title" ? failed(whole.filename, { doc_type: whole.doc_type }) : whole;
    served.docs = [doc("rfp.pdf"), old];
    await show({ role });
    await FROM[place](old.filename);
    await choose(replacer(), aFile(newer));
    return old;
  }

  it.each(PLACES)("asks first whether it holds our prices, from %s", async (place) => {
    const old = await given(place, "ours");
    expect(questions()).toHaveLength(1);
    expect(questions()[0]).toHaveAccessibleName(`Does ${PRICES} hold our prices?`);
    expect(focused()).toBe(button("Keep the old file"));
    expect(sent).toEqual([]);

    await press(YES);
    expect(questions()[0]).toHaveAccessibleName(`Put ${PRICES} in its place?`);
    expect(questions()[0]).toHaveTextContent(
      "The old file is kept as version 1. It closes too: only pricing roles can open it.",
    );
    expect(focused()).toBe(button("Keep the old file"));
    expect(sent).toEqual([]);
    await pressIn(questions()[0], "Replace it");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: old.id, kind: "pricing_workbook" });
  });

  it("sends no kind after No, so the new file stays what the old one was", async () => {
    await given("the row", "ours");
    await press(NO);
    expect(questions()[0]).toHaveAccessibleDescription("The old file is kept as version 1.");
    expect(sent).toEqual([]);
    await pressIn(questions()[0], "Replace it");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "id-form.pdf", kind: undefined });
  });

  it.each(PLACES)("asks it of the client's file too, from %s", async (place) => {
    api.listRequirements.mockResolvedValue([requirement("1", [sheet.id])]);
    const old = await given(place, "client");
    expect(questions()).toHaveLength(1);
    expect(questions()[0]).toHaveAccessibleName(`Does ${PRICES} hold our prices?`);
    expect(button(NEWER)).toBeInTheDocument();
    expect(focused()).toBe(button("Keep the old file"));
    expect(sent).toEqual([]);

    // Yes: a file of ours, with no second question and nothing replaced.
    await press(BESIDE);
    expect(questions()).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "b1", kind: "pricing_workbook" });
    expect(section(OURS).querySelector("[data-upload-row]")).toHaveTextContent(PRICES);
    expect(said.at(-1)).toBe(
      `${PRICES} goes in under What is ours, as the price workbook. Annexure B.xlsx stays as it is.`,
    );
    expect(focused()).toBe(
      button(place === "the title" ? "Replace the file" : "Change Annexure B.xlsx"),
    );

    const prices = ours(PRICES, { doc_type: "pricing_workbook" });
    served.docs = [...served.docs, prices];
    await sent[0].arrive(prices);
    await wait(5_000);
    expect(rows(OURS)).toEqual([PRICES]);
    expect([...rows(CLIENT)].sort()).toEqual(["Annexure B.xlsx", "rfp.pdf"]);
    expect(rowOf(old.filename).querySelector("[data-upload-row]")).toBeNull();
    // Nothing of the client's was sent anywhere, by either road.
    expect(sent).toHaveLength(1);
    expect(api.setDocumentKind).not.toHaveBeenCalled();
  });

  it.each(PLACES)(
    "goes on as before when it is the client's newer version, from %s",
    async (at) => {
      api.listRequirements.mockResolvedValue([requirement("1", [sheet.id])]);
      const old = await given(at, "client");
      await press(NEWER);
      expect(questions()[0]).toHaveAccessibleName(`Put ${PRICES} in its place?`);
      expect(questions()[0]).toHaveAccessibleDescription(
        "The old file is kept as version 1. The one requirement TenderOS took from it needs another look, or a new run that reads the new file. Until then it blocks the sign-off.",
      );
      expect(sent).toEqual([]);
      await pressIn(questions()[0], "Replace it");
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: old.id, kind: undefined });
    },
  );

  it.each(["ours", "client"] as const)("keeps the old file on the way out (%s)", async (list) => {
    const old = await given("the row", list);
    await press("Keep the old file");
    expect(questions()).toEqual([]);
    expect(focused()).toBe(button(`Change ${old.filename}`));
    await press(`Change ${old.filename}`);
    await press("Replace it");
    await choose(replacer(), aFile(PRICES));
    await escape();
    expect(questions()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["ours", YES, NO],
    ["client", BESIDE, NEWER],
  ] as const)("warns a person who may not see prices, at Yes (%s)", async (list, yes, no) => {
    await given("the row", list, PRICES, "proposal_writer");
    expect(button(yes)).toHaveAccessibleDescription(CANNOT);
    expect(button(no)).not.toHaveAccessibleDescription(CANNOT);
    // Stood under Yes for the eye as well.
    expect(button(yes).nextElementSibling).toHaveTextContent(CANNOT);
  });

  it("does not warn a person who may", async () => {
    await given("the row", "ours");
    expect(questions()[0]).not.toHaveTextContent(CANNOT);
  });

  it("does not ask of a file only some can open, whose kind the new one takes over", async () => {
    served.docs = [doc("rfp.pdf"), ours("prices.xlsx", { doc_type: "pricing_workbook" })];
    await show();
    await FROM["the row"]("prices.xlsx");
    await choose(replacer(), aFile(PRICES));
    expect(questions()[0]).toHaveAccessibleName(`Put ${PRICES} in its place?`);
    expect(questions()[0]).not.toHaveTextContent("It closes too");
  });

  it.each(["ours", "client"] as const)("does not ask of a PDF (%s)", async (list) => {
    await given("the row", list, "Annexure_B_prices.pdf");
    expect(questions()[0]).toHaveAccessibleName("Put Annexure_B_prices.pdf in its place?");
  });
});

// This page sent it as the price workbook, and the bid has it open: the api
// keeps the kind of a file it has already.
describe("the offer to keep a file to the pricing roles", () => {
  const KEEP = "Keep it to the pricing roles";
  const OPEN = "Everyone in Example Org can open this file.";
  const rates = ours("rates.xlsx");
  const shut = ours("rates.xlsx", { doc_type: "pricing_workbook" });
  const offerIn = (name: string) => rowOf(name).querySelector(".file-row__offer");
  const come = async () => {
    await wait(10_000);
    window.dispatchEvent(new Event("focus"));
    await settle();
  };

  // Given to "What is ours", and on the bid already.
  async function givenAgain(role?: string, there: DocumentResponse = rates) {
    served.docs = [doc("rfp.pdf"), there];
    const view = await show({ role });
    await choose(inputIn(section(OURS)), aFile("rates.xlsx"));
    expect(sent[0]).toMatchObject({ to: "b1", kind: "pricing_workbook" });
    expect(offerIn("rates.xlsx")).toBeNull();
    await sent[0].arrive(there, true);
    return view;
  }

  // Said yes of it in "Which file is it?".
  async function saidYes() {
    served.docs = [doc("rfp.pdf"), rates];
    served.items = [item("Form A")];
    const view = await show();
    await press("We have it: Form A");
    await press(screen.getByRole("radio", { name: "Add a file" }));
    await choose(inputIn(questions()[0]), aFile("rates.xlsx"));
    await press("Yes. Only pricing roles can open it.");
    await sent[0].arrive(rates, true);
    return view;
  }

  it("comes for a file given again to What is ours, says why, and is read out once", async () => {
    await givenAgain();
    const offer = offerIn("rates.xlsx")!;
    expect(offer).toHaveTextContent(`${OPEN}${KEEP}`);
    expect(said.at(-1)).toBe(`rates.xlsx is already on Port operations platform. ${OPEN}`);
    await come();
    expect(offerIn("rates.xlsx")).not.toBeNull();
    expect(said.filter((words) => words.includes(OPEN))).toHaveLength(1);
    // On that row and no other.
    expect(screen.getAllByRole("button", { name: KEEP })).toHaveLength(1);
  });

  it("comes in the client's list too, with what it does to the requirements", async () => {
    api.listRequirements.mockResolvedValue([requirement("1", [rates.id])]);
    await givenAgain(undefined, doc("rates.xlsx", { doc_type: "annexure" }));
    expect(rows(CLIENT)).toContain("rates.xlsx");
    expect(button(KEEP)).toHaveAccessibleDescription(
      "The one requirement TenderOS took from it needs another look. Until then it blocks the sign-off.",
    );
  });

  it("comes for a file put in its own place, which the api leaves as it was", async () => {
    served.docs = [doc("rfp.pdf"), rates];
    await show();
    await press("Change rates.xlsx");
    await press("Replace it");
    await choose(replacer(), aFile("rates.xlsx"));
    await press("Yes. Only pricing roles can open it.");
    await pressIn(questions()[0], "Replace it");
    expect(sent[0]).toMatchObject({ to: rates.id, kind: "pricing_workbook" });
    await sent[0].arrive(rates, true);
    expect(offerIn("rates.xlsx")).toHaveTextContent(OPEN);
    expect(said.at(-1)).toBe(`rates.xlsx is already on Port operations platform. ${OPEN}`);
  });

  it.each([
    ["Not yet", () => press("Not yet")],
    ["Escape", () => escape()],
    [
      "saving",
      async () => {
        api.answerSubmissionItem.mockResolvedValue(inHand("Form A", rates.id));
        await press("It is in hand");
      },
    ],
  ])("stays after Which file is it? is closed by %s, and not beside it", async (_how, close) => {
    await saidYes();
    // The question has the button, so the row does not.
    expect(within(questions()[0]).getByRole("button", { name: KEEP })).toBeInTheDocument();
    expect(offerIn("rates.xlsx")).toBeNull();
    const before = said.length;
    await close();
    expect(questions()).toEqual([]);
    expect(offerIn("rates.xlsx")).toHaveTextContent(OPEN);
    // The question has said it: it is not said again.
    expect(said.slice(before).join(" ")).not.toContain(OPEN);
  });

  it("closes the file in one press, says so, and goes", async () => {
    await givenAgain();
    let answer!: (doc: DocumentResponse) => void;
    api.setDocumentKind.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await press(KEEP);
    const saving = button("Saving");
    expect(saving).toHaveAttribute("aria-disabled", "true");
    await press(saving);
    expect(api.setDocumentKind).toHaveBeenCalledExactlyOnceWith(rates.id, "pricing_workbook");
    served.docs = [doc("rfp.pdf"), shut];
    answer(shut);
    await settle();
    expect(offerIn("rates.xlsx")).toBeNull();
    expect(rowOf("rates.xlsx")).toHaveTextContent("Price workbook");
    expect(said.at(-1)).toBe(
      "rates.xlsx is now the price workbook. Only pricing roles can open it.",
    );
    expect(focused()).toBe(button("Change rates.xlsx"));
    // Opened on purpose after that: nothing more is offered.
    served.docs = [doc("rfp.pdf"), rates];
    await come();
    expect(rowOf("rates.xlsx")).not.toHaveTextContent("Price workbook");
    expect(offerIn("rates.xlsx")).toBeNull();
  });

  it("warns a person who may not see prices, and leaves them at the title", async () => {
    await givenAgain("proposal_writer");
    expect(button(KEEP)).toHaveAccessibleDescription(CANNOT);
    api.setDocumentKind.mockResolvedValue(shut);
    served.docs = [doc("rfp.pdf"), shut];
    await press(KEEP);
    expect(noButton("Change rates.xlsx")).toBeNull();
    expect(focused()).toBe(title());
  });

  it("says that the older versions close with it", async () => {
    const [was, now] = replacedBy(ours("rates v1.xlsx"), "rates.xlsx");
    served.docs = [doc("rfp.pdf"), was, now];
    await show();
    await choose(inputIn(section(OURS)), aFile("rates.xlsx"));
    await sent[0].arrive(now, true);
    expect(button(KEEP)).toHaveAccessibleDescription(
      "Its older version closes with it, and stays closed.",
    );
  });

  it.each([
    ["admin", "Its older version changes with it, and stays closed."],
    ["commercial_reviewer", "Its older version stays closed."],
  ])("says whether the press moves an older version that is closed (%s)", async (role, words) => {
    const [was, now] = replacedBy(ours("rates v1.xlsx", { doc_type: "resume" }), "rates.xlsx", {
      doc_type: "bidder_document",
    });
    const older = {
      ...was,
      superseded_at: "2026-12-18T04:00:00Z",
      kind_set_at: "2026-12-18T05:00:00Z",
    };
    served.docs = [doc("rfp.pdf"), older, now];
    await show({ role });
    await choose(inputIn(section(OURS)), aFile("rates.xlsx"));
    await sent[0].arrive(now, true);
    expect(button(KEEP)).toHaveAccessibleDescription(words);
  });

  it("says why it could not, stays, and looks again when the file has changed", async () => {
    await givenAgain();
    api.setDocumentKind.mockRejectedValue(refusal(409, "PRICING_CHECK_RUNNING"));
    await press(KEEP);
    expect(within(rowOf("rates.xlsx")).getByRole("alert")).toHaveTextContent(
      "TenderOS is checking the pricing. Say what it is once that ends.",
    );
    expect(button(KEEP)).toBeInTheDocument();
    const reads = api.listDocuments.mock.calls.length;
    const [was, now] = replacedBy(rates, "rates v2.xlsx");
    served.docs = [doc("rfp.pdf"), was, now];
    api.setDocumentKind.mockRejectedValue(refusal(409, "DOCUMENT_SUPERSEDED"));
    await press(KEEP);
    expect(api.listDocuments.mock.calls.length).toBeGreaterThan(reads);
    // Somebody replaced it: the file that was said to hold prices is not there.
    expect(noButton(KEEP)).toBeNull();
  });

  it("goes when somebody else closes the file", async () => {
    await givenAgain();
    served.docs = [doc("rfp.pdf"), shut];
    await come();
    expect(offerIn("rates.xlsx")).toBeNull();
  });

  it.each([
    [
      "said yes of in the question",
      async () => {
        const view = await saidYes();
        await escape();
        return view;
      },
    ],
    ["given again to What is ours", () => givenAgain()],
  ])("goes with the page, for a file %s", async (_how, come) => {
    const { unmount } = await come();
    expect(offerIn("rates.xlsx")).not.toBeNull();
    unmount();
    await show();
    expect(rows(OURS)).toEqual(["rates.xlsx"]);
    expect(noButton(KEEP)).toBeNull();
  });

  // The line and the offer are two things: one can be put away without the other.
  it("stays when the line that says it is on the bid already is dismissed", async () => {
    await givenAgain();
    expect(section(OURS)).toHaveTextContent("Already on this bid");
    await press("Dismiss rates.xlsx");
    expect(section(OURS)).not.toHaveTextContent("Already on this bid");
    expect(offerIn("rates.xlsx")).toHaveTextContent(OPEN);
  });

  it("is never there when nobody said that it holds our prices", async () => {
    served.docs = [doc("rfp.pdf"), rates, ours("form.pdf")];
    await show();
    expect(noButton(KEEP)).toBeNull();
    await choose(inputIn(section(OURS)), aFile("form.pdf"));
    await sent[0].arrive(ours("form.pdf"), true);
    await choose(inputIn(section(CLIENT)), aFile("rates.xlsx"));
    await sent[1].arrive(rates, true);
    expect(noButton(KEEP)).toBeNull();
    expect(document.body).not.toHaveTextContent(OPEN);
  });

  it("is not there for a new file, which has the kind it was sent with", async () => {
    await show();
    await choose(inputIn(section(OURS)), aFile("rates.xlsx"));
    served.docs = [...served.docs, shut];
    await sent[0].arrive(shut);
    await wait(5_000);
    expect(rows(OURS)).toContain("rates.xlsx");
    expect(noButton(KEEP)).toBeNull();
  });
});

describe("Remove it", () => {
  const ask = async (name = "form.pdf") => {
    await press(`Change ${name}`);
    await press("Remove it");
  };
  const remove = () => pressIn(questions()[0], "Remove it");

  it("asks first, with focus on the safe answer", async () => {
    await show();
    await ask();
    expect(questions()[0]).toHaveAccessibleName("Remove form.pdf?");
    expect(focused()).toBe(button("Keep it"));
    await escape();
    expect(api.removeDocument).not.toHaveBeenCalled();
    expect(focused()).toBe(button("Change form.pdf"));
  });

  it("takes the file off, says so once, and gives focus to the title", async () => {
    await show();
    await ask();
    api.removeDocument.mockImplementation(async () => {
      served.docs = [doc("rfp.pdf")];
    });
    await remove();
    expect(api.removeDocument).toHaveBeenCalledExactlyOnceWith("id-form.pdf");
    expect(rows(OURS)).toEqual([]);
    expect(said.filter((words) => /form\.pdf/.test(words))).toEqual([
      "form.pdf is removed from this bid.",
    ]);
    expect(focused()).toBe(title());
  });

  it("brings the version before it back into the same row", async () => {
    const [was, now] = replacedBy(ours("form.pdf"), "form v2.pdf");
    served.docs = [doc("rfp.pdf"), was, now];
    await show();
    await ask("form v2.pdf");
    expect(questions()[0]).toHaveTextContent("Version 1 comes back in its place.");
    api.removeDocument.mockImplementation(async () => {
      served.docs = [doc("rfp.pdf"), ours("form.pdf")];
    });
    await remove();
    expect(rows(OURS)).toEqual(["form.pdf"]);
    expect(focused()).toBe(button("Change form.pdf"));
  });

  it("says what rests on it when the api refuses, and offers a new version", async () => {
    await show();
    await ask("rfp.pdf");
    api.removeDocument.mockRejectedValue(
      refusal(409, "DOCUMENT_IN_USE", {
        used_by: { requirement_source: 3, requirement_citation: 9 },
      }),
    );
    await remove();
    expect(questions()).toHaveLength(1);
    expect(questions()[0]).toHaveAccessibleName("This file has to stay.");
    expect(questions()[0]).toHaveAccessibleDescription(
      "The bid is built on it. Three requirements came from it. If the client sent a new version, put that in its place.",
    );
    expect(focused()).toBe(button("Leave it"));
    await pressIn(questions()[0], "Replace it");
    await choose(replacer(), aFile("rfp v2.pdf"));
    expect(questions()[0]).toHaveAccessibleName("Put rfp v2.pdf in its place?");
  });

  it("keeps the question and says why, for a refusal that passes", async () => {
    await show();
    await ask();
    api.removeDocument.mockRejectedValue(refusal(409, "SUBMISSION_PACK_BUILDING"));
    await remove();
    expect(within(questions()[0]).getByRole("alert")).toHaveTextContent("once that ends");
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    api.removeDocument.mockRejectedValue(refusal(409, "DOCUMENT_SUPERSEDED"));
    await remove();
    expect(api.listDocuments).toHaveBeenCalledTimes(2);
  });

  it("looks again when no answer came, and says how it stands", async () => {
    await show();
    await ask();
    api.removeDocument.mockRejectedValue(new TypeError("Failed to fetch"));
    await remove();
    expect(within(questions()[0]).getByRole("alert")).toHaveTextContent(
      "TenderOS could not be reached. The page has looked again: the file is still there.",
    );
    api.removeDocument.mockImplementation(async () => {
      served.docs = [doc("rfp.pdf")];
      throw new TypeError("Failed to fetch");
    });
    await remove();
    expect(rows(OURS)).toEqual([]);
    expect(said).toContain("form.pdf is removed from this bid.");
  });
});

describe("What is this file?", () => {
  const radio = (name: string) => screen.getByRole("radio", { name });
  const save = () => pressIn(questions()[0], "Save");

  it("opens on what it is now, and sends nothing for the same again", async () => {
    await show();
    await press("Change rfp.pdf");
    await press("Say what it is");
    expect(screen.getAllByRole("radio")).toHaveLength(10);
    expect(radio("The tender")).toBeChecked();
    expect(focused()).toBe(radio("The tender"));
    expect(radio("Price workbook (Excel only)")).toBeDisabled();
    expect(questions()[0]).toHaveTextContent("Everyone in Example Org can open it.");
    await save();
    expect(api.setDocumentKind).not.toHaveBeenCalled();
    expect(focused()).toBe(button("Change rfp.pdf"));
  });

  it("saves another, and the file goes to its list with focus after it", async () => {
    api.listRequirements.mockResolvedValue([requirement("1", ["id-rfp.pdf"])]);
    await show();
    await press("Change rfp.pdf");
    await press("Say what it is");
    await press(radio("Another document of ours"));
    expect(questions()[0]).toHaveTextContent(
      "The one requirement TenderOS took from it needs another look. Until then it blocks the sign-off.",
    );
    const saved = ours("rfp.pdf");
    api.setDocumentKind.mockImplementation(async () => {
      served.docs = [saved, ours("form.pdf")];
      return saved;
    });
    await save();
    expect(api.setDocumentKind).toHaveBeenCalledExactlyOnceWith("id-rfp.pdf", "bidder_document");
    expect(rows(OURS)).toEqual(["form.pdf", "rfp.pdf"]);
    expect(focused()).toBe(button("Change rfp.pdf"));
    expect(said).toContain("rfp.pdf is now a document of ours.");
  });

  it("keeps the choice when it could not be saved", async () => {
    await show();
    await press("Change form.pdf");
    await press("Say what it is");
    await press(radio("Certificates"));
    api.setDocumentKind.mockRejectedValue(refusal(409, "PRICING_CHECK_RUNNING"));
    await save();
    expect(within(questions()[0]).getByRole("alert")).toHaveTextContent(
      "TenderOS is checking the pricing. Say what it is once that ends.",
    );
    expect(radio("Certificates")).toBeChecked();
  });

  it.each([
    ["admin", "Its older version changes with it, and stays closed."],
    ["commercial_reviewer", "Its older version stays closed."],
  ])("says whether this person's change moves the older version (%s)", async (role, words) => {
    // Called a CV by mistake, which closed both, and opened again.
    const [was, now] = replacedBy(ours("rates v1.xlsx", { doc_type: "resume" }), "rates.xlsx", {
      doc_type: "bidder_document",
    });
    const older = {
      ...was,
      superseded_at: "2026-12-18T04:00:00Z",
      kind_set_at: "2026-12-18T05:00:00Z",
    };
    served.docs = [doc("rfp.pdf"), older, now];
    await show({ role });
    await press("Change rates.xlsx");
    await press("Say what it is");
    await press(radio("Price workbook (Excel only)"));
    expect(within(questions()[0]).getByText(words)).toBeInTheDocument();
  });

  it("is asked in the row of a second tender nobody has named, and comes back there", async () => {
    served.docs = [doc("rfp.pdf"), doc("scope.pdf", { created_at: "2026-12-15T05:00:00Z" })];
    await show();
    const asks = screen.getAllByRole("button", { name: "Not the tender? Say what it is" });
    expect(asks).toHaveLength(1);
    expect(rowOf("scope.pdf")).toContainElement(asks[0]);
    await press(asks[0]);
    expect(questions()[0]).toHaveTextContent("What is this file?");
    await press("Leave it as it was");
    expect(focused()).toBe(button("Not the tender? Say what it is"));
  });
});

describe("adding files", () => {
  it("sends the client's with no kind, and ours as ours", async () => {
    await show();
    await choose(inputIn(section(CLIENT)), aFile("corrigendum.pdf"));
    expect(sent[0]).toMatchObject({ to: "b1", kind: undefined });
    const late = doc("corrigendum.pdf", { doc_type: "amendment", parse_status: "queued" });
    served.docs = [...served.docs, late];
    expect(section(CLIENT).querySelector("[data-upload-row]")).toHaveTextContent("corrigendum.pdf");
    expect(rows(CLIENT)).toEqual(["rfp.pdf"]);
    await sent[0].arrive(late);
    await wait(5_000);
    expect(rows(CLIENT)).toEqual(["rfp.pdf", "corrigendum.pdf"]);
    expect(document.querySelector("[data-upload-row]")).toBeNull();

    await choose(inputIn(section(OURS)), aFile("signed.pdf"));
    expect(sent[1]).toMatchObject({ to: "b1", kind: "bidder_document" });
    expect(section(OURS).querySelector("[data-upload-row]")).toHaveTextContent("signed.pdf");
  });

  it("sends an Excel file of ours as the price workbook, whatever its name", async () => {
    await show();
    await choose(inputIn(section(OURS)), aFile("Annexure_B_prices.xlsx"));
    expect(sent[0]).toMatchObject({ to: "b1", kind: "pricing_workbook" });
  });

  it("says where a file went when it is not in the list it was given to", async () => {
    await show();
    await choose(inputIn(section(CLIENT)), aFile("prices.xlsx"));
    const prices = ours("prices.xlsx", { doc_type: "pricing_workbook" });
    served.docs = [...served.docs, prices];
    await sent[0].arrive(prices);
    await wait(5_000);
    expect(rows(OURS)).toEqual(["form.pdf", "prices.xlsx"]);
    expect(section(CLIENT)).toHaveTextContent("Added, under What is ours");
    await press("Dismiss prices.xlsx");
    expect(section(CLIENT)).not.toHaveTextContent("Added");
  });

  it("keeps the line of one that was not added, with why", async () => {
    await show();
    await choose(inputIn(section(CLIENT)), aFile("notes.txt"));
    expect(sent).toEqual([]);
    const row = section(CLIENT).querySelector<HTMLElement>("[data-upload-row]")!;
    expect(row).toHaveTextContent("Not added");
    expect(within(row).queryByRole("button", { name: "Try again" })).toBeNull();
    await press("Dismiss notes.txt");
    expect(document.querySelector("[data-upload-row]")).toBeNull();
  });

  // Correction 2: adding a file must not move the page under the person.
  it("leaves the title and its button alone once the tender has been read", async () => {
    served.items = [item("Form A"), item("Form B")];
    await show();
    const before = [title().textContent, sentence()];
    await choose(inputIn(section(OURS)), aFile("signed.pdf"));
    expect([title().textContent, sentence()]).toEqual(before);
    expect(button("Go through them")).toBeInTheDocument();
  });

  it("is what the title says before a run has read", async () => {
    served.bid = bid({ id: "b1" });
    served.docs = [];
    await show();
    expect(title()).toHaveTextContent("Asha, this bid needs its documents.");
    await choose(inputIn(section(CLIENT)), aFile("rfp.pdf"));
    expect(title()).toHaveTextContent("One file is going in, Asha.");
  });

  it("says of each place whose files it takes while they are dragged", async () => {
    await show({ drag: { count: 2 } });
    expect(section(CLIENT)).toHaveTextContent("Drop here if the client sent it.");
    expect(section(OURS)).toHaveTextContent("Drop here if it is ours.");
  });

  it("shows this bid's files here and not under the header, until the page is left", async () => {
    const { unmount } = await show();
    expect([...uploadsNow().onCard]).toEqual(["b1"]);
    unmount();
    expect([...uploadsNow().onCard]).toEqual([]);
  });
});

describe("while the page is open", () => {
  const comeBack = async () => {
    await wait(10_000);
    window.dispatchEvent(new Event("focus"));
    await settle();
  };

  it("closes a question whose file somebody removed, and says so", async () => {
    await show();
    await press("Change form.pdf");
    await press("Remove it");
    served.docs = [doc("rfp.pdf")];
    await comeBack();
    expect(questions()).toEqual([]);
    expect(screen.getByText("form.pdf is no longer on the bid.")).toBeInTheDocument();
    expect(said).toContain("form.pdf is no longer on the bid.");
    expect(focused()).toBe(title());
  });

  it("keeps an open question through a read that changes nothing about it", async () => {
    await show();
    await press("Change form.pdf");
    await press("Remove it");
    served.docs = [...served.docs, doc("new.pdf")];
    await comeBack();
    expect(questions()[0]).toHaveAccessibleName("Remove form.pdf?");
    expect(rows(CLIENT)).toEqual(["rfp.pdf", "new.pdf"]);
  });

  it("says once that the tender has been read, and the words follow", async () => {
    served.bid = bid({ id: "b1", run: run() });
    served.docs = [doc("rfp.pdf", { extraction_state: "not_read", being_read: true })];
    await show();
    expect(title()).toHaveTextContent("The run is reading the tender, Asha.");
    expect(stateOf("rfp.pdf")).toBe("A run is reading it now");
    served.bid = bid({ id: "b1", run: run({ step: "running_specialists" }) });
    served.docs = [doc("rfp.pdf")];
    served.items = [item("Form A")];
    await wait(5_000);
    await wait(5_000);
    expect(stateOf("rfp.pdf")).toBe("In the bid");
    expect(title()).toHaveTextContent("Asha, one thing is still missing.");
    expect(said.filter((words) => words === "TenderOS has read the tender.")).toHaveLength(1);
  });

  it("asks nothing on a closed bid, whose files can still be changed", async () => {
    served.bid = bid({ id: "b1", status: "submitted", run: served.bid.run });
    served.docs = [doc("rfp.pdf"), doc("late.pdf", { extraction_state: "not_read" })];
    served.items = [item("Form A")];
    await show();
    expect(document.querySelector("mark")).toBeNull();
    expect(noButton(/We have it/)).toBeNull();
    expect(stateOf("late.pdf")).toBe("Not in the bid");
    expect(button("Change late.pdf")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/start a new run/i);
  });

  it("says on a signed-off bid that the sign-off stands", async () => {
    served.bid = bid({ id: "b1", run: served.bid.run, outcome: outcome("signed_off") });
    served.items = [inHand("Form A", "id-form.pdf")];
    await show();
    await press("Change form.pdf");
    await press("Remove it");
    expect(questions()[0]).toHaveTextContent(
      "The sign-off stands. A pack made before this is out of date.",
    );
  });
});
