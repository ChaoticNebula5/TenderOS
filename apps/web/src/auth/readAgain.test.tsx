import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAccessToken, startSession } from "../api/client";
import type { MeResponse } from "../api/client";
import { AuthProvider } from "./AuthContext";
import type { AuthState } from "./authContextValue";
import { useReadAgain } from "./readAgain";
import type { ReadAgain } from "./readAgain";
import { accessTokenOf, membership, person } from "./testPeople";
import { useAuth } from "./useAuth";

// The read a screen asks for after an action of its own. The real AuthProvider
// and client, with only fetch made up. The same read on focus and after a 403 is
// in quietReRead.test.tsx.

let auth: AuthState;
let readAgain: ReadAgain;
let reads: number;
let answerMe: () => Response | Promise<Response>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const inOrganizations = (...ids: string[]): MeResponse =>
  person(
    {},
    ids.map((id) => membership({ organization_id: id, organization_name: id })),
  );

function Screen() {
  auth = useAuth();
  readAgain = useReadAgain();
  if (!auth.meResponse) return <p>{auth.meResponse === null ? "signed out" : "loading"}</p>;
  return <p>shows {auth.organizationId ?? "none"}</p>;
}

// An answer that comes when the test says.
function held() {
  let give: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => (give = resolve));
  return { promise, give: (body: MeResponse) => act(async () => give(json(200, body))) };
}

beforeEach(async () => {
  startSession(accessTokenOf("u1"));
  answerMe = () => json(200, inOrganizations("org-1", "org-2"));
  vi.stubGlobal("fetch", async (url: string) => {
    if (new URL(url).pathname === "/auth/logout") return new Response(null, { status: 204 });
    reads += 1;
    return answerMe();
  });
  render(
    <AuthProvider>
      <Screen />
    </AuthProvider>,
  );
  await screen.findByText("shows org-1");
  reads = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("reading who the person is again, after an action", () => {
  it("shows the answer, and gives it back with the organisation that is shown now", async () => {
    answerMe = () => json(200, inOrganizations("org-2"));
    const now = await act(() => readAgain());

    expect(now?.organizationId).toBe("org-2");
    expect(now?.meResponse.memberships).toHaveLength(1);
    expect(screen.getByText("shows org-2")).toBeInTheDocument();
  });

  it("gives back an answer that changed nothing", async () => {
    const now = await act(() => readAgain());
    expect(now?.organizationId).toBe("org-1");
  });

  it("keeps a person signed in who is in no organisation any more", async () => {
    answerMe = () => json(200, inOrganizations());
    const now = await act(() => readAgain());

    expect(now).toMatchObject({ organizationId: null, meResponse: { memberships: [] } });
    expect(screen.getByText("shows none")).toBeInTheDocument();
    expect(getAccessToken()).not.toBeNull();
  });

  it.each<[string, () => Response]>([
    ["a server error", () => json(500, {})],
    [
      "no answer",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("gives null on %s, and signs nobody out", async (_what, answer) => {
    answerMe = answer;
    expect(await act(() => readAgain())).toBeNull();

    expect(screen.getByText("shows org-1")).toBeInTheDocument();
    expect(getAccessToken()).not.toBeNull();
  });

  it("waits for a read that is already out, and then reads: that one may be older", async () => {
    const first = held();
    const second = held();
    answerMe = () => first.promise;
    const early = readAgain();
    expect(reads).toBe(1);

    answerMe = () => second.promise;
    const late = readAgain();
    await act(async () => {});
    expect(reads).toBe(1);

    await first.give(inOrganizations("org-1", "org-2"));
    expect((await early)?.organizationId).toBe("org-1");
    expect(reads).toBe(2);
    await second.give(inOrganizations("org-2"));
    expect((await late)?.organizationId).toBe("org-2");
    expect(screen.getByText("shows org-2")).toBeInTheDocument();
  });

  it("gives null for an answer that comes after signing out, and nobody is signed back in", async () => {
    const answer = held();
    answerMe = () => answer.promise;
    const read = readAgain();
    await act(() => auth.logout());

    await answer.give(inOrganizations("org-1"));

    expect(await read).toBeNull();
    expect(screen.getByText("signed out")).toBeInTheDocument();
    // And it can read no more.
    reads = 0;
    expect(await act(() => readAgain())).toBeNull();
    expect(reads).toBe(0);
  });
});
