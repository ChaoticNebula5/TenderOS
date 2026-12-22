import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startSession } from "../api/client";
import { AppRoutes } from "../App";
import { AuthProvider } from "../auth/AuthContext";
import { accessTokenOf } from "../auth/testPeople";
import { expectBusy } from "../components/ui/testBusy";
import { roleWords } from "../format/role";
import {
  answer,
  doneAndLost,
  fakeServer,
  lost,
  refusal,
  ROLE_TABLE,
} from "../organisation/testServer";
import type { FakeOrganisation } from "../organisation/testServer";

// The Organisation page in the real app: its routes, shell, session and client,
// with a made-up server behind fetch. organisation.spec.ts does the main paths
// against the real api.

const ORG = "org-1";
const MEMBERS = `/organizations/${ORG}/members`;
const ADD = `POST /organizations/${ORG}/memberships`;
const ASHA = { id: "u-asha", name: "Asha Rao", email: "asha@example.com" };
const MEERA = { id: "u-meera", name: "Meera Iyer", email: "meera@example.com" };
const VIKRAM = { id: "u-vikram", name: "Vikram Menon", email: "vikram@example.com" };

let server: ReturnType<typeof fakeServer>;

function konark(roles: Record<string, string>): FakeOrganisation {
  return { id: ORG, name: "Konark Infra Systems", roles };
}
const asha = (roles: Record<string, string>): FakeOrganisation => ({
  id: "org-2",
  name: "Asha's own",
  roles,
});
const TWO_ADMINS = { [ASHA.id]: "admin", [MEERA.id]: "admin", [VIKRAM.id]: "approver" };
const ONE_ADMIN = { [ASHA.id]: "admin", [MEERA.id]: "bid_manager", [VIKRAM.id]: "approver" };

function serve(...organisations: FakeOrganisation[]) {
  server = fakeServer({ ...ASHA }, [MEERA, VIKRAM], organisations);
  vi.stubGlobal("fetch", server.fetch);
}
async function open() {
  render(
    <MemoryRouter initialEntries={["/organisation"]}>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { level: 1 });
  return userEvent.setup();
}
async function openWithList(...organisations: FakeOrganisation[]) {
  serve(...organisations);
  const user = await open();
  await row(Object.keys(organisations[0].roles).length > 1 ? "Meera Iyer" : "Asha Rao (you)");
  await screen.findByRole("table");
  return user;
}

const row = async (name: string) => (await screen.findByText(name)).closest("li")!;
const rowNow = (name: string) => screen.queryByText(name)?.closest("li") ?? null;
const roleList = (name: string) => screen.getByRole("combobox", { name: `Role of ${name}` });
const button = (name: string, within_: HTMLElement = document.body) =>
  within(within_).getByRole("button", { name });
const noButton = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
const status = () =>
  screen.getAllByRole("status").find((one) => one.classList.contains("visually-hidden"))!;
// Seen, and not only announced.
const notice = (words: string | RegExp) => screen.findByText(words, { selector: ".notice *" });
// The page's own words about the person, which take focus.
const pageNotice = () => document.querySelector(".page-notice");

// The server does it at once, and its answer waits until the test lets it go.
function hold() {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  return {
    answer: async (real: () => Response) => {
      const answer = real();
      await held;
      return answer;
    },
    letGo: () => act(async () => letGo()),
  };
}

