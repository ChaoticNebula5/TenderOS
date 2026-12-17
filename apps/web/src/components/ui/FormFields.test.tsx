import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cssRule } from "./cssRule";
import { SelectField, TextAreaField, TextField } from "./FormFields";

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

  it("are as high as a button, outlined in the control line, and in alarm when wrong", () => {
    const control = cssRule("FormFields.css", ".form-field .form-field__control");
    expect(control).toContain("min-height: var(--button-height)");
    expect(control).toContain("border: 1px solid var(--control-border)");
    expect(
      cssRule("FormFields.css", '.form-field .form-field__control[aria-invalid="true"]'),
    ).toContain("border-color: var(--alarm)");
  });
});
