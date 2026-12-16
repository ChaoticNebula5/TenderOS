import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { nextAfter } from "./nextAfter";
import { Queue } from "./Queue";
import type { QueueHandle, QueueItem } from "./Queue";

describe("nextAfter", () => {
  const ids = ["a", "b", "c", "d"];
  const all = () => true;

  it.each([
    ["the one after", "b", all, "c"],
    ["round to the first after the last", "d", all, "a"],
    ["past those it may not be", "b", (id: string) => id === "a", "a"],
    ["never itself", "b", (id: string) => id === "b", null],
    ["none", "b", () => false, null],
    ["the first, for an id that is not there", "x", all, "a"],
  ])("%s", (_name, from, accepts, next) => {
    expect(nextAfter(ids, from, accepts)).toBe(next);
  });

  it("is null for an empty queue", () => {
    expect(nextAfter([], "a", all)).toBeNull();
  });
});

const item = (id: string, more?: Partial<QueueItem>): QueueItem => ({
  id,
  code: id.toUpperCase(),
  text: `Text of ${id}`,
  state: { tone: "slate", label: "Partly met" },
  ...more,
});
const ITEMS = [item("a"), item("b"), item("c"), item("d")];
const row = (id: string) => screen.getByRole("button", { name: new RegExp(`^${id}\\b`, "i") });
const stops = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.tabIndex === 0)
    .map((button) => button.querySelector("b")!.textContent);

// Which width the page says it has.
const atWidth = (oneColumn: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 760px)" && oneColumn,
  }));