beforeEach(() => {
  startSession(accessTokenOf(ASHA.id));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("what an admin sees", () => {
  it("is everyone with their email, and a control for each thing an admin does", async () => {
    await openWithList(konark(TWO_ADMINS));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Konark Infra Systems");
    expect(document.title).toBe("Konark Infra Systems, TenderOS");
    expect(screen.getByText(/^3 people in this organisation\. Only admins change/)).toBeVisible();
    for (const { name, email } of [MEERA, VIKRAM]) {
      const person = (await row(name))!;
      expect(person).toHaveTextContent(email);
      expect(button("Remove", person)).toHaveAccessibleDescription(name);
    }
    expect(roleList("Vikram Menon")).toHaveDisplayValue("Approver");
    // Every role, in the api's order.
    const offered = within(roleList("Vikram Menon")).getAllByRole("option");
    expect(offered.map((one) => one.textContent)).toEqual(
      ROLE_TABLE.map((one) => roleWords(one.role)),
    );
    expect(button("Leave", await row("Asha Rao (you)"))).toBeVisible();
    expect(screen.getByRole("heading", { name: "Add someone" })).toBeVisible();
    expect(screen.queryByText(/Ask /, { selector: ".organisation__head p" })).toBeNull();
  });

  it("is what an only admin cannot do, in words, with no control that is off", async () => {
    await openWithList(konark(ONE_ADMIN));

    const mine = await row("Asha Rao (you)");
    expect(mine).toHaveTextContent(
      "You are the only admin, so you cannot leave or change your role. " +
        "Make someone else an admin first.",
    );
    expect(within(mine).queryByRole("button")).toBeNull();
    expect(within(mine).queryByRole("combobox")).toBeNull();
    expect(roleList("Meera Iyer")).toBeEnabled();
  });

  it("says who they are alone with, and what to do about it", async () => {
    await openWithList(konark({ [ASHA.id]: "admin" }));
    expect(screen.getByText(/^1 person in this organisation\./)).toBeVisible();
    expect(screen.getByText("Only you are here")).toBeVisible();
  });
});

describe("what everyone else sees", () => {
  it.each([
    "approver",
    "bid_manager",
    "commercial_reviewer",
    "proposal_writer",
    "solution_architect",
    "talent_reviewer",
  ])("%s: names and roles, who to ask, and no control", async (role) => {
    await openWithList(konark({ [ASHA.id]: role, [MEERA.id]: "admin", [VIKRAM.id]: "admin" }));

    expect(await row("Meera Iyer")).toHaveTextContent(/^MIMeera IyerAdmin$/);
    expect(screen.getByText(/Ask Meera Iyer or Vikram Menon\.$/)).toBeVisible();
    for (const control of ["Remove", "Leave", "Save role", "Add"]) noButton(control);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Add someone" })).toBeNull();
    expect(screen.queryByText(/@example\.com/)).toBeNull();
    // Theirs as much as an admin's.
    expect(screen.getByRole("heading", { name: "What each role can do" })).toBeVisible();
    expect(button("Save name")).toBeVisible();
    expect(button("Dark")).toBeVisible();
    expect(button("Sign out")).toBeVisible();
  });
});

describe("changing a role", () => {
  it("saves nothing until Save role, and then says so and goes back to the list", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    const list = roleList("Meera Iyer");
    await user.selectOptions(list, "proposal_writer");
    await user.selectOptions(list, "admin");
    expect(list).toHaveAccessibleDescription("Not saved yet");
    expect(server.organisations[0].roles[MEERA.id]).toBe("bid_manager");

    const held = hold();
    server.instead(`PATCH ${MEMBERS}/${MEERA.id}`, held.answer);
    await user.click(button("Save role"));
    expectBusy(button("Saving..."));
    expect(list).toBeDisabled();
    await held.letGo();

    expect(await notice("Meera Iyer is now an admin.")).toBeVisible();
    expect(status()).toHaveTextContent("Meera Iyer is now an admin.");
    expect(roleList("Meera Iyer")).toHaveDisplayValue("Admin");
    expect(roleList("Meera Iyer")).toHaveFocus();
    noButton("Save role");
    // There is another admin now, so the only one is not locked any more.
    expect(button("Leave")).toBeVisible();
  });

  it("offers nothing to save once the old role is picked again", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    await user.selectOptions(roleList("Meera Iyer"), "approver");
    await user.selectOptions(roleList("Meera Iyer"), "bid_manager");
    noButton("Save role");
    expect(roleList("Meera Iyer")).not.toHaveAccessibleDescription();
  });

  it("drops a pick made against a role that somebody else has changed since", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    await user.selectOptions(roleList("Meera Iyer"), "proposal_writer");
    server.organisations[0].roles[MEERA.id] = "talent_reviewer";

    await user.click(button("Remove", await row("Vikram Menon")));
    await user.click(button("Remove", screen.getByRole("group", { name: /^Remove Vikram/ })));

    expect(
      await screen.findByText(
        "Their role changed to Talent reviewer. Pick again if you still want to change it.",
      ),
    ).toBeVisible();
    expect(roleList("Meera Iyer")).toHaveDisplayValue("Talent reviewer");
    noButton("Save role");
    await user.selectOptions(roleList("Meera Iyer"), "proposal_writer");
    expect(screen.queryByText(/^Their role changed/)).toBeNull();
  });

  it.each([
    ["no answer came and it was not made", lost, "No answer came, and the list still shows their"],
    ["there were too many tries", () => answer(429), "Too many tries. Wait a minute"],
  ])("keeps the pick, and says why, when %s", async (_what, instead, words) => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead(`PATCH ${MEMBERS}/${MEERA.id}`, instead);
    await user.selectOptions(roleList("Meera Iyer"), "approver");
    await user.click(button("Save role"));

    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(button("Save role")).toHaveFocus();
    expect(roleList("Meera Iyer")).toHaveDisplayValue("Approver");

    await user.click(button("Save role"));
    expect(await notice("Meera Iyer is now an approver.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says it was saved when only the answer was lost", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead(`PATCH ${MEMBERS}/${MEERA.id}`, doneAndLost);
    await user.selectOptions(roleList("Meera Iyer"), "approver");
    await user.click(button("Save role"));
    expect(await notice("Meera Iyer is now an approver.")).toBeVisible();
  });

  it("says it is not known when the list cannot be read either", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead(`PATCH ${MEMBERS}/${MEERA.id}`, lost);
    server.instead(`GET ${MEMBERS}`, lost);
    await user.selectOptions(roleList("Meera Iyer"), "approver");
    await user.click(button("Save role"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "TenderOS could not be reached, so it is not known whether this was saved. Try again.",
    );
    expect(screen.getByText(/^This list may be out of date/)).toBeVisible();
    await user.click(button("Try again"));
    await waitFor(() => expect(screen.queryByText(/^This list may be out/)).toBeNull());
    expect(screen.getByRole("heading", { name: "Members" })).toHaveFocus();
  });

  it("leaves focus with a person who has moved on while it was saved", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    const held = hold();
    server.instead(`PATCH ${MEMBERS}/${MEERA.id}`, held.answer);
    await user.selectOptions(roleList("Meera Iyer"), "approver");
    await user.click(button("Save role"));
    await user.click(screen.getByLabelText("Email"));
    await held.letGo();

    expect(await notice("Meera Iyer is now an approver.")).toBeVisible();
    expect(screen.getByLabelText("Email")).toHaveFocus();
  });
});

