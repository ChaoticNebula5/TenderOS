import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

import { useDisclosure } from "./useDisclosure";

// What the account menu and "Jump to" share. What each of them adds is in its
// own tests.

afterEach(cleanup);

let hasFocus: () => boolean = () => false;
function Whole() {
  const panel = useDisclosure();
  hasFocus = panel.hasFocus;
  return (
    <>
      <div {...panel.wholeProps}>
        <button {...panel.buttonProps}>Open it</button>
        {panel.open && (
          <div id={panel.panelId}>
            <button type="button">One</button>
            <button type="button">Two</button>
          </div>
        )}
      </div>
      <p>Plain text</p>
      <button type="button">Another</button>
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const isOpen = () => screen.queryByRole("button", { name: "One" }) !== null;

async function opened() {
  const user = userEvent.setup();
  render(<Whole />);
  await user.click(button("Open it"));
  expect(isOpen()).toBe(true);
  return user;
}

it("says on its button whether it is open, and what it opens", async () => {
  const user = await opened();
  expect(button("Open it")).toHaveAttribute("aria-expanded", "true");
  const panel = document.getElementById(button("Open it").getAttribute("aria-controls")!);
  expect(panel).toContainElement(button("One"));
  await user.click(button("Open it"));
  expect(isOpen()).toBe(false);
  expect(button("Open it")).toHaveAttribute("aria-expanded", "false");
  expect(button("Open it")).not.toHaveAttribute("aria-controls");
});

it("is walked into by Tab, and closes as Tab leaves it", async () => {
  const user = await opened();
  await user.tab();
  expect(button("One")).toHaveFocus();
  await user.tab();
  expect(isOpen()).toBe(true);
  await user.tab();
  expect(button("Another")).toHaveFocus();
  expect(isOpen()).toBe(false);
});

it("closes on Escape from inside it, with focus on the button", async () => {
  const user = await opened();
  await user.tab();
  await user.keyboard("{Escape}");
  expect(isOpen()).toBe(false);
  expect(button("Open it")).toHaveFocus();
});

it("takes no Escape while it is closed", async () => {
  const user = userEvent.setup();
  render(<Whole />);
  await user.click(button("Another"));
  await user.keyboard("{Escape}");
  expect(button("Another")).toHaveFocus();
});

it("closes at a press elsewhere, on plain text too, and not at one inside", async () => {
  const user = await opened();
  await user.click(button("Two"));
  expect(isOpen()).toBe(true);
  await user.click(screen.getByText("Plain text"));
  expect(isOpen()).toBe(false);
});

it("stays open when focus goes nowhere, as when the window is left", async () => {
  const user = await opened();
  await user.tab();
  expect(hasFocus()).toBe(true);
  act(() => button("One").blur());
  expect(hasFocus()).toBe(false);
  expect(isOpen()).toBe(true);
});
