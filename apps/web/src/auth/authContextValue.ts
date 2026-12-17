import { createContext } from "react";
import type { MeResponse } from "../api/client";

export interface AuthState {
  // undefined: still loading /auth/me. null: no valid session.
  meResponse: MeResponse | null | undefined;
  // The organisation the app shows, one of the person's own
  // (organizationChoice.ts says which). Null when they belong to none, and
  // while no one is signed in.
  organizationId: string | null;
  // PR 48: show one of the person's organisations and remember it; an id
  // that is not one of theirs is ignored.
  selectOrganization: (organizationId: string) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  // True when the session ended because the user chose to log out, or because
  // somebody else signed in on this browser, until the next successful sign-in.
  // RequireAuth reads it: an expired session returns to its page after logging
  // in, these two start afresh.
  loggedOut: boolean;
}

// Own file, not AuthContext.tsx: react-refresh/only-export-components
// forbids a component-exporting file from also exporting a plain value.
export const AuthContext = createContext<AuthState | null>(null);