describe("removing someone", () => {
  const ask = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(button("Remove", await row(name)));
    return screen.getByRole("group", { name: `Remove ${name}?` });
  };

  it("asks first, and Keep them removes nobody", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    const question = await ask(user, "Meera Iyer");
    expect(await row("Meera Iyer")).toContainElement(question);
    expect(question).toHaveAccessibleDescription(
      "They lose access at their next request. Their decisions and edits stay in each bid's " +
        "history, with their name.",
    );
    expect(button("Keep them")).toHaveFocus();

    await user.click(button("Keep them"));
    expect(screen.queryByRole("group", { name: /^Remove/ })).toBeNull();
    expect(button("Remove", await row("Meera Iyer"))).toHaveFocus();
    expect(server.sent(`DELETE ${MEMBERS}/${MEERA.id}`)).toBe(0);
  });

  it("keeps the row until the answer, then goes to the next person", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    const held = hold();
    server.instead(`DELETE ${MEMBERS}/${MEERA.id}`, held.answer);
    await user.click(button("Remove", await ask(user, "Meera Iyer")));
    expectBusy(button("Removing..."));
    expect(rowNow("Meera Iyer")).not.toBeNull();

    await held.letGo();
    expect(await notice("Meera Iyer was removed.")).toBeVisible();
    expect(rowNow("Meera Iyer")).toBeNull();
    expect(roleList("Vikram Menon")).toHaveFocus();
    expect(status()).toHaveTextContent("Meera Iyer was removed.");
    expect(screen.getByText(/^2 people/)).toBeVisible();
  });

  it("does not bring them back with an older list that answers late", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    // A new name has the list read again, and that answer is slow.
    const held = hold();
    server.instead(`GET ${MEMBERS}`, held.answer);
    await user.type(screen.getByLabelText("Your name, as others see it"), "!");
    await user.click(button("Save name"));
    await notice("Your name is saved.");

    await user.click(button("Remove", await ask(user, "Meera Iyer")));
    expect(await notice("Meera Iyer was removed.")).toBeVisible();
    await held.letGo();
    expect(rowNow("Meera Iyer")).toBeNull();
    expect(screen.getByText(/^2 people/)).toBeVisible();
  });

  it("says so when they had already gone", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    const question = await ask(user, "Meera Iyer");
    delete server.organisations[0].roles[MEERA.id];
    await user.click(button("Remove", question));

    expect(await screen.findByRole("alert")).toHaveTextContent("Meera Iyer was already removed.");
    expect(rowNow("Meera Iyer")).toBeNull();
    expect(screen.getByRole("heading", { name: "Members" })).toHaveFocus();
  });

  it("keeps the question open with the reason, which is gone when it is asked again", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead(`DELETE ${MEMBERS}/${MEERA.id}`, lost);
    const question = await ask(user, "Meera Iyer");
    await user.click(button("Remove", question));

    expect(await within(question).findByRole("alert")).toHaveTextContent(
      "No answer came, and the list still shows them. Try again.",
    );
    await user.click(button("Keep them"));
    expect(screen.queryByRole("alert")).toBeNull();
    await ask(user, "Meera Iyer");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the only admin, when the list on screen is old", () => {
  it("is told after the press that nothing was changed, and the row locks", async () => {
    const user = await openWithList(konark(TWO_ADMINS));
    server.organisations[0].roles[MEERA.id] = "approver";
    await user.click(button("Leave"));
    await user.click(button("Leave", screen.getByRole("group", { name: /^Leave/ })));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing was changed, because you are now the only admin.",
    );
    const mine = await row("Asha Rao (you)");
    expect(mine).toHaveTextContent("You are the only admin");
    expect(within(mine).queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading", { name: "Members" })).toHaveFocus();
  });
});

