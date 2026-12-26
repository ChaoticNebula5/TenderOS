import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";

import * as apiClient from "../../api/client";
import type {
  BidDocumentKind,
  BidListItemResponse,
  DocumentResponse,
  SubmissionItemResponse,
} from "../../api/client";
import { AuthContext } from "../../auth/authContextValue";
import { membership, person } from "../../auth/testPeople";
import { bid, run } from "../../home/testBids";
import { forgetRoleTable } from "../../organisation/roleTableOnce";
import { Documents } from "../../routes/Documents";
import { AnnounceContext } from "../../shell/announce";
import { UploadStore } from "../../uploads/uploadStore";
import type { FileDrag } from "../../uploads/useWindowFileDrag";
import { NOW, ROLES, actionsOf, doc, ours } from "./testDocs";
import { TestUploads } from "./TestUploads";

// Tests only: the real Documents page, with the real upload store, in front of
// an api that answers from `served`. A test file has to stand in for the api's
// calls itself (vi.mock works only in the file it is written in); startPage()
// then gives each one its answer.
//
// The clock is faked, because the page's own reads are five seconds apart.

export const DONE = run({
  status: "completed",
  step: "awaiting_final_approval",
  started_at: "2026-12-15T04:30:00Z",
});

// What the api would answer now.
export const served: {
  bid: BidListItemResponse;
  docs: DocumentResponse[];
  items: SubmissionItemResponse[];
} = { bid: bid(), docs: [], items: [] };

// A file the store is sending, answered by hand.
export interface Going {
  // The bid for a new file, the document for a replacement.
  to: string;
  file: File;
  kind: BidDocumentKind | undefined;
  progress: (sent: number, total: number) => void;
  // The bid's document it became.
  arrive: (document: DocumentResponse, existed?: boolean) => Promise<void>;
  refuse: (error: unknown) => Promise<void>;
}
export const sent: Going[] = [];
export const said: string[] = [];
let store: UploadStore;
export const selectOrganization = vi.fn();

const api = vi.mocked(apiClient);

export function startPage() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  served.bid = bid({ id: "b1", name: "Port operations platform", run: DONE });
  served.docs = [doc("rfp.pdf"), ours("form.pdf")];
  served.items = [];
  sent.length = 0;
  said.length = 0;
  api.getTender.mockImplementation(async () => served.bid);
  api.listDocuments.mockImplementation(async () => served.docs);
  api.listSubmissionItems.mockImplementation(async () => served.items);
  api.listWorkflowRuns.mockResolvedValue([]);
  api.listRequirements.mockResolvedValue([]);
  api.listRolePermissions.mockResolvedValue(ROLES);

  const record =
    () =>
    (
      to: string,
      file: File,
      sending: { onSent?: (n: number, of: number) => void },
      kind?: BidDocumentKind,
    ) =>
      new Promise<{ existed: boolean; document: DocumentResponse }>((resolve, reject) => {
        sent.push({
          to,
          file,
          kind,
          progress: (n, of) => act(() => sending.onSent?.(n, of)),
          arrive: async (document, existed = false) => {
            await act(async () => resolve({ existed, document }));
            await settle();
          },
          refuse: async (error) => {
            await act(async () => reject(error));
            await settle();
          },
        });
      });
  store = new UploadStore((words) => said.push(words), {
    send: record(),
    replace: record(),
    settle: async () => ({ on: "not-there" }),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  store.start();
}

export function endPage() {
  cleanup();
  store.stopAll();
  forgetRoleTable();
  vi.useRealTimers();
  vi.resetAllMocks();
}

export const uploadsNow = () => store.getSnapshot();

interface Shown {
  role?: string;
  name?: string;
  drag?: FileDrag | null;
}

function tree({ role = "bid_manager", name = "Asha Rao", drag = null }: Shown) {
  const me = person({ display_name: name }, [membership({ role, actions: actionsOf(role) })]);
  return (
    <AuthContext.Provider
      value={{
        meResponse: me,
        organizationId: "org-1",
        selectOrganization,
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <AnnounceContext.Provider value={(words) => void said.push(words)}>
        <TestUploads store={store} drag={drag}>
          <MemoryRouter initialEntries={["/tenders/b1/documents"]}>
            <Link to="/tenders/b2/documents">another bid</Link>
            <Routes>
              <Route path="/tenders/:tenderId/documents" element={<Documents />} />
              <Route path="*" element={<main>another page</main>} />
            </Routes>
          </MemoryRouter>
        </TestUploads>
      </AnnounceContext.Provider>
    </AuthContext.Provider>
  );
}

export const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
// Lets the reads in hand answer, and what they start, without moving time.
export async function settle() {
  for (let turn = 0; turn < 4; turn += 1) await wait(0);
}

export async function show(shown: Shown = {}) {
  const view = render(tree(shown));
  await settle();
  return { ...view, again: (next: Shown) => view.rerender(tree(next)) };
}

// ------------------------------------------------------------ what a person does and sees

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
export async function press(what: HTMLElement | string) {
  const element = typeof what === "string" ? button(what) : what;
  // A browser moves focus to what is pressed; fireEvent does not.
  await act(async () => {
    element.focus();
    fireEvent.click(element);
  });
  await settle();
}
export async function escape() {
  await act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  await settle();
}
export async function choose(input: HTMLInputElement, ...files: File[]) {
  await act(async () => void fireEvent.change(input, { target: { files } }));
  await settle();
}
export const aFile = (name: string) => new File([`made up ${name}`], name);

export const title = () => screen.getByRole("heading", { level: 1 });
export const sentence = () => document.querySelector(".docs-now__sentence")!.textContent;
export const section = (name: string) => screen.getByRole("region", { name });
export const rows = (name: string) =>
  [...section(name).querySelectorAll("[data-file-row]")].map(
    (row) => row.querySelector(".file-row__name")!.textContent,
  );
export const rowOf = (filename: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-file-row]")].find(
    (row) => row.querySelector(".file-row__name")!.textContent === filename,
  )!;
export const papers = () =>
  [...document.querySelectorAll("[data-send-item]")].map(
    (row) => row.querySelector(".send-item__name")!.textContent,
  );
export const paperOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-send-item]")].find(
    (row) => row.querySelector(".send-item__name")!.textContent === name,
  )!;
export const stateOf = (filename: string) =>
  rowOf(filename).querySelector(".file-row__state")!.textContent;
// The questions open on the page; there is one at most.
export const questions = () => [...document.querySelectorAll<HTMLElement>(".docs-question")];
export const inputIn = (scope: ParentNode) =>
  scope.querySelector<HTMLInputElement>('input[type="file"]')!;
// The page's own, for a newer version of a file.
export const replacer = () =>
  document.querySelector<HTMLInputElement>('main > input[type="file"]')!;
