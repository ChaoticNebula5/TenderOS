import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";

import * as apiClient from "../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  MergeRequirementsRequest,
  OperationResponse,
  PatchRequirementRequest,
  RequirementDetailResponse,
  SplitRequirementRequest,
} from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { accessTokenOf, membership, person } from "../auth/testPeople";
import { GateDecisions } from "../gates/GateDecisions";
import { bid, run } from "../home/testBids";
import { forgetRoleTable } from "../organisation/roleTableOnce";
import { Requirements } from "../routes/Requirements";
import { AnnounceContext } from "../shell/announce";
import {
  ASHA,
  NOW,
  ROLES,
  actionsOf,
  openReview,
  operation,
  requirement,
} from "./testRequirements";

// Tests only: the real Requirements page in front of an api that answers from
// `served` and takes each change as the real one does. A test file has to stand
// in for the api's calls itself (vi.mock works only in the file it is written
// in); startPage() then gives each one its answer.
//
// The clock is faked, because the page's own reads are ten seconds apart.

export const REVIEWING = run({
  status: "waiting_for_human",
  step: "awaiting_requirement_review",
  started_at: "2026-12-19T04:00:00Z",
});

// What the api would answer now.
export const served: {
  bid: BidListItemResponse;
  all: RequirementDetailResponse[];
  gates: GateResponse[];
  docs: DocumentResponse[];
  operations: OperationResponse[];
} = { bid: bid(), all: [], gates: [], docs: [], operations: [] };

export const said: string[] = [];
const api = vi.mocked(apiClient);

// The run's stream, held by hand: `message()` is a word from it.
export const streams: { message: () => Promise<void> }[] = [];
class HeldEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = HeldEventSource.OPEN;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor() {
    streams.push({
      message: async () => {
        await act(async () => this.onmessage?.(new MessageEvent("message", { data: "{}" })));
        await settle();
      },
    });
    queueMicrotask(() => this.onopen?.(new Event("open")));
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.readyState = HeldEventSource.CLOSED;
  }
}

// As the list serves them: with no text of a place and no reasoning.
const inList = ({ citations, check_reasoning, ...one }: RequirementDetailResponse) => {
  void check_reasoning;
  return { ...one, citations: citations?.map((each) => ({ ...each, text: undefined })) };
};

const one = (id: string) => {
  const found = served.all.find((each) => each.id === id);
  if (found === undefined) throw new apiClient.ApiError(404, {});
  return found;
};

// What the api makes of a change (requirement_service.py), as far as the page
// shows it.
export function change(
  id: string,
  body: PatchRequirementRequest,
  by: { id: string; name: string } = ASHA,
): RequirementDetailResponse {
  const before = one(id);
  const at = new Date().toISOString();
  const { action, ...fields } = body;
  const what =
    action === "reject"
      ? "set_aside"
      : action === "restore"
        ? "brought_back"
        : action === "confirm"
          ? "confirmed"
          : "changed";
  const after: RequirementDetailResponse = {
    ...before,
    ...(Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value != null),
    ) as Partial<RequirementDetailResponse>),
    last_review: { what, user_id: by.id, display_name: by.name, at },
    rejected_at: action === "reject" ? at : action === "restore" ? null : before.rejected_at,
    needs_look: action === "reject" || action === "restore" ? before.needs_look : null,
    human_reviewed: true,
    source_marked_at: null,
    source_mark_reason: null,
    updated_at: at,
  };
  served.all = served.all.map((each) => (each.id === id ? after : each));
  return after;
}

const nextCode = (code: string) => {
  const prefix = code.split("-")[0];
  const numbers = served.all
    .map((each) => each.display_code.split("-"))
    .filter(([its]) => its === prefix)
    .map(([, number]) => Number(number));
  return `${prefix}-${String(Math.max(...numbers) + 1).padStart(3, "0")}`;
};

const refuse = (code: string) => {
  throw new apiClient.ApiError(409, { error: { code } });
};

