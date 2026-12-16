import type { ReactNode } from "react";
import type { MeResponse } from "../api/client";
import { AuthContext } from "./authContextValue";

// Tests only. Screens rendered inside the real TenderLayout need an auth
// context since PR 48 (a bid's URL selects the bid's organisation); a test
// about the screen itself has no session to speak of, so this stands in:
// no person, no organisation, and selecting one does nothing.
//
// `me`: the person on the screen, for a test that decides a review. A decision
// is sent only as them.
export function StandInAuthProvider({
  me = null,
  children,
}: {
  me?: MeResponse | null;
  children: ReactNode;
}) {
  return (
    <AuthContext.Provider
      value={{
        meResponse: me,
        organizationId: null,
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
