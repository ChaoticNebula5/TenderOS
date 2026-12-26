import { useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Confirm } from "./Confirm";
import { cssRule } from "./cssRule";
import { expectBusy } from "./testBusy";

afterEach(() => {
  cleanup();
});

const remove = () => screen.getByRole("button", { name: "Remove Vikram Menon" });
const keep = () => screen.getByRole("button", { name: "Keep them" });
const box = () => screen.queryByRole("group", { name: "Remove Vikram Menon?" });

// A member row as Organisation will have it: Remove stays on the page while the
// question is open under it.
function Row({
  busy = false,
  error = null,
  onConfirm = () => {},
}: {
  busy?: boolean;
  error?: string | null;
  onConfirm?: (close: () => void) => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="text-alarm" onClick={() => setAsking(true)}>
        Remove Vikram Menon
      </Button>
      {asking && (
        <Confirm
          question="Remove Vikram Menon?"
          confirmLabel="Remove"
          busyLabel="Removing..."
          keepLabel="Keep them"
          busy={busy}
          error={error}
          onConfirm={() => onConfirm(() => setAsking(false))}
          onKeep={() => setAsking(false)}
        >
          They lose access on their next click.
        </Confirm>
      )}
      <Button>Add</Button>
    </>
  );
}

describe("Confirm", () => {
  it("is a group named by its question and described by what happens", async () => {
    render(<Row />);
    await userEvent.setup().click(remove());
    expect(box()).toHaveAccessibleDescription("They lose access on their next click.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows why it is asked again over the question, and keeps its name and description", () => {
    const why = "Its run moved on while this was open, so this is a new question.";
    render(
      <Confirm
        question="Remove Vikram Menon?"
        why={why}
        confirmLabel="Remove"
        busyLabel="Removing..."
        keepLabel="Keep them"
        onConfirm={() => {}}
        onKeep={() => {}}
      >
        They lose access on their next click.
      </Confirm>,
    );
    expect(box()).toHaveTextContent(new RegExp(`^${why}`));
    // The caller has it read out: here it would be heard twice.
    expect(box()).toHaveAccessibleDescription("They lose access on their next click.");
  });

  it("opens with focus on the safe button, and Tab goes on through it and out", async () => {
    const user = userEvent.setup();
    render(<Row />);
    await user.click(remove());
    expect(keep()).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Remove" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();
    expect(box()).not.toBeNull();
  });

  it.each([
    ["the safe button", "{Enter}"],
    ["Escape", "{Escape}"],
  ])("closes by %s without confirming, and focus goes back to the opener", async (_by, key) => {
    const user = userEvent.setup();
    const confirmed = vi.fn();
    render(<Row onConfirm={confirmed} />);
    await user.click(remove());
    await user.keyboard(key);
    expect(box()).toBeNull();
    expect(remove()).toHaveFocus();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("gives focus back when the confirmed action closes it too", async () => {
    const user = userEvent.setup();
    render(<Row onConfirm={(close) => close()} />);
    await user.click(remove());
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(box()).toBeNull();
    expect(remove()).toHaveFocus();
  });

  it("leaves focus where it is when it had already moved on", async () => {
    const user = userEvent.setup();
    let finish = () => {};
    render(<Row onConfirm={(close) => (finish = close)} />);
    await user.click(remove());
    await user.click(screen.getByRole("button", { name: "Remove" }));
    // The action is still running, and the person goes on with something else.
    await user.tab();
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();

    // Not even for a moment: React would put focus back on Add by itself, but a
    // screen reader would have read the other button out.
    const visited = vi.fn();
    remove().addEventListener("focus", visited);
    act(() => finish());
    expect(box()).toBeNull();
    expect(visited).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();
  });

  it("while it works: says so, keeps focus, and cannot be closed or pressed again", async () => {
    const user = userEvent.setup();
    const confirmed = vi.fn();
    const { rerender } = render(<Row onConfirm={confirmed} />);
    await user.click(remove());
    await user.click(screen.getByRole("button", { name: "Remove" }));
    rerender(<Row onConfirm={confirmed} busy />);

    const working = screen.getByRole("button", { name: "Removing..." });
    expectBusy(working);
    expect(working).toHaveFocus();
    expect(keep()).toBeDisabled();
    await user.keyboard("{Enter}{Escape}");
    expect(box()).not.toBeNull();
    expect(confirmed).toHaveBeenCalledTimes(1);
  });

  it("says why when it is refused, and stays open", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Row />);
    await user.click(remove());
    rerender(<Row error="You are the only admin." />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^You are the only admin\.$/);
    expect(box()).not.toBeNull();
  });

  it.each([
    ["alarm", "btn--destructive", "--alarm-soft"],
    ["neutral", "btn--primary", "--sunk"],
  ] as const)("%s has its own button and ground", (tone, button, ground) => {
    render(
      <Confirm
        question="Sign off a bid that is not ready?"
        tone={tone}
        confirmLabel="Sign off"
        busyLabel="Signing off..."
        keepLabel="Cancel"
        onConfirm={() => {}}
        onKeep={() => {}}
      >
        You are accepting 2 open issues.
      </Confirm>,
    );
    expect(screen.getByRole("button", { name: "Sign off" })).toHaveClass(button);
    expect(screen.getByRole("group")).toHaveClass(`confirm--${tone}`);
    expect(cssRule("Confirm.css", `.confirm--${tone}`)).toBe(`background: var(${ground});`);
  });
});
