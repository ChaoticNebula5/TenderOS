import { describe, expect, it } from "vitest";
import type {
  BidListItemResponse,
  GateResponse,
  PermissionAction,
  SubmissionPackResponse,
} from "../api/client";
import type { DateView } from "../format/date";
import { bid } from "../home/testBids";
import { againstWords, notDownloaded, notStarted, packWords } from "./packWords";
import { PRICED, UNPRICED, approvedSignOff, pack } from "./testPack";
import { plain, said } from "./wordParts";

// What is said about the pack of a signed-off bid, to the person who sends it
// in, case by case (packCase.test.ts has the cases).

// Noon in India on Friday 18 Dec 2026, read by a person in India.
const VIEW: DateView = { now: new Date("2026-12-18T06:30:00Z"), viewerZone: "Asia/Kolkata" };
const DUE = "2027-01-08T15:00:00+05:30";
const MAY: PermissionAction[] = ["create_bid", "build_submission_pack", "view_submission_pack"];

interface Given {
  item?: BidListItemResponse;
  name?: string | null;
  may?: PermissionAction[];
  gates?: readonly GateResponse[] | null;
  gatesFailed?: boolean;
  failed?: boolean;
  making?: boolean;
}

const signed = (overrides: Partial<BidListItemResponse> = {}) =>
  bid({ submission_due_at: DUE, due_time_set: true, ...overrides });

const words = (
  one: SubmissionPackResponse | null | undefined,
  {
    item = signed(),
    name = "Asha",
    may = MAY,
    gates = [approvedSignOff()],
    gatesFailed = false,
    failed = false,
    making = false,
  }: Given = {},
) =>
  packWords({
    bid: item,
    name,
    actions: new Set(may),
    gates,
    gatesFailed,
    pack: { pack: one, failed, making },
    view: VIEW,
  });

const act = (label: string, what: string, primary = false) => ({
  kind: "act",
  words: label,
  primary,
  act: what,
});
const MARK = act("Mark as submitted", "mark_submitted");
const DOWNLOAD = act("Download the pack", "download_pack", true);

const UPLOAD =
  "TenderOS does not submit bids. Upload the pack's files on the buyer's portal before 8 Jan 2027, 15:00 IST, all but internal-about-this-pack.txt, which is for your team. Then mark it here so your team knows it went.";

describe("no pack yet", () => {
  it("asks for it to be made and sent in", () => {
    const now = words(null);
    expect(now.waiting).toBe(false);
    expect(now.line).toEqual({
      before: "It is signed off, Asha. ",
      marked: "Now send it in",
      after: ".",
    });
    expect(now.sentence).toEqual([
      "TenderOS does not submit bids. Make the pack, upload its files on the buyer's portal",
      " before ",
      { b: "8 Jan 2027, 15:00 IST" },
      ", then mark it here so your team knows it went.",
    ]);
    expect(now.buttons).toEqual([act("Make the pack", "make_pack", true), MARK]);
    expect(now.under).toBe(
      "One zip: the proposal, the compliance statement, and any résumés, pricing and forms the bid has.",
    );
    expect(now.unread).toBeNull();
    expect(now.against).toBe(false);
  });

  it("drops the name and keeps the band when the person has no first name", () => {
    expect(said(words(null, { name: null }).line)).toBe("It is signed off. Now send it in.");
  });

  it.each<[string, Partial<BidListItemResponse>]>([
    ["no deadline", { submission_due_at: null, due_time_set: false }],
    [
      "a day that has passed",
      { submission_due_at: "2026-12-17T23:59:59+05:30", due_time_set: false },
    ],
    // Earlier today: the time has come.
    ["a time that has come", { submission_due_at: "2026-12-18T10:00:00+05:30" }],
  ])("leaves the deadline out with %s", (_what, due) => {
    expect(plain(words(null, { item: signed(due) }).sentence)).toBe(
      "TenderOS does not submit bids. Make the pack, upload its files on the buyer's portal, then mark it here so your team knows it went.",
    );
    expect(plain(words(pack(), { item: signed(due) }).sentence)).toBe(
      "TenderOS does not submit bids. Upload the pack's files on the buyer's portal, all but internal-about-this-pack.txt, which is for your team. Then mark it here so your team knows it went.",
    );
  });

  it("gives the end of the day for a deadline with no time", () => {
    const item = signed({ submission_due_at: "2027-01-08T23:59:59+05:30", due_time_set: false });
    expect(words(null, { item }).sentence).toContainEqual({ b: "the end of 8 Jan 2027" });
  });

  it("offers only what the role may do", () => {
    expect(words(null, { may: ["build_submission_pack", "view_submission_pack"] }).buttons).toEqual(
      [act("Make the pack", "make_pack", true)],
    );
    expect(words(null, { may: ["create_bid"] }).buttons).toEqual([MARK]);
  });
});

