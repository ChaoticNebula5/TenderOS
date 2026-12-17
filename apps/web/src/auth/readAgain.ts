import { createContext, useContext } from "react";
import type { MeResponse } from "../api/client";

// Reads /auth/me again after an action that may have changed who the person is
// here: their name, their role, or which organisations they belong to. It is
// AuthProvider's quiet read (AuthContext.tsx): a failure signs nobody out.
// refresh() is not for this, because it ends the session when it fails.
//
// The answer is what the app shows from now on, or null when it could not be
// read or the session has ended.
//
// A context of its own and not a part of AuthState: few screens need it, and
// outside AuthProvider (a screen's own test) it reads nothing.

export interface WhoAndWhere {
  meResponse: MeResponse;
  organizationId: string | null;
}

export type ReadAgain = () => Promise<WhoAndWhere | null>;

export const ReadAgainContext = createContext<ReadAgain>(async () => null);

export function useReadAgain(): ReadAgain {
  return useContext(ReadAgainContext);
}
