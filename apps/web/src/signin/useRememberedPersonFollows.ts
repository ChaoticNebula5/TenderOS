import { useEffect } from "react";
import { useAuth } from "../auth/useAuth";
import { followAccount } from "./rememberedPerson";

// Keeps the remembered entry up with the account while the person is signed
// in. The shell calls it, so it runs on every signed-in page: a name saved on
// the Organisation page and an organisation picked in the header both reach
// /auth/me's answer or organizationId, and this runs again.
export function useRememberedPersonFollows(): void {
  const { meResponse, organizationId } = useAuth();
  useEffect(() => {
    if (meResponse) followAccount(meResponse, organizationId);
  }, [meResponse, organizationId]);
}