describe("a pack that is ready", () => {
  it("names the file that stays behind, in the sentence itself", () => {
    const now = words(pack());
    expect(said(now.line)).toBe("It is signed off, Asha. Now send it in.");
    expect(plain(now.sentence)).toBe(UPLOAD);
    expect(now.sentence).toContainEqual({ b: "internal-about-this-pack.txt" });
    expect(now.buttons).toEqual([DOWNLOAD, MARK]);
    expect(now.under).toBe("The pack is ready. Asha Rao made it at 11:42 today.");
    expect(now.against).toBe(false);
  });

  it("says when it was made and not by whom when the name is not known", () => {
    const at = "2026-12-15T06:12:00Z";
    expect(words(pack({ built_by_name: null, built_at: at })).under).toBe(
      "The pack is ready. It was made on 15 Dec.",
    );
  });

  it("says when TenderOS cannot compare it", () => {
    expect(plain(words(pack({ state: "sign_off_unrecorded" })).sentence)).toBe(
      `${UPLOAD} TenderOS cannot compare this pack with what was signed off, so read it through first.`,
    );
  });
});

describe("a pack that is out of date", () => {
  const UNTIL = " You have until 8 Jan 2027, 15:00 IST to send it in.";
  const old = (overrides: Partial<SubmissionPackResponse> = {}) =>
    pack({ up_to_date: false, ...overrides });

  it("asks for it to be made again, and keeps the old one at hand", () => {
    const now = words(old());
    expect(now.line).toEqual({
      before: "It is signed off, Asha. ",
      marked: "Make the pack again",
      after: ".",
    });
    expect(now.buttons).toEqual([
      act("Make it again", "make_pack", true),
      MARK,
      { ...act("Download the old one", "download_pack"), text: true },
    ]);
    expect(now.under).toBeNull();
  });

  it.each<[string, SubmissionPackResponse, Given, string]>([
    [
      "the bid changed",
      old(),
      {},
      "The bid changed after Asha Rao made the pack at 11:42 today, so that one is out of date. TenderOS compares the new one with what Meera Iyer signed off.",
    ],
    [
      "the bid changed, with no names",
      old({ built_by_name: null, sign_off: { ...pack().sign_off!, decided_by_name: null } }),
      {},
      "The bid changed after the pack was made at 11:42 today, so that one is out of date. TenderOS compares the new one with what was signed off.",
    ],
    [
      "it was made before the sign-off",
      old({ state: "not_signed_off", sign_off: null }),
      {},
      "The pack was made before the sign-off, so it says it is not signed off. Make it again to send the signed-off one.",
    ],
    [
      "it was made for an earlier sign-off",
      old(),
      { gates: [approvedSignOff({ gate_id: "a later one" })] },
      "The pack was made for an earlier sign-off. Make it again for the one Meera Iyer gave on 16 Dec.",
    ],
    [
      "it was made for an earlier sign-off, with no name",
      old(),
      { gates: [approvedSignOff({ gate_id: "a later one", decided_by_name: null })] },
      "The pack was made for an earlier sign-off. Make it again for the one that counts now.",
    ],
    [
      "the reviews could not be read",
      old(),
      { gates: null, gatesFailed: true },
      "The pack is out of date.",
    ],
  ])("says why: %s", (_what, one, given, why) => {
    expect(plain(words(one, given).sentence)).toBe(`${why}${UNTIL}`);
  });

  it("does not say the bid changed when it may not have", () => {
    const others = [
      words(old({ state: "not_signed_off" })),
      words(old(), { gates: [approvedSignOff({ gate_id: "a later one" })] }),
      words(old(), { gates: null, gatesFailed: true }),
    ];
    for (const { sentence } of others) expect(plain(sentence)).not.toMatch(/bid changed/i);
  });
});

