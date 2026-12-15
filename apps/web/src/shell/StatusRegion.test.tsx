import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { StatusRegion } from "./StatusRegion";
import { useAnnounce } from "./announce";

afterEach(() => {
  cleanup();
});

function Says({ message }: { message: string }) {
  const announce = useAnnounce();
  return (
    <button type="button" onClick={() => announce(message)}>
      {message}
    </button>
  );
}

describe("the status region", () => {
  it("is on the page, empty, before anything is said, and then holds the last message", async () => {
    const user = userEvent.setup();
    render(
      <StatusRegion>
        <Says message="Saved" />
        <Says message="Sent" />
      </StatusRegion>,
    );
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();

    await user.click(screen.getByRole("button", { name: "Saved" }));
    expect(region).toHaveTextContent(/^Saved$/);
    await user.click(screen.getByRole("button", { name: "Sent" }));
    expect(region).toHaveTextContent(/^Sent$/);
    expect(screen.getByRole("status")).toBe(region);
  });

  it("changes the page when the same words are said again, so they are spoken again", async () => {
    const user = userEvent.setup();
    render(
      <StatusRegion>
        <Says message="Saved" />
      </StatusRegion>,
    );
    const button = screen.getByRole("button", { name: "Saved" });

    await user.click(button);
    const first = screen.getByRole("status").firstChild;
    await user.click(button);

    expect(screen.getByRole("status").firstChild).not.toBe(first);
  });

  it("says nothing, and breaks nothing, outside the shell", async () => {
    const user = userEvent.setup();
    render(<Says message="Saved" />);

    await user.click(screen.getByRole("button", { name: "Saved" }));

    expect(screen.queryByRole("status")).toBeNull();
  });
});