// The first part is the requirement itself. Each later one is new, at the end of
// the list, looked at, with nobody's name and no compliance answer.
export function split(
  id: string,
  { expected_text, new_items: items }: SplitRequirementRequest,
  by: { id: string; name: string } = ASHA,
): RequirementDetailResponse[] {
  const before = one(id);
  if (before.rejected_at !== null) refuse(apiClient.REQUIREMENT_REJECTED);
  if (before.requirement_text !== expected_text) refuse(apiClient.REQUIREMENT_TEXT_CHANGED);
  const at = new Date().toISOString();
  const [first, ...later] = items;
  const kept: RequirementDetailResponse = {
    ...before,
    requirement_text: first.requirement_text,
    last_review: { what: "split", user_id: by.id, display_name: by.name, at },
    updated_at: at,
  };
  served.all = served.all.map((each) => (each.id === id ? kept : each));
  const parts = later.map(({ requirement_text }) => {
    const code = nextCode(before.display_code);
    const part = requirement(code, {
      requirement_text,
      category: before.category,
      mandatory: before.mandatory,
      citations: before.citations,
      human_reviewed: true,
      updated_at: at,
    });
    served.all = [...served.all, part];
    return part;
  });
  return [kept, ...parts];
}

// The first stays and gets the others' pages. The others are deleted.
export function join(
  { requirement_ids: ids, merged_text, category, mandatory }: MergeRequirementsRequest,
  by: { id: string; name: string } = ASHA,
): RequirementDetailResponse {
  const [first, ...others] = ids.map(one);
  if ([first, ...others].some((each) => each.rejected_at !== null)) {
    refuse(apiClient.REQUIREMENT_REJECTED);
  }
  const at = new Date().toISOString();
  const joined: RequirementDetailResponse = {
    ...first,
    requirement_text: merged_text,
    category,
    mandatory,
    citations: [first, ...others].flatMap((each) => each.citations ?? []),
    last_review: { what: "joined", user_id: by.id, display_name: by.name, at },
    updated_at: at,
  };
  served.all = served.all
    .filter((each) => !others.includes(each))
    .map((each) => (each.id === first.id ? joined : each));
  return joined;
}

export function startPage() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  // A decision goes out only as the person on the screen.
  apiClient.startSession(accessTokenOf(ASHA.id));
  vi.stubGlobal("EventSource", HeldEventSource);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  served.bid = bid({ id: "b1", name: "Signalling and telecom works, Phase 2", run: REVIEWING });
  served.all = [requirement("ELIG-001"), requirement("TECH-001")];
  served.gates = [openReview()];
  served.docs = [];
  served.operations = [];
  said.length = 0;
  streams.length = 0;
  api.getTender.mockImplementation(async () => served.bid);
  api.listGates.mockImplementation(async () => served.gates);
  api.listRequirements.mockImplementation(
    async () => served.all.map(inList) as RequirementDetailResponse[],
  );
  api.getRequirement.mockImplementation(async (id) => one(id));
  api.patchRequirement.mockImplementation(async (id, body) => change(id, body));
  // Only the files that split and join stand in for these two.
  if (vi.isMockFunction(api.splitRequirement)) {
    api.splitRequirement.mockImplementation(async (id, body) => split(id, body));
    api.mergeRequirements.mockImplementation(async (body) => join(body));
  }
  api.listDocuments.mockImplementation(async () => served.docs);
  api.listActiveOperations.mockImplementation(async (_bid, kind) =>
    served.operations.filter((each) => each.kind === kind),
  );
  api.getOperation.mockImplementation(async (id) => {
    const found = served.operations.find((each) => each.operation_id === id);
    if (found === undefined) throw new apiClient.ApiError(404, {});
    return found;
  });
  api.verifyRequirement.mockImplementation(async (id) => {
    const asked = operation(id);
    served.operations = [...served.operations, asked];
    return asked;
  });
  api.checkCompliance.mockImplementation(async (id) => {
    const asked = operation(id, { kind: "compliance_check" });
    served.operations = [...served.operations, asked];
    return asked;
  });
  api.listRolePermissions.mockResolvedValue(ROLES);
  api.mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
  api.mintOperationEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
}

