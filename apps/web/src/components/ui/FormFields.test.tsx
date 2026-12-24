import { createRef, useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { PasswordField, SelectField, TextAreaField, TextField } from "./FormFields";
import type { PasswordSight } from "./FormFields";

afterEach(() => {
  cleanup();
});

type Words = { label: string; help?: string; error?: string; disabled?: boolean };

// The three fields behave alike, so each test runs on all three.
const FIELDS: [string, string, (words: Words) => React.ReactElement][] = [
  ["TextField", "textbox", (words) => <TextField {...words} />],
  [
    "SelectField",
    "combobox",
    (words) => (
      <SelectField {...words}>
        <option>Bid manager</option>
      </SelectField>
    ),
  ],
  ["TextAreaField", "textbox", (words) => <TextAreaField {...words} />],
];

describe.each(FIELDS)("%s", (_name, role, field) => {
  it("is named by its label alone, with no description and no error of its own", () => {
    render(field({ label: "Email" }));
    const control = screen.getByRole(role, { name: "Email" });
    expect(screen.getByLabelText("Email")).toBe(control);
    expect(control).not.toHaveAttribute("aria-describedby");
    expect(control).not.toHaveAttribute("aria-invalid");
  });

  it("is described by its help, then its error, and says it is wrong", () => {
    render(field({ label: "Email", help: "The one they signed up with.", error: "Not found." }));
    const control = screen.getByRole(role, { name: "Email" });
    expect(control).toHaveAccessibleDescription("The one they signed up with. Not found.");
    expect(control).toHaveAttribute("aria-invalid", "true");
  });

  it("has help without an error", () => {
    render(field({ label: "Email", help: "The one they signed up with." }));
    const control = screen.getByRole(role, { name: "Email" });
    expect(control).toHaveAccessibleDescription("The one they signed up with.");
    expect(control).not.toHaveAttribute("aria-invalid");
  });

  it("can be disabled", () => {
    render(field({ label: "Email", disabled: true }));
    expect(screen.getByRole(role, { name: "Email" })).toBeDisabled();
  });

  it("keeps two of itself apart on one page", () => {
    render(
      <>
        {field({ label: "Email", error: "Not found." })}
        {field({ label: "Role" })}
      </>,
    );
    expect(screen.getByLabelText("Email")).not.toBe(screen.getByLabelText("Role"));
    expect(screen.getByLabelText("Role")).not.toHaveAccessibleDescription();
  });
});

describe("PasswordField", () => {
  function Password({ onSight = () => {}, ...words }: Partial<Words> & { onSight?: Seen }) {
    const [sight, setSight] = useState<PasswordSight>("away");
    return (
      <>
        <PasswordField
          label="Password"
          {...words}
          sight={sight}
          onSight={(next) => {
            onSight(next);
            setSight(next);
          }}
        />
        <button>Elsewhere</button>
      </>
    );
  }
  type Seen = (sight: PasswordSight) => void;
  const field = () => screen.getByLabelText("Password");
  const show = () => screen.getByRole("button", { name: "Show" });

  it("is named by its label alone, and its button is described by it", () => {
    render(<Password help="At least 15 characters." error="Too short." />);
    expect(field()).toHaveAccessibleName("Password");
    expect(field()).toHaveAccessibleDescription("At least 15 characters. Too short.");
    expect(field()).toHaveAttribute("type", "password");
    expect(show()).toHaveAccessibleDescription("Password");
    expect(show()).toHaveAttribute("type", "button");
  });

  it("says where the person is, and hides what was shown once they leave", async () => {
    const seen = vi.fn<Seen>();
    render(<Password onSight={seen} />);
    const user = userEvent.setup();

    await user.click(field());
    expect(seen.mock.calls.flat()).toEqual(["hidden"]);

    await user.click(show());
    expect(field()).toHaveAttribute("type", "text");
    // A mouse press leaves the caret where it was.
    expect(field()).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(field()).toHaveAttribute("type", "password");

    // By keyboard, from the field to its button: still in it.
    await user.tab();
    expect(show()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(field()).toHaveAttribute("type", "text");
    await user.tab();
    expect(screen.getByText("Elsewhere")).toHaveFocus();
    expect(field()).toHaveAttribute("type", "password");
    expect(seen.mock.calls.flat()).toEqual(["hidden", "shown", "hidden", "shown", "away"]);
  });

  it("takes the person to the field when the button is pressed first", async () => {
    render(<Password />);
    await userEvent.setup().click(show());
    expect(field()).toHaveAttribute("type", "text");
    expect(field()).toHaveFocus();
  });

  // Shown, it is a text field, and a phone treats it as one.
  it("is never corrected, given a capital or checked for spelling, hidden or shown", async () => {
    render(<Password />);
    const leftAsTyped = () => {
      expect(field()).toHaveAttribute("spellcheck", "false");
      expect(field()).toHaveAttribute("autocapitalize", "none");
      expect(field()).toHaveAttribute("autocorrect", "off");
    };
    leftAsTyped();
    await userEvent.setup().click(show());
    expect(field()).toHaveAttribute("type", "text");
    leftAsTyped();
  });
});

describe("the fields", () => {
  it("pass the control's own attributes, its events and a ref through", async () => {
    const changed = vi.fn();
    const ref = createRef<HTMLInputElement>();
    render(
      <TextField label="Email" type="email" ref={ref} onChange={(e) => changed(e.target.value)} />,
    );
    await userEvent.setup().type(screen.getByLabelText("Email"), "a");
    expect(changed).toHaveBeenCalledExactlyOnceWith("a");
    expect(ref.current).toBe(screen.getByLabelText("Email"));
    expect(ref.current).toHaveAttribute("type", "email");
  });

  it("can keep a list's label to its name, out of sight", () => {
    render(
      <SelectField label="Role of Meera Iyer" hideLabel>
        <option>Approver</option>
      </SelectField>,
    );
    expect(screen.getByRole("combobox", { name: "Role of Meera Iyer" })).toBeVisible();
    expect(screen.getByText("Role of Meera Iyer")).toHaveClass("visually-hidden", { exact: true });
  });

  it("bring the whole text area into view when Tab arrives, and not on a click or a letter", async () => {
    const scroll = vi.fn();
    render(<TextAreaField label="Reason" />);
    const area = screen.getByLabelText("Reason");
    // jsdom has no layout, and no scrollIntoView.
    area.scrollIntoView = scroll;
    const user = userEvent.setup();

    await user.click(area);
    await user.keyboard("a");
    expect(scroll).not.toHaveBeenCalled();

    area.blur();
    await user.tab();
    expect(area).toHaveFocus();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  });

  it("says a text field is optional in its label, so in its name too", () => {
    render(
      <>
        <TextField label="Bid name" />
        <TextField label="Client" optional />
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Bid name" })).toBeVisible();
    const client = screen.getByRole("textbox", { name: "Client (optional)" });
    expect(screen.getByLabelText("Client (optional)")).toBe(client);
    expect(screen.getByText("(optional)")).toHaveClass("form-field__optional", { exact: true });
    expect(cssRule("FormFields.css", ".form-field__optional")).toBe("font-weight: 400;");
  });

  it("describes a text field by words elsewhere too, after its help and before its error", () => {
    render(
      <>
        <TextField
          label="Due date"
          help="As on the notice."
          error="This date is not complete."
          describedBy="said"
        />
        <TextField label="Time" describedBy="said" />
        <p id="said">12 days from now</p>
      </>,
    );
    expect(screen.getByLabelText("Due date")).toHaveAccessibleDescription(
      "As on the notice. 12 days from now This date is not complete.",
    );
    expect(screen.getByLabelText("Time")).toHaveAccessibleDescription("12 days from now");
    expect(screen.getByLabelText("Time")).not.toHaveAttribute("aria-invalid");
  });

  it("are as high as a button, outlined in the control line, and in alarm when wrong", () => {
    const control = cssRule("FormFields.css", ".form-field .form-field__control");
    expect(control).toContain("min-height: var(--button-height)");
    expect(control).toContain("border: 1px solid var(--control-border)");
    expect(
      cssRule("FormFields.css", '.form-field .form-field__control[aria-invalid="true"]'),
    ).toContain("border-color: var(--alarm)");
  });
});
