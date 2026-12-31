import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decider, ME } from "../../gates/testGates";
import { cssRule } from "./cssRule";
import { ReviewBar } from "./ReviewBar";
import { expectBusy } from "./testBusy";

const onDecide = vi.fn();
const onDraft = vi.fn();
type Props = ComponentProps<typeof ReviewBar>;

const ASHA = decider("u-asha", "Asha Rao");
const VIKRAM = decider("u-vikram", "Vikram Menon");
const MEERA = decider("u-meera", "Meera Iyer");
const PRIYA = decider("u-priya", "Priya Nair");
const KARAN = decider("u-karan", "Karan Bhatia");
const I = decider(ME, "Pat Person");

const bar = (more: Partial<Props> = {}) => (
  <ReviewBar
    review="compliance review"
    canDecide
    allowed={["approve", "reject", "request_changes"]}
    deciders={[VIKRAM, I]}
    myId={ME}
    sendBacks={{ used: 1, most: 3 }}
    finish={{ consequence: "The team review is next." }}
    sendBack={{ question: "Send back for another check?", consequence: "It is checked again." }}
    onDraft={onDraft}
    onDecide={onDecide}
    {...more}
  >
    <b>4 of 4 reviewed.</b>
  </ReviewBar>
);

const STEPS = {
  question: "Send the bid back to a step?",
  consequence: "It runs again.",
  steps: [
    { value: "compliance", label: "Compliance" },
    { value: "team", label: "Team" },
  ],
} as const;