describe("an admin who is not one any more", () => {
  it("is told, and shown what a member sees", async () => {
    const user = await openWithList(konark(TWO_ADMINS));
    await user.selectOptions(roleList("Vikram Menon"), "bid_manager");
    server.organisations[0].roles[ASHA.id] = "approver";
    await user.click(button("Save role"));

    await waitFor(() =>
      expect(pageNotice()).toHaveTextContent(
        "You are no longer an admin here. Nothing was changed.",
      ),
    );
    expect(pageNotice()).toHaveFocus();
    expect(screen.queryByRole("combobox")).toBeNull();
    noButton("Remove");
    await waitFor(() => expect(screen.queryByText(/@example\.com/)).toBeNull());
    expect(server.organisations[0].roles[VIKRAM.id]).toBe("approver");
    expect(screen.queryByText(/server's own words/)).toBeNull();
  });

  it("is shown the organisation they are left with when they were removed", async () => {
    const user = await openWithList(konark(TWO_ADMINS), asha({ [ASHA.id]: "admin" }));
    await user.type(screen.getByLabelText("Email"), "new@example.com");
    await user.selectOptions(screen.getByLabelText("Role"), "approver");
    delete server.organisations[0].roles[ASHA.id];
    await user.click(button("Add"));

    expect(await screen.findByRole("heading", { level: 1, name: "Asha's own" })).toBeVisible();
    expect(pageNotice()).toHaveTextContent(
      "You are no longer in Konark Infra Systems. Nothing was changed. You are now in Asha's own.",
    );
  });
});

describe("changing one's own role", () => {
  it("asks first, and then shows what a member sees", async () => {
    const user = await openWithList(konark(TWO_ADMINS));
    await user.selectOptions(roleList("Asha Rao"), "approver");
    await user.click(button("Save role"));
    const question = screen.getByRole("group", { name: "Stop being an admin?" });
    expect(question).toHaveAccessibleDescription(
      "You will be an approver here. Only another admin can change it back.",
    );
    expect(server.sent(`PATCH ${MEMBERS}/${ASHA.id}`)).toBe(0);
    await user.click(button("Stay admin"));
    expect(button("Save role")).toHaveFocus();

    // Nor does a second press of it, with the question open, answer the question.
    await user.dblClick(button("Save role"));
    expect(screen.getByRole("group", { name: "Stop being an admin?" })).toBeVisible();
    expect(server.sent(`PATCH ${MEMBERS}/${ASHA.id}`)).toBe(0);
    await user.click(button("Change my role"));
    await waitFor(() => expect(pageNotice()).toHaveTextContent("You are now an approver here."));
    expect(pageNotice()).toHaveFocus();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/Ask Meera Iyer\.$/)).toBeVisible();
  });
});