export function endPage() {
  cleanup();
  forgetRoleTable();
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
}

// In turns of 5 seconds: what a read brings is drawn between two of them, and a
// timer that begins there runs as well.
export async function wait(ms: number) {
  for (let left = ms; left >= 0; left -= 5_000) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, 5_000))));
  }
}
// Each operation being followed says that it has moved.
export async function operationsMoved() {
  for (const stream of [...streams]) await stream.message();
}
// Lets the reads in hand answer, and what they start, without moving time.
export async function settle() {
  for (let turn = 0; turn < 5; turn += 1) await wait(0);
}

export async function show({
  role = "bid_manager",
  name = ASHA.name,
}: { role?: string; name?: string } = {}) {
  const me = person({ id: ASHA.id, display_name: name }, [
    membership({ role, actions: actionsOf(role) }),
  ]);
  render(
    <AuthContext.Provider
      value={{
        meResponse: me,
        organizationId: "org-1",
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <AnnounceContext.Provider value={(words) => void said.push(words)}>
        {/* As the shell holds them: a note outlives the bar it was written in. */}
        <GateDecisions>
          <MemoryRouter initialEntries={["/tenders/b1/requirements"]}>
            <Routes>
              <Route path="/tenders/:tenderId/requirements" element={<Requirements />} />
              <Route path="*" element={<main>another page</main>} />
            </Routes>
          </MemoryRouter>
        </GateDecisions>
      </AnnounceContext.Provider>
    </AuthContext.Provider>,
  );
  await settle();
}

// ------------------------------------------------------------ what a person does and sees

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
// After the half second in which what has just changed under the hand takes no
// press.
export async function press(what: HTMLElement | string | RegExp) {
  await wait(600);
  await pressAtOnce(what);
}
export async function pressAtOnce(what: HTMLElement | string | RegExp) {
  const element = what instanceof HTMLElement ? what : button(what);
  // A browser moves focus to what is pressed; fireEvent does not.
  await act(async () => {
    element.focus();
    fireEvent.click(element);
  });
  await settle();
}
export async function key(name: string) {
  await act(async () => void fireEvent.keyDown(document.activeElement!, { key: name }));
  await settle();
}
export async function type(label: string, words: string) {
  await act(
    async () => void fireEvent.change(screen.getByLabelText(label), { target: { value: words } }),
  );
}
// The window is looked at again.
export async function comeBack() {
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await settle();
}

export const title = () => screen.getByRole("heading", { level: 1 });
export const band = () => title().querySelector("mark")?.textContent ?? null;
export const lead = () => document.querySelector(".reqs-now__lead")!.textContent;
export const row = (code: string) => button(new RegExp(`\\b${code}\\b`));
export const rowItem = (code: string) => row(code).closest("li")!;
export const inRow = (code: string) => within(rowItem(code));
export const isOpen = (code: string) => row(code).getAttribute("aria-expanded") === "true";
export const openCodes = () =>
  [...document.querySelectorAll('.requirement__row[aria-expanded="true"]')].map(
    (each) => /[A-Z]+-\d+/.exec(each.textContent!)![0],
  );
export const stateOf = (code: string) =>
  rowItem(code).querySelector(".requirement__state")!.textContent;
// Each section with the codes under it, in the page's order.
export const list = () =>
  [...document.querySelectorAll(".requirement-list section")].map((section) => [
    section.querySelector("h2")!.textContent,
    ...[...section.querySelectorAll(".requirement__row")].map(
      (each) => /[A-Z]+-\d+/.exec(each.textContent!)![0],
    ),
  ]);
export const actsOf = (code: string) =>
  [...rowItem(code).querySelectorAll(".requirement__buttons button")].map(
    (each) => each.textContent,
  );
export const chips = () =>
  within(screen.getByRole("group", { name: "Show" }))
    .getAllByRole("button")
    .map((each) => each.textContent);
export const bar = () => screen.queryByRole("region", { name: "Finish the review" });