beforeEach(() => {
  // For half a second after a question opens or closes a press in the bar does
  // nothing.
  vi.useFakeTimers({ toFake: ["performance"] });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  onDecide.mockClear();
  onDraft.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
const buttons = () => screen.queryAllByRole("button").map((one) => one.textContent);
const pressAtOnce = (name: string) => userEvent.click(button(name));
// As a person does who has read what is there.
const press = (name: string) => {
  vi.advanceTimersByTime(600);
  return pressAtOnce(name);
};
const region = () => screen.getByRole("region", { name: "Finish the review" });
const question = (name: string) => screen.queryByRole("group", { name });
const note = () => screen.getByRole("textbox", { name: "What to look at again" });

describe("who may decide, and what", () => {
  it("offers what the review allows, stopping first and finishing last, and names the people", () => {
    render(bar());
    expect(buttons()).toEqual(["Stop the bid", "Send back", "Finish review"]);
    expect(button("Finish review")).toHaveClass("btn--primary");
    expect(button("Stop the bid")).toHaveClass("btn--text-alarm");
    expect(region()).toHaveTextContent(
      "4 of 4 reviewed. You or Vikram Menon can finish this review.",
    );
  });

  it("has only the buttons the review allows", () => {
    const { rerender } = render(bar({ allowed: ["approve"] }));
    expect(buttons()).toEqual(["Finish review"]);
    rerender(bar({ allowed: ["reject"] }));
    expect(buttons()).toEqual(["Stop the bid"]);
  });

  it("names three people at most, and counts the rest", () => {
    render(bar({ deciders: [ASHA, VIKRAM, MEERA, PRIYA, KARAN, I] }));
    expect(region()).toHaveTextContent(
      "You, Asha Rao, Vikram Menon and 3 others can finish this review.",
    );
  });

  it("has no buttons for a person who may not decide, whatever is allowed, and says who may", () => {
    const { rerender } = render(bar({ canDecide: false, deciders: [ASHA, VIKRAM, MEERA] }));
    expect(buttons()).toEqual([]);
    expect(region()).toHaveTextContent(
      "4 of 4 reviewed. Waiting on Asha Rao, Vikram Menon or Meera Iyer.",
    );
    rerender(bar({ canDecide: false, deciders: [ASHA, VIKRAM, MEERA, PRIYA, KARAN] }));
    expect(region()).toHaveTextContent(
      "Waiting on Asha Rao, Vikram Menon, Meera Iyer and 2 others.",
    );
    rerender(bar({ canDecide: false, deciders: [] }));
    expect(region()).toHaveTextContent("You can follow this review but not finish it.");
  });

  it.each([
    [3, "This run has used all 3 send-backs."],
    [1, "This run has used its one send-back."],
    [0, "This run allows no send-backs."],
  ])("says why it cannot be sent back when the run may have %i", (most, words) => {
    render(bar({ allowed: ["approve", "reject"], sendBacks: { used: most, most } }));
    expect(buttons()).toEqual(["Stop the bid", "Finish review"]);
    expect(region()).toHaveTextContent(`${words} You can finish the review or stop the bid.`);
  });

  it("says nothing of a limit while there is one left, or where none is sent back", () => {
    const { rerender } = render(bar());
    expect(region()).not.toHaveTextContent("send-back");
    // The review says what is allowed, not the count beside it.
    rerender(bar({ sendBacks: { used: 3, most: 3 } }));
    expect(buttons()).toContain("Send back");
    expect(region()).not.toHaveTextContent("send-back");
    rerender(bar({ allowed: ["approve", "reject"], sendBack: undefined, sendBacks: undefined }));
    expect(region()).not.toHaveTextContent("send-back");
  });
});

describe("finishing and stopping", () => {
  it.each([
    [
      "Finish review",
      "Finish the compliance review?",
      "The team review is next.",
      "Not yet",
      "Finish and move on",
      "approve",
    ],
    [
      "Stop the bid",
      "Stop this bid?",
      "This rejects it at this review and ends the run. Everything TenderOS found stays on the bid.",
      "Keep working",
      "Stop the bid",
      "reject",
    ],
  ])("%s asks first, on the safe button", async (opener, asks, says, safe, yes, decision) => {
    render(bar());
    await press(opener);
    expect(onDecide).not.toHaveBeenCalled();
    expect(question(asks)).toHaveAccessibleDescription(says);
    expect(buttons()).toEqual([safe, yes]);
    expect(button(safe)).toHaveFocus();

    // Both ways out, and focus goes back to the button that asked.
    await userEvent.keyboard("{Escape}");
    expect(question(asks)).toBeNull();
    expect(button(opener)).toHaveFocus();
    vi.advanceTimersByTime(600);
    await userEvent.keyboard("{Enter}");
    await press(safe);
    expect(button(opener)).toHaveFocus();

    await press(opener);
    await press(yes);
    expect(onDecide.mock.calls).toEqual([[{ decision, notes: null, waive: false }]]);
  });

  it("takes a review's own words for finishing", async () => {
    render(
      bar({ review: "final check", finish: { consequence: "It is next.", label: "Send on" } }),
    );
    await press("Finish review");
    expect(question("Finish the final check?")).not.toBeNull();
    expect(buttons()).toEqual(["Not yet", "Send on"]);
  });
});

// The second press of a double click lands on whatever stands there by then.
describe("a press in the half second after a question opens or closes", () => {
  it.each([
    ["Finish review", "Not yet", "Finish and move on"],
    ["Stop the bid", "Keep working", "Stop the bid"],
  ])("%s: neither answer is taken, and focus stays on the safe one", async (opener, safe, yes) => {
    render(bar());
    await press(opener);
    await pressAtOnce(yes);
    expect(onDecide).not.toHaveBeenCalled();
    expect(button(safe)).toHaveFocus();
    await pressAtOnce(safe);
    await userEvent.keyboard("{Enter}");
    expect(buttons()).toEqual([safe, yes]);

    vi.advanceTimersByTime(500);
    await pressAtOnce(yes);
    expect(onDecide).toHaveBeenCalledOnce();
  });

  it("Send back: it is not called empty, and focus stays in the note", async () => {
    render(bar());
    await press("Send back");
    await pressAtOnce("Send back");
    expect(note()).toHaveFocus();
    expect(note()).not.toHaveAttribute("aria-invalid");
  });

  it("holds the buttons that come back when it closes", async () => {
    render(bar());
    await press("Finish review");
    await press("Not yet");
    await pressAtOnce("Stop the bid");
    expect(buttons()).toEqual(["Stop the bid", "Send back", "Finish review"]);
    expect(button("Finish review")).toHaveFocus();

    vi.advanceTimersByTime(500);
    await pressAtOnce("Stop the bid");
    expect(question("Stop this bid?")).not.toBeNull();
  });

  // Above 760px the bar is lower without its question, and the page is under the hand.
  it("as it closes, a press on the page behind it does nothing either", async () => {
    const onRow = vi.fn();
    render(
      <>
        <button type="button" onClick={onRow}>
          A row
        </button>
        {bar()}
      </>,
    );
    await press("Send back");
    await press("Keep working");
    await pressAtOnce("A row");
    expect(onRow).not.toHaveBeenCalled();
    expect(button("Send back")).toHaveFocus();
    await press("A row");
    expect(onRow).toHaveBeenCalledOnce();
  });

  it("as it closes, the keyboard goes on at once", async () => {
    render(bar());
    await press("Finish review");
    await press("Not yet");
    await userEvent.keyboard("{Enter}");
    expect(question("Finish the compliance review?")).not.toBeNull();
    // It opened, so what is under the finger now is another question's answer.
    await userEvent.keyboard("{Enter}");
    expect(question("Finish the compliance review?")).not.toBeNull();
  });
});

// "Confirm the 34 met ones too."
describe("a box in the question that finishes", () => {
  const onTick = vi.fn();
  const withBox = (more: Partial<Props> = {}, ticked = false) =>
    bar({
      finish: { consequence: "The team is next.", box: { words: "Them too.", ticked, onTick } },
      ...more,
    });
  const box = () => screen.queryByRole("checkbox", { name: "Them too." });
  beforeEach(() => void onTick.mockClear());

  it("stands in that question alone, and says when it is ticked", async () => {
    const { rerender } = render(withBox());
    expect(box()).toBeNull();
    await press("Send back");
    expect(box()).toBeNull();
    await press("Keep working");
    await press("Finish review");
    expect(box()).not.toBeChecked();
    // Focus is on the safe button, as without one.
    expect(button("Not yet")).toHaveFocus();
    await userEvent.click(screen.getByText("Them too."));
    expect(onTick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    await userEvent.click(screen.getByText("Them too."));
    expect(onTick.mock.calls).toEqual([[true]]);
    rerender(withBox({}, true));
    expect(box()).toBeChecked();
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("cannot be changed while it is sent", () => {
    render(withBox({ sent: { decision: "approve" }, saving: true }, true));
    expect(box()).toBeDisabled();
  });

  it("is 44px high to press", () => {
    expect(cssRule("ReviewBar.css", ".review-bar__box")).toMatch(/min-height: 44px/);
  });
});

describe("sending back", () => {
  it("goes to the note, and is not sent without one", async () => {
    render(bar());
    await press("Send back");
    expect(question("Send back for another check?")).toHaveAccessibleDescription(
      "It is checked again.",
    );
    expect(note()).toHaveFocus();
    expect(note()).not.toHaveAttribute("aria-invalid");

    await press("Send back");
    expect(onDecide).not.toHaveBeenCalled();
    expect(note()).toHaveFocus();
    expect(note()).toHaveAccessibleDescription("Say what to look at again.");

    await userEvent.type(note(), "Look at p. 4.");
    expect(note()).not.toHaveAttribute("aria-invalid");
    expect(onDraft).toHaveBeenLastCalledWith("Look at p. 4.");
    await press("Send back");
    expect(onDecide.mock.calls).toEqual([
      [{ decision: "request_changes", notes: "Look at p. 4.", waive: false }],
    ]);
  });

  it("is not sent with a note that is too long", async () => {
    render(bar());
    await press("Send back");
    fireEvent.change(note(), { target: { value: "x".repeat(2001) } });
    await press("Send back");
    expect(onDecide).not.toHaveBeenCalled();
    expect(note()).toHaveFocus();
  });

  it("keeps the note through Escape, but not what was wrong with it", async () => {
    render(bar({ draft: "Written before." }));
    await press("Send back");
    expect(note()).toHaveValue("Written before.");
    await userEvent.clear(note());
    await press("Send back");
    await userEvent.keyboard("{Escape}");
    expect(button("Send back")).toHaveFocus();
    await press("Send back");
    expect(note()).not.toHaveAttribute("aria-invalid");
  });

  it("from the sign-off goes to a step: the last is proposed, and focus is on the first", async () => {
    render(bar({ sendBack: STEPS, draft: "Again." }));
    await press("Send back");
    expect(screen.getByRole("group", { name: "Send the bid back to" })).toBeVisible();
    expect(button("Compliance")).toHaveFocus();
    expect(button("Team")).toHaveAttribute("aria-pressed", "true");
    await press("Send back to Team");
    await press("Compliance");
    await press("Send back to Compliance");
    expect(onDecide.mock.calls.map(([body]) => body.send_back_to)).toEqual(["team", "compliance"]);
  });
});

describe("while it is saved, and after", () => {
  it("keeps focus on the button, and Escape does nothing", async () => {
    const { rerender } = render(bar());
    await press("Finish review");
    await press("Finish and move on");
    rerender(bar({ sent: { decision: "approve" }, saving: true }));
    expectBusy(button("Finishing..."));
    expect(button("Finishing...")).toHaveFocus();
    expect(button("Not yet")).toBeDisabled();
    await userEvent.keyboard("{Escape}{Enter}");
    expect(question("Finish the compliance review?")).not.toBeNull();
    expect(onDecide).toHaveBeenCalledOnce();

    rerender(bar({ sent: { decision: "approve" }, error: "Not saved." }));
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved.");
    expect(button("Finish and move on")).toHaveFocus();
  });

  it("opens on what was sent, for a person who comes back", () => {
    const sent = { decision: "request_changes", send_back_to: "compliance" } as const;
    render(bar({ sendBack: STEPS, sent, saving: true, draft: "Again." }));
    expectBusy(button("Sending back..."));
    expect(note()).toHaveValue("Again.");
    expect(note()).toBeDisabled();
    expect(button("Compliance")).toHaveAttribute("aria-pressed", "true");
    expect(button("Compliance")).toBeDisabled();
    expect(document.body).toHaveFocus();
  });

  it("does not show an old refusal while it saves again, or under another question", async () => {
    const refused = { sent: { decision: "approve" }, error: "Not saved." } as const;
    const { rerender } = render(bar({ ...refused, saving: true }));
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(bar(refused));
    await press("Not yet");
    await press("Stop the bid");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Their role changed as they decided, and the buttons they pressed are gone.
  it("still tells a person who may no longer decide why, and what they wrote", () => {
    const refused = {
      canDecide: false,
      deciders: [VIKRAM],
      sent: { decision: "request_changes" },
      error: "Your role cannot decide this review.",
      draft: "Look at page 40.",
    } as const;
    const { rerender } = render(bar(refused));
    expect(buttons()).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent("Your role cannot decide this review.");
    expect(region()).toHaveTextContent("Your note was not sent: Look at page 40.");
    rerender(bar({ ...refused, saving: true }));
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    render(bar({ canDecide: false }));
    expect(region()).not.toHaveTextContent("not sent");
  });

  it("tells the page as a question opens, and not as it closes", async () => {
    const onAsk = vi.fn();
    render(bar({ onAsk }));
    await press("Stop the bid");
    await press("Keep working");
    await press("Finish review");
    expect(onAsk.mock.calls).toEqual([["reject"], ["approve"]]);
  });

  it("the question is a line of its own at the section step", async () => {
    render(bar({ width: "page" }));
    expect(region()).toHaveClass("finish-bar--page");
    await press("Finish review");
    expect(region().querySelector(".review-bar__question")).toHaveTextContent(
      /^Finish the compliance review\?$/,
    );
    expect(cssRule("ReviewBar.css", ".review-bar .review-bar__question")).toContain(
      "font-size: var(--text-section)",
    );
  });

  it("can check again when nobody knows", async () => {
    const onCheckAgain = vi.fn();
    const unknown = {
      sent: { decision: "reject" },
      error: "It is not known.",
      onCheckAgain,
    } as const;
    const { rerender } = render(bar(unknown));
    await press("Check again");
    expect(onCheckAgain).toHaveBeenCalledOnce();
    rerender(bar({ ...unknown, checking: true }));
    expectBusy(button("Checking..."));
    rerender(bar({ ...unknown, onCheckAgain: undefined }));
    expect(buttons()).toEqual(["Keep working", "Stop the bid"]);
  });
});
