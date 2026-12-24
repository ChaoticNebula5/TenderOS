import type { TenderCreateRequest } from "../api/client";

// The Idempotency-Key each try at creating a bid carries, so that a try whose
// answer was lost and a second press make one bid, not two.
//
// The api keeps the first answer under the key and compares the request by
// its organisation and the bytes of its body (apps/api, idempotency.py):
// - the same key with the same request is answered with the first bid;
// - the same key with a different request is refused (409);
// - a request that failed lets its key go, so the same key runs again.
//
// So the rule here is the request's, not the button's: the same organisation
// and the same body carry the same key however often they are sent, and a
// body with anything changed carries a new one. A body gone back to what it
// was carries its first key again, which is right: if that first try did
// reach the api, this one is answered with its bid.
//
// The body is compared as the text JSON.stringify gives, which is the text
// apiFetch sends. One page's tries only: the keys go when the page is left.

export interface AttemptKeys {
  keyFor: (organizationId: string, body: TenderCreateRequest) => string;
}

export function attemptKeys(newKey: () => string = () => crypto.randomUUID()): AttemptKeys {
  const keys = new Map<string, string>();
  return {
    keyFor(organizationId, body) {
      // A line break cannot be in an id or start a JSON text, so two requests
      // never share this.
      const request = `${organizationId}\n${JSON.stringify(body)}`;
      const kept = keys.get(request);
      if (kept !== undefined) return kept;
      const key = newKey();
      keys.set(request, key);
      return key;
    },
  };
}