describe("leaving", () => {
  async function leave(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button("Leave"));
    const question = screen.getByRole("group", { name: "Leave Konark Infra Systems?" });
    const words = question.textContent;
    await user.click(button("Leave", question));
    return words;
  }

  it("says which organisation is next, and shows it", async () => {
    const user = await openWithList(konark(TWO_ADMINS), asha({ [ASHA.id]: "admin" }));
    expect(await leave(user)).toContain(
      "You lose access to its bids at once. You will then be in Asha's own.",
    );

    expect(await screen.findByRole("heading", { level: 1, name: "Asha's own" })).toBeVisible();
    expect(pageNotice()).toHaveTextContent(
      "You left Konark Infra Systems. You are now in Asha's own.",
    );
    expect(pageNotice()).toHaveFocus();
    expect(document.title).toBe("Asha's own, TenderOS");
    expect(await screen.findByText(/^1 person/)).toBeVisible();
    // The list of the one they left is not theirs to read any more.
    expect(server.sent(`GET ${MEMBERS}`)).toBe(1);
  });

  it("is known from who the person is now, when the answer was lost", async () => {
    const user = await openWithList(konark(TWO_ADMINS), asha({ [ASHA.id]: "admin" }));
    server.instead(`DELETE ${MEMBERS}/${ASHA.id}`, doneAndLost);
    await leave(user);
    await waitFor(() => expect(pageNotice()).toHaveTextContent("You left Konark Infra Systems."));
  });

  it("the only one leaves the person signed in, with their account and how to be added", async () => {
    const user = await openWithList(konark(TWO_ADMINS));
    expect(await leave(user)).toContain(
      "You will be in no organisation until an admin adds you to one.",
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "You are not in an organisation" }),
    ).toBeVisible();
    expect(pageNotice()).toHaveTextContent(
      "You left Konark Infra Systems. You are in no organisation now.",
    );
    expect(screen.getByText("asha@example.com")).toBeVisible();
    expect(document.title).toBe("Organisation, TenderOS");
    expect(button("Save name")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Members" })).toBeNull();

    await user.click(button("Check again"));
    expect(await notice("You are still in none.")).toBeVisible();
    server.organisations[0].roles[ASHA.id] = "approver";
    await user.click(button("Check again"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Konark Infra Systems" }),
    ).toBeVisible();
  });
});