describe("a pack that is not as it was signed off", () => {
  const changed = (...changed_files: string[]) =>
    pack({ state: "changed_since_sign_off", changed_files });
  const REST =
    ", or ask for a second look. Then upload the pack's files before 8 Jan 2027, 15:00 IST, all but internal-about-this-pack.txt, which is for your team.";

  it.each<[string, SubmissionPackResponse, string, string]>([
    [
      "one part",
      changed("proposal.docx"),
      "Asha, read the proposal again before you send it in.",
      "The proposal changed after Meera Iyer signed the bid off on 16 Dec. The pack has it as it is now. Read it again",
    ],
    [
      "two",
      changed("proposal.docx", "compliance-statement.xlsx"),
      "Asha, read these two again before you send it in.",
      "The proposal and the compliance statement changed after Meera Iyer signed the bid off on 16 Dec. The pack has them as they are now. Read them again",
    ],
    [
      "five of six",
      changed(
        "proposal.docx",
        "compliance-statement.xlsx",
        "team.xlsx",
        "evidence-index.xlsx",
        "submission-documents.xlsx",
      ),
      "Asha, read these five again before you send it in.",
      "The proposal, the compliance statement, the team, the evidence list and the submission forms changed after Meera Iyer signed the bid off on 16 Dec. The pack has them as they are now. Read them again",
    ],
    [
      "all of them, in a bid with no pricing",
      {
        ...changed(
          "proposal.docx",
          "compliance-statement.xlsx",
          "team.xlsx",
          "evidence-index.xlsx",
          "submission-documents.xlsx",
        ),
        entries: UNPRICED,
      },
      "Asha, read the whole pack again before you send it in.",
      "Every part of the pack changed after Meera Iyer signed the bid off on 16 Dec. It has them as they are now. Read it again",
    ],
  ])("%s", (_what, one, line, sentence) => {
    const now = words(one);
    expect(said(now.line)).toBe(line);
    expect(plain(now.sentence)).toBe(`${sentence}${REST}`);
    expect(now.sentence).toContainEqual({ b: "internal-about-this-pack.txt" });
    expect(now.buttons).toEqual([DOWNLOAD, MARK]);
    expect(now.under).toBe("Asha Rao made it at 11:42 today.");
    expect(now.against).toBe(true);
  });

  it("starts with a capital when the person has no first name", () => {
    expect(said(words(changed("team.xlsx"), { name: null }).line)).toBe(
      "Read the team again before you send it in.",
    );
  });

  it("reads well with nobody's name on the sign-off", () => {
    const one = {
      ...changed("team.xlsx"),
      sign_off: { ...pack().sign_off!, decided_by_name: null, decided_at: null },
    };
    expect(plain(words(one).sentence)).toMatch(
      /^The team changed after the bid was signed off\. The pack has it as it is now\./,
    );
    expect(againstWords(one).note).toBeNull();
  });

  it("has a row for each part, and who signed what it is held against", () => {
    const one = { ...changed("proposal.docx", "pricing/"), entries: PRICED };
    expect(againstWords(one)).toEqual({
      rows: [
        { label: "Proposal", changed: true, value: "Changed since" },
        { label: "Compliance statement", changed: false, value: "As signed" },
        { label: "Team", changed: false, value: "As signed" },
        { label: "Evidence", changed: false, value: "As signed" },
        { label: "Submission forms", changed: false, value: "As signed" },
        { label: "Pricing", changed: true, value: "Changed since" },
      ],
      note: "Signed off by Meera Iyer, 16 Dec 2026, 16:20 IST.",
    });
  });
});

describe("while a pack is being made", () => {
  const UNDER = "You can leave this page. The pack will be here when you come back.";

  it("keeps the line, the sentence and the button that was pressed", () => {
    for (const one of [null, pack({ up_to_date: false })]) {
      const before = words(one);
      const now = words(one, { making: true });
      expect(now.line).toEqual(before.line);
      expect(now.sentence).toEqual(before.sentence);
      // The same words, so the same element: focus stays on it.
      expect(now.buttons).toEqual([before.buttons[0], MARK]);
      expect(now.under).toBe(UNDER);
    }
  });

  it("shows another person's build in place of the download", () => {
    expect(words(pack(), { making: true }).buttons).toEqual([
      act("Make the pack", "make_pack", true),
      MARK,
    ]);
  });
});

describe("a read that failed", () => {
  it("the first: still says what to do and which file stays behind", () => {
    const now = words(undefined, { failed: true });
    expect(now.waiting).toBe(false);
    expect(said(now.line)).toBe("It is signed off, Asha. Now send it in.");
    expect(plain(now.sentence)).toBe(UPLOAD);
    expect(now.buttons).toEqual([MARK]);
    expect(now.unread).toBe("The pack could not be read just now.");
  });

  it("a later one: keeps what it says, and says it may be out of date", () => {
    expect(words(pack(), { failed: true })).toEqual({
      ...words(pack()),
      unread: "The pack may have changed. It could not be read again just now.",
    });
    expect(words(null, { failed: true })).toEqual({
      ...words(null),
      unread: "The pack could not be read just now.",
    });
  });

  it("waits for the first answer", () => {
    expect(words(undefined).waiting).toBe(true);
    // The cause of an old pack is in the reviews.
    expect(words(pack({ up_to_date: false }), { gates: null }).waiting).toBe(true);
  });
});

describe("a press that did nothing", () => {
  it.each<[number | null, number | null, string]>([
    [
      null,
      null,
      "TenderOS did not answer, so it is not known whether the pack is being made. Trying again is safe.",
    ],
    [403, null, "The pack was not made. Your role here can no longer make it."],
    [429, 40, "The pack was not made. TenderOS is busy. Try again in 40 seconds."],
    [500, null, "The pack was not made. TenderOS had a problem (500). Try again."],
  ])("making, %s", (status, wait, why) => {
    expect(notStarted(status, wait)).toBe(why);
  });

  it.each<[number | null, number | null, string]>([
    [null, null, "TenderOS did not answer, so the pack was not downloaded. Try again."],
    [403, null, "Your role here can no longer download the pack."],
    [
      404,
      null,
      "TenderOS could not find the pack's file. Make the pack again on the sign-off page.",
    ],
    [429, null, "TenderOS is busy, so the pack was not downloaded. Try again in a minute."],
    [502, null, "TenderOS had a problem getting the pack (502). Try again."],
  ])("downloading, %s", (status, wait, why) => {
    expect(notDownloaded(status, wait)).toBe(why);
  });
});
