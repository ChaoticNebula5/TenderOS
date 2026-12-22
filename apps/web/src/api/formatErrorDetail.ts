import { ApiError } from "./client";

// Shared by every screen that renders a raw ApiError from a form submit
// (CreateBid, the sign-in pages - more will likely follow as more forms get built).
// FastAPI's own 422 response shape puts `detail` as an array of
// {msg, loc, ...} objects, not a string - String(detail) on that array
// renders the literal text "[object Object]" instead of anything a user
// can act on. Extracted once rather than left duplicated per screen,
// since both copies would otherwise need this same fix applied twice
// (and re-applied to the next screen that adds its own copy).
//
// Phase 4 blocker 1: two more shapes, checked before `detail`.
// - A 429 gets its own message, with the wait in seconds when the response's
//   Retry-After was readable (ApiError.retryAfterSeconds). Before the API's
//   CORS fix a 429 never reached this function at all: the browser hid it,
//   and the user saw "Could not reach the server".
// - The API's own errors (every APIError, the 429, the 413 and the catch-all
//   500) use the envelope {"error": {"code", "message"}}, not `detail`.
//   This function used to read only `detail`, so every one of them rendered
//   as "Request failed (NNN)". The envelope's message is written for users
//   (errors.py) and the 500's is deliberately generic, so it is shown as is.
export function formatErrorDetail(err: unknown): string {
  if (!(err instanceof ApiError)) {
    return "Could not reach the server. Please try again.";
  }
  if (err.status === 429) {
    return err.retryAfterSeconds !== null
      ? `Too many attempts. Please wait ${err.retryAfterSeconds} seconds and try again.`
      : "Too many attempts. Please wait a moment and try again.";
  }
  // Phase 4 plan item 2 (decision 0041): login refused while the API's rate
  // limiter cannot reach Redis. Keyed on the code, not on 503 alone, so no
  // other 503 is ever described as a sign-in problem.
  if (err.status === 503 && readEnvelopeCode(err.body) === "LOGIN_UNAVAILABLE") {
    return err.retryAfterSeconds !== null
      ? `Sign-in is briefly unavailable. Try again in ${err.retryAfterSeconds} seconds.`
      : "Sign-in is briefly unavailable. Try again in a moment.";
  }
  const envelopeMessage = readEnvelopeMessage(err.body);
  if (envelopeMessage !== null) return envelopeMessage;
  const raw =
    typeof err.body === "object" && err.body !== null && "detail" in err.body
      ? (err.body as { detail: unknown }).detail
      : null;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((item) =>
        typeof item === "object" && item !== null && "msg" in item
          ? String((item as { msg: unknown }).msg)
          : JSON.stringify(item),
      )
      .join("; ");
  }
  return `Request failed (${err.status})`;
}

// The message from {"error": {"message": "..."}}, or null for any other
// shape, including an envelope whose message is missing, empty or not a
// string.
function readEnvelopeMessage(body: unknown): string | null {
  const message = readEnvelopeField(body, "message");
  return message !== null && message.trim() !== "" ? message : null;
}

// The code from {"error": {"code": "..."}}, or null for any other shape.
export function readEnvelopeCode(body: unknown): string | null {
  return readEnvelopeField(body, "code");
}

// One string from {"error": {"details": {...}}}, or null when absent or not
// a string. Phase 4 plan item 43: WORKFLOW_RUN_ACTIVE carries active_run_id.
export function readEnvelopeDetail(body: unknown, key: string): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const error = (body as { error: unknown }).error;
  if (typeof error !== "object" || error === null || !("details" in error)) return null;
  const details = (error as { details: unknown }).details;
  if (typeof details !== "object" || details === null || !(key in details)) return null;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function readEnvelopeField(body: unknown, field: "code" | "message"): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const error = (body as { error: unknown }).error;
  if (typeof error !== "object" || error === null || !(field in error)) return null;
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" ? value : null;
}