describe("adding someone", () => {
  const email = () => screen.getByLabelText("Email");
  const role = () => screen.getByLabelText("Role");
  const add = async (
    user: ReturnType<typeof userEvent.setup>,
    address: string,
    as = "approver",
  ) => {
    if (address) await user.type(email(), address);
    if (as) await user.selectOptions(role(), as);
    await user.click(button("Add"));
  };
  const onlyAsha = () => konark({ [ASHA.id]: "admin", [MEERA.id]: "bid_manager" });

  it("starts with no role, and asks for what is missing without sending anything", async () => {
    const user = await openWithList(onlyAsha());
    expect(role()).toHaveDisplayValue("Choose a role");
    await add(user, "", "");
    expect(email()).toHaveAccessibleDescription("Enter their email.");
    expect(role()).toHaveAccessibleDescription("Choose a role.");
    expect(email()).toHaveFocus();

    await add(user, VIKRAM.email, "");
    expect(email()).not.toHaveAccessibleDescription();
    expect(role()).toHaveFocus();
    expect(server.sent(ADD)).toBe(0);
  });

  it("adds them, empties the form, and says that they have to be told", async () => {
    const user = await openWithList(onlyAsha());
    const held = hold();
    server.instead(ADD, held.answer);
    await add(user, VIKRAM.email);
    expectBusy(button("Adding..."));
    await held.letGo();

    const words =
      "Vikram Menon is now here as an approver. TenderOS does not email them, so tell them. " +
      "They pick this organisation in their account menu.";
    expect(await notice(words)).toBeVisible();
    expect(status()).toHaveTextContent(words);
    expect(rowNow("Vikram Menon")).not.toBeNull();
    expect(email()).toHaveValue("");
    expect(role()).toHaveValue("");
    expect(button("Add")).toHaveFocus();
  });

  it.each([
    [
      "nobody has signed up with it",
      "nobody@example.com",
      "No TenderOS account uses this email. Ask them to sign up first. " +
        "If they have, check the spelling and the capital letters.",
    ],
    ["they are here", MEERA.email, "Meera Iyer is already here, as a bid manager."],
    ["it is their own", ASHA.email, "That is your own email. You are already here."],
  ])("says why at the email when %s", async (_what, address, words) => {
    const user = await openWithList(onlyAsha());
    await add(user, address);
    await waitFor(() => expect(email()).toHaveAccessibleDescription(words));
    expect(email()).toHaveFocus();
    expect(email()).toHaveValue(address);
  });

  it("says why at the email when it is not a whole address", async () => {
    const user = await openWithList(onlyAsha());
    server.instead(ADD, () => answer(422, { detail: [{ msg: "value is not valid" }] }));
    await add(user, "vikram@company");
    await waitFor(() =>
      expect(email()).toHaveAccessibleDescription(
        "Enter the whole address, such as name@company.in.",
      ),
    );
  });

  it("names a person somebody else has just added", async () => {
    const user = await openWithList(onlyAsha());
    server.organisations[0].roles[VIKRAM.id] = "talent_reviewer";
    await add(user, VIKRAM.email);
    await waitFor(() =>
      expect(email()).toHaveAccessibleDescription(
        "Vikram Menon is already here, as a talent reviewer.",
      ),
    );
    expect(rowNow("Vikram Menon")).not.toBeNull();
  });

  it("knows them by an address whose capitals differ after the @", async () => {
    const user = await openWithList(onlyAsha());
    server.instead(ADD, () => refusal(409, "ALREADY_MEMBER"));
    await add(user, "meera@EXAMPLE.com");
    await waitFor(() => expect(email()).toHaveAccessibleDescription(/^Meera Iyer is already here/));
  });

  it.each([
    ["no answer came", lost, "No answer came, and they are not in the list. Try again."],
    ["there were too many tries", () => answer(429), "Too many tries. Wait a minute"],
  ])("keeps what was typed, and says why, when %s", async (_what, instead, words) => {
    const user = await openWithList(onlyAsha());
    server.instead(ADD, instead);
    await add(user, VIKRAM.email);
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(email()).toHaveValue(VIKRAM.email);
    expect(role()).toHaveDisplayValue("Approver");
  });

  it("says it was done when only the answer was lost", async () => {
    const user = await openWithList(onlyAsha());
    server.instead(ADD, doneAndLost);
    await add(user, VIKRAM.email);
    expect(await notice(/^Vikram Menon is now here/)).toBeVisible();
  });
});