beforeEach(() => {
  atWidth(false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Queue", () => {
  const show = (props?: Partial<Parameters<typeof Queue>[0]>) => {
    const onOpen = vi.fn();
    const element = (more?: Partial<Parameters<typeof Queue>[0]>) => (
      <Queue
        heading="4 need your judgement"
        items={ITEMS}
        currentId="b"
        onOpen={onOpen}
        emptyWords="Nothing is left."
        {...props}
        {...more}
      />
    );
    const { container, rerender } = render(element());
    return { container, onOpen, update: (more: typeof props) => rerender(element(more)) };
  };

  it("is a list with its heading's name, and says which item is open", () => {
    show();
    const list = screen.getByRole("list", { name: "4 need your judgement" });
    expect(list).toHaveAccessibleDescription("Use the arrow keys to move between items.");
    expect(list.children).toHaveLength(4);
    expect(row("b")).toHaveAttribute("aria-current", "true");
    expect(row("a")).not.toHaveAttribute("aria-current");
  });

  it("reads a row out in full, and says what was done with it", () => {
    show({
      items: [item("a", { where: "p. 67", note: "Mandatory", done: "Confirmed" })],
    });
    expect(row("a")).toHaveAccessibleName("A · p. 67 Mandatory Text of a Partly met Confirmed");
    expect(row("a").querySelector("svg.queue-row__check")).not.toBeNull();
  });

  it("says Set aside in place of the state, and strikes the text out", () => {
    show({ items: [item("a", { setAside: true })] });
    expect(row("a")).toHaveAccessibleName("A Text of a Set aside");
    expect(row("a")).toHaveClass("queue-row--set-aside");
    expect(cssRule("Queue.css", ".queue-row--set-aside .queue-row__text")).toContain(
      "text-decoration: line-through;",
    );
  });

  it("opens a row on a press and with Enter", async () => {
    const { onOpen } = show();
    await userEvent.click(row("c"));
    row("d").focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpen.mock.calls).toEqual([["c"], ["d"]]);
  });

  it("is one Tab stop: the open item, or the first when none is", () => {
    const { update } = show();
    expect(stops()).toEqual(["B"]);
    update({ currentId: null });
    expect(stops()).toEqual(["A"]);
    update({ currentId: "gone" });
    expect(stops()).toEqual(["A"]);
  });

  it("moves with the arrow keys, Home and End, and stops at each end", async () => {
    const { onOpen } = show();
    row("b").focus();
    for (const [key, at] of [
      ["ArrowDown", "c"],
      ["End", "d"],
      ["ArrowDown", "d"],
      ["ArrowUp", "c"],
      ["Home", "a"],
      ["ArrowUp", "a"],
    ]) {
      await userEvent.keyboard(`{${key}}`);
      expect(row(at), key).toHaveFocus();
      // Tab comes back to where the person was.
      expect(stops(), key).toEqual([at.toUpperCase()]);
    }
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("goes back to the open item as the Tab stop when focus leaves", async () => {
    show();
    row("b").focus();
    await userEvent.keyboard("{End}{Tab}");
    expect(document.body).toHaveFocus();
    expect(stops()).toEqual(["B"]);
  });

  it("keeps the page still for its own keys, and leaves a browser's shortcuts alone", () => {
    show();
    const press = (key: string, more?: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...more,
      });
      act(() => {
        row("b").dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    act(() => row("b").focus());
    expect(press("ArrowDown")).toBe(true);
    act(() => row("b").focus());
    for (const held of ["altKey", "ctrlKey", "metaKey"]) {
      expect(press("ArrowDown", { [held]: true }), held).toBe(false);
      expect(row("b"), held).toHaveFocus();
    }
    expect(press("PageDown")).toBe(false);
  });

  describe("when the row with focus goes", () => {
    const without = (...gone: string[]) => ITEMS.filter(({ id }) => !gone.includes(id));

    it("gives focus to the row that takes its place", () => {
      const { update } = show();
      act(() => row("c").focus());
      update({ items: without("c") });
      expect(row("d")).toHaveFocus();
      expect(stops()).toEqual(["D"]);
    });

    it("gives it to the first after the last", () => {
      const { update } = show();
      act(() => row("d").focus());
      update({ items: without("d") });
      expect(row("a")).toHaveFocus();
    });

    it("gives it to the next of those still there", () => {
      const { update } = show();
      act(() => row("b").focus());
      update({ items: without("b", "c") });
      expect(row("d")).toHaveFocus();
    });

    it("gives it to a new row when none of the old ones are left", () => {
      const { update } = show();
      act(() => row("b").focus());
      update({ items: [item("x"), item("y")] });
      expect(row("x")).toHaveFocus();
    });

    it("gives it to the heading when the queue is empty", () => {
      const { update } = show();
      act(() => row("b").focus());
      update({ items: [] });
      expect(screen.getByRole("heading", { name: "4 need your judgement" })).toHaveFocus();
      expect(screen.getByText("Nothing is left.")).toBeInTheDocument();
    });
  });

  it("leaves focus where it is when another row goes, or when it is elsewhere", () => {
    const { update } = show();
    act(() => row("b").focus());
    update({ items: ITEMS.slice(0, 3) });
    expect(row("b")).toHaveFocus();

    act(() => row("b").blur());
    update({ items: ITEMS.slice(0, 1) });
    expect(document.body).toHaveFocus();
  });

  it("does not take focus from what the page gave it to in the same change", () => {
    function Page({ items }: { items: QueueItem[] }) {
      const note = useRef<HTMLParagraphElement>(null);
      useLayoutEffect(() => {
        if (items.length < 4) note.current!.focus();
      }, [items]);
      return (
        <>
          <Queue heading="Left" items={items} currentId="b" onOpen={() => {}} emptyWords="None." />
          <p ref={note} tabIndex={-1}>
            Somebody else confirmed it.
          </p>
        </>
      );
    }
    const { rerender } = render(<Page items={ITEMS} />);
    act(() => row("b").focus());
    rerender(<Page items={ITEMS.slice(2)} />);
    expect(screen.getByText("Somebody else confirmed it.")).toHaveFocus();
  });

  describe("moveTo", () => {
    function Page({ handle, items }: { handle: React.Ref<QueueHandle>; items: QueueItem[] }) {
      const heading = useRef<HTMLHeadingElement>(null);
      return (
        <>
          <Queue
            ref={handle}
            heading="4 left"
            items={items}
            currentId="b"
            onOpen={() => {}}
            emptyWords="Nothing is left."
            itemHeading={heading}
          />
          <h3 ref={heading} tabIndex={-1}>
            The open item
          </h3>
        </>
      );
    }

    it.each([
      ["beside the work, to the row", false, "c", () => row("c")],
      [
        "above the work, to the open item's heading",
        true,
        "c",
        () => screen.getByRole("heading", { name: "The open item" }),
      ],
      [
        "with nothing left, to the queue's heading",
        false,
        null,
        () => screen.getByRole("heading", { name: "4 left" }),
      ],
      [
        "with nothing left and above the work, to the queue's heading too",
        true,
        null,
        () => screen.getByRole("heading", { name: "4 left" }),
      ],
      [
        "to a row that is not there, to the queue's heading",
        false,
        "gone",
        () => screen.getByRole("heading", { name: "4 left" }),
      ],
    ])("%s", (_name, oneColumn, to, target) => {
      atWidth(oneColumn);
      const handle = createRef<QueueHandle>();
      render(<Page handle={handle} items={ITEMS} />);
      act(() => handle.current!.moveTo(to));
      expect(target()).toHaveFocus();
    });

    it("goes to the same row twice", () => {
      const handle = createRef<QueueHandle>();
      render(<Page handle={handle} items={ITEMS} />);
      act(() => handle.current!.moveTo("c"));
      act(() => row("a").focus());
      act(() => handle.current!.moveTo("c"));
      expect(row("c")).toHaveFocus();
    });
  });
});
