import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setSessionExpiredHandler, startSession } from "../api/client";
import { installFakeXhr } from "../api/testXhr";
import { AuthContext } from "../auth/authContextValue";
import { accessTokenOf, person } from "../auth/testPeople";
import { AnnounceContext } from "../shell/announce";
import { forgetLeftBehind, useLeftBehind } from "./leftBehind";
import { useUploads } from "./uploadsContext";
import type { Uploads } from "./uploadsContext";
import { UploadsProvider } from "./UploadsProvider";

// The shell's uploads as a page sees them: the tab's one store for the person
// signed in, the prompt before leaving while a file is on its way, what a
// session's end leaves for the login page, and files dragged over the window.
// What the store does with each file is uploadStore.test.ts's.

const PORT = { tenderId: "t1", bidName: "Port Trust", organizationId: "org-1" };
const pdf = (name: string) => new File([`%PDF-1.7 ${name}`], name, { type: "application/pdf" });

let xhr: ReturnType<typeof installFakeXhr>;
// What the page under the provider was given, as of the last render.
let seen: Uploads | null;

function Page() {
  seen = useUploads();
  return null;
}

function tree(userId: string) {
  return (
    <AnnounceContext.Provider value={vi.fn()}>
      <AuthContext.Provider
        value={{
          meResponse: person({ id: userId }),
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <UploadsProvider>
          <Page />
        </UploadsProvider>
      </AuthContext.Provider>
    </AnnounceContext.Provider>
  );
}

// True when something stopped the page from going.
function tryToLeave(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  startSession(accessTokenOf("u-asha"));
  setSessionExpiredHandler(() => {});
  vi.stubGlobal("fetch", async () => new Response("[]", { status: 200 }));
  xhr = installFakeXhr();
  seen = null;
});

afterEach(() => {
  cleanup();
  forgetLeftBehind();
  setSessionExpiredHandler(null);
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("the bids a card shows", () => {
  it("reach the page as the card shows and lets go of them, for the line to leave out", () => {
    render(tree("u-asha"));
    expect([...seen!.onCard]).toEqual([]);

    let letGo = () => {};
    act(() => {
      letGo = seen!.show(PORT.tenderId);
    });
    expect([...seen!.onCard]).toEqual([PORT.tenderId]);

    act(() => letGo());
    expect([...seen!.onCard]).toEqual([]);
  });
});

describe("the tab's uploads", () => {
  it("asks before the page goes while a file is on its way, and not after", async () => {
    render(tree("u-asha"));
    expect(tryToLeave()).toBe(false);

    act(() => seen!.add(PORT, [pdf("rfp.pdf")]));
    await vi.waitFor(() => expect(xhr.sent).toHaveLength(1));
    expect(tryToLeave()).toBe(true);

    await act(async () => {
      xhr.last().answer(202, { id: "d1", filename: "rfp.pdf" });
    });
    // Arrived, with no card showing the bid: the store lets it go.
    await vi.waitFor(() => expect(seen!.batches).toEqual([]));
    expect(tryToLeave()).toBe(false);
  });

  it("asks while a file waits its turn too", () => {
    render(tree("u-asha"));
    // The second waits for the first, and leaving would lose it.
    act(() => seen!.add(PORT, [pdf("a.pdf"), pdf("b.pdf")]));
    expect(tryToLeave()).toBe(true);
  });

  it("asks while a replacement is on its way, as for any other file, and not after", async () => {
    render(tree("u-asha"));
    act(() =>
      seen!.replace(PORT, { id: "d1", filename: "Annexure B.pdf" }, pdf("Annexure B v2.pdf")),
    );
    await vi.waitFor(() => expect(xhr.sent).toHaveLength(1));
    expect(new URL(xhr.last().url).pathname).toBe("/documents/d1/replacement");
    expect(tryToLeave()).toBe(true);

    await act(async () => {
      xhr.last().answer(202, { id: "d2", filename: "Annexure B v2.pdf" });
    });
    await vi.waitFor(() => expect(tryToLeave()).toBe(false));
  });

  it("stops every file when the shell goes, and leaves their names for the login page", async () => {
    const view = render(tree("u-asha"));
    act(() => seen!.add(PORT, [pdf("volume 1.pdf"), pdf("volume 2.pdf")]));
    await vi.waitFor(() => expect(xhr.sent).toHaveLength(1));

    view.unmount();
    expect(xhr.sent[0].aborted).toBe(true);
    const { result } = renderHook(() => useLeftBehind());
    expect(result.current).toEqual({ notSent: ["volume 1.pdf", "volume 2.pdf"], maybe: [] });
  });

  it("forgets what was left behind when the next session's shell starts", async () => {
    const first = render(tree("u-asha"));
    act(() => seen!.add(PORT, [pdf("rfp.pdf")]));
    await vi.waitFor(() => expect(xhr.sent).toHaveLength(1));
    first.unmount();
    const { result } = renderHook(() => useLeftBehind());
    expect(result.current.notSent).toEqual(["rfp.pdf"]);

    render(tree("u-asha"));
    expect(result.current).toEqual({ notSent: [], maybe: [] });
  });

  it("gives another person a store of their own, with none of these files", async () => {
    const view = render(tree("u-asha"));
    act(() => seen!.add(PORT, [pdf("rfp.pdf")]));
    await vi.waitFor(() => expect(xhr.sent).toHaveLength(1));

    startSession(accessTokenOf("u-ravi"));
    view.rerender(tree("u-ravi"));
    expect(seen!.batches).toEqual([]);
    expect(xhr.sent[0].aborted).toBe(true);
  });
});

describe("files dragged over the window", () => {
  const files = (count: number) => ({
    types: ["Files"],
    items: Array.from({ length: count }, () => ({ kind: "file" })),
    dropEffect: "",
  });

  it("puts every drop zone in its drop state, with the count, until the drag leaves", () => {
    render(tree("u-asha"));
    expect(seen!.drag).toBeNull();

    fireEvent.dragEnter(document.body, { dataTransfer: files(2) });
    expect(seen!.drag).toEqual({ count: 2 });
    // Crossing into a child and back out is a pair of events, not a leave.
    fireEvent.dragEnter(document.body, { dataTransfer: files(2) });
    fireEvent.dragLeave(document.body, { dataTransfer: files(2) });
    expect(seen!.drag).toEqual({ count: 2 });

    fireEvent.dragLeave(document.body, { dataTransfer: files(2) });
    expect(seen!.drag).toBeNull();
  });

  it("has no count when the browser gives none", () => {
    render(tree("u-asha"));
    fireEvent.dragEnter(document.body, { dataTransfer: { types: ["Files"], items: [] } });
    expect(seen!.drag).toEqual({ count: null });
  });

  it("ends with the drop, wherever it lands", () => {
    render(tree("u-asha"));
    fireEvent.dragEnter(document.body, { dataTransfer: files(1) });
    fireEvent.drop(document.body, { dataTransfer: files(1) });
    expect(seen!.drag).toBeNull();
  });

  it("ignores a drag of text, which is no file", () => {
    render(tree("u-asha"));
    fireEvent.dragEnter(document.body, { dataTransfer: { types: ["text/plain"], items: [] } });
    expect(seen!.drag).toBeNull();
  });

  it("never lets the browser open a file dropped outside a drop zone", () => {
    render(tree("u-asha"));
    // fireEvent answers false when the event's default was prevented.
    expect(fireEvent.dragOver(document.body, { dataTransfer: files(1) })).toBe(false);
    expect(fireEvent.drop(document.body, { dataTransfer: files(1) })).toBe(false);
    // Text dragged within the page keeps the browser's own way.
    expect(
      fireEvent.dragOver(document.body, { dataTransfer: { types: ["text/plain"], items: [] } }),
    ).toBe(true);
  });

  it("leaves a file input of today's screens to take its own drops", () => {
    render(tree("u-asha"));
    const input = document.createElement("input");
    input.type = "file";
    document.body.append(input);
    expect(fireEvent.dragOver(input, { dataTransfer: files(1) })).toBe(true);
    expect(fireEvent.drop(input, { dataTransfer: files(1) })).toBe(true);
    input.remove();
  });
});