describe("loading, and what could not be loaded", () => {
  it("shows the organisation at once, and the account, before the list", async () => {
    serve(konark(ONE_ADMIN));
    const held = hold();
    server.instead(`GET ${MEMBERS}`, held.answer);
    await open();
    const heading = screen.getByRole("heading", { name: "Members" });
    expect(heading.closest("section")).toHaveAttribute("aria-busy", "true");
    expect(button("Save name")).toBeVisible();
    await held.letGo();
    await row("Asha Rao (you)");
    expect(heading.closest("section")).toHaveAttribute("aria-busy", "false");
  });

  it("says that the members could not be loaded, and tries again", async () => {
    serve(konark(ONE_ADMIN));
    server.instead(`GET ${MEMBERS}`, () => answer(500), lost);
    const user = await open();
    expect(await screen.findByText("Members could not be loaded.")).toBeVisible();
    // Fails once more: said again, and the button is still there.
    await user.click(button("Try again"));
    await waitFor(() => expect(status()).toHaveTextContent("Members could not be loaded."));
    await user.click(button("Try again"));
    expect(await row("Vikram Menon")).toBeVisible();
    expect(document.querySelector(".notice")).toBeNull();
    expect(screen.getByRole("heading", { name: "Members" })).toHaveFocus();
  });

  it("without the roles, nobody can be added or changed, and can still be removed", async () => {
    serve(konark(ONE_ADMIN));
    server.instead("GET /auth/role-permissions", () => answer(500));
    const user = await open();
    const meera = await row("Meera Iyer");
    expect(meera).toHaveTextContent("Bid manager");
    expect(button("Remove", meera)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(await screen.findByText(/so no one can be added or changed yet/)).toBeVisible();
    noButton("Add");

    await user.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(await screen.findByRole("combobox", { name: "Role" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Add someone" })).toHaveFocus();
    expect(roleList("Meera Iyer")).toBeVisible();
    noButton("Try again");
  });
});

describe("what each role can do", () => {
  it("is the served table, with who can start a bid", async () => {
    await openWithList(konark(ONE_ADMIN));
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    const cells = rows.map((one) => [...one.children].map((cell) => cell.textContent).join(" | "));
    expect(cells).toEqual([
      "Bid manager | Requirements, cost check, compliance, team, pricing, final check | Yes | Yes",
      "Solution architect | Requirements, compliance | No | Yes",
      "Talent reviewer | Team | No | Yes",
      "Commercial reviewer | Pricing | Yes | No",
      "Proposal writer | Requirements | No | No",
      "Approver | Cost check, compliance, team, pricing, final check, sign-off | Yes | No",
      "Admin | Every review, and who is in the organisation | Yes | Yes",
    ]);
    expect(
      screen.getByText(/Only a bid manager or an admin can start a bid\. One person holds/),
    ).toBeVisible();
    expect(screen.getByRole("region", { name: "What each role can do" })).toHaveAttribute(
      "data-scroll-x",
    );
  });
});

describe("your name", () => {
  const box = () => screen.getByLabelText("Your name, as others see it");
  const HELP = "It is the same in every organisation you are in.";

  it("is saved, and shown in the header and the list", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    await user.clear(box());
    await user.type(box(), "  Asha Rao-Iyer ");
    await user.click(button("Save name"));

    expect(await notice("Your name is saved.")).toBeVisible();
    expect(status()).toHaveTextContent("Your name is saved.");
    expect(box()).toHaveValue("Asha Rao-Iyer");
    expect(button("AR, account: Asha Rao-Iyer")).toBeVisible();
    expect(await screen.findByText("Asha Rao-Iyer (you)")).toBeVisible();
  });

  it("is not sent when it breaks the rule, and the field says why", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    await user.clear(box());
    await user.click(button("Save name"));
    expect(box()).toHaveAccessibleDescription(`${HELP} Enter your name.`);
    expect(box()).toHaveFocus();
    expect(server.sent("PATCH /auth/me")).toBe(0);
  });

  it.each([
    ["the api refuses it", () => answer(422), "TenderOS cannot use this name."],
    ["there were too many tries", () => answer(429), "Too many tries."],
    ["no answer came", lost, "Your name was not saved. Try again."],
  ])("keeps what was typed, and says why, when %s", async (_what, instead, words) => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead("PATCH /auth/me", instead);
    await user.type(box(), "!");
    await user.click(button("Save name"));
    await waitFor(() => expect(box()).toHaveAccessibleDescription(expect.stringContaining(words)));
    expect(box()).toHaveValue("Asha Rao!");
    expect(screen.queryByText("Your name is saved.")).toBeNull();
  });

  it("is saved when only the answer was lost", async () => {
    const user = await openWithList(konark(ONE_ADMIN));
    server.instead("PATCH /auth/me", doneAndLost);
    await user.type(box(), "!");
    await user.click(button("Save name"));
    expect(await notice("Your name is saved.")).toBeVisible();
  });
});

describe("the organisation being worked in, and the account panel", () => {
  const LIST = "Organisation you are working in";
  const page = () => screen.getByRole("main");

  it("changes on this page without leaving it, and the list keeps focus", async () => {
    const user = await openWithList(konark(ONE_ADMIN), asha({ [ASHA.id]: "approver" }));
    const list = within(page()).getByRole("combobox", { name: LIST });
    expect(list).toHaveAccessibleDescription(
      "Choosing one shows it here. TenderOS remembers the one you last picked.",
    );
    const held = hold();
    server.instead("GET /organizations/org-2/members", held.answer);
    await user.selectOptions(list, "org-2");

    expect(screen.getByRole("heading", { level: 1, name: "Asha's own" })).toBeVisible();
    expect(status()).toHaveTextContent("Now in Asha's own");
    expect(list).toHaveFocus();
    // The last one's people are not shown under this one's name meanwhile.
    expect(rowNow("Meera Iyer")).toBeNull();
    await held.letGo();
    expect(await screen.findByText(/^1 person/)).toBeVisible();
  });

  it("takes what was said about another organisation off the page, for good", async () => {
    const user = await openWithList(konark(TWO_ADMINS), asha({ [ASHA.id]: "admin" }));
    await user.selectOptions(roleList("Asha Rao"), "approver");
    await user.click(button("Save role"));
    await user.click(button("Change my role"));
    await waitFor(() => expect(pageNotice()).not.toBeNull());

    const list = () => within(page()).getByRole("combobox", { name: LIST });
    await user.selectOptions(list(), "org-2");
    expect(pageNotice()).toBeNull();
    // It took no focus on its way out either.
    expect(list()).toHaveFocus();
    await user.selectOptions(list(), ORG);
    expect(pageNotice()).toBeNull();
  });

  it("is reached from the account panel, which closes and marks it as the page shown", async () => {
    const user = await openWithList(konark(ONE_ADMIN), asha({ [ASHA.id]: "admin" }));
    const account = button("AR, account: Asha Rao");
    const link = () => screen.getByRole("link", { name: "Organisation and your account" });
    await user.click(screen.getByRole("link", { name: "Talent" }));
    await user.click(account);
    expect(link()).not.toHaveAttribute("aria-current");
    await user.click(link());
    expect(await screen.findByRole("heading", { name: "Members" })).toBeVisible();
    expect(account).toHaveAttribute("aria-expanded", "false");
    expect(account).toHaveFocus();
    await user.click(account);
    expect(link()).toHaveAttribute("aria-current", "page");
  });

  it("switched in the panel over this page, the panel still closes on the next page", async () => {
    const user = await openWithList(konark(ONE_ADMIN), asha({ [ASHA.id]: "admin" }));
    const account = button("AR, account: Asha Rao");
    await user.click(account);
    const panel = document.querySelector<HTMLElement>(".account__panel")!;
    await user.selectOptions(within(panel).getByRole("combobox", { name: LIST }), "org-2");
    expect(screen.getByRole("heading", { level: 1, name: "Asha's own" })).toBeVisible();
    expect(account).toHaveAttribute("aria-expanded", "true");

    await user.click(within(panel).getByRole("link", { name: "Organisation and your account" }));
    expect(account).toHaveAttribute("aria-expanded", "false");
  });
});

it("Sign out ends the session from this page", async () => {
  const user = await openWithList(konark(ONE_ADMIN));
  await user.click(button("Sign out", screen.getByRole("main")));
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(server.sent("POST /auth/logout")).toBe(1);
  // The organisation's name has left the tab with the page.
  expect(document.title).toBe("Sign in, TenderOS");
});
