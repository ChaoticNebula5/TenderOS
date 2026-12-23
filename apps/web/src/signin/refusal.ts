import { ApiError } from "../api/client";
import { formatErrorDetail, readEnvelopeCode } from "../api/formatErrorDetail";
import { checkName } from "../organisation/nameRule";
import { checkNewPassword } from "./passwordRule";

// What is wrong with a sign-in or a sign-up, and where the form says it: beside
// a field that can be put right, or above the button. problemsIn is the form's
// own check, before anything is sent. refusalOf reads the api's answer, where a
// field is wrong only when the two rules differ, or an email is taken.

export type SignInPage = "sign-in" | "sign-up";
export type FieldName = "organisation" | "name" | "email" | "password";

export type Refusal =
  | { at: FieldName; words: string; taken?: boolean }
  // differs: the password did not match, and nothing else. The letter is
  // stamped for that alone: a rate limit or an outage says nothing about it.
  | { at: "form"; words: string; differs: boolean };

// The api's name for each field, and the form's. A Map, so that a name the api
// made up ("constructor") finds nothing.
const FIELDS = new Map<string, FieldName>([
  ["organization_name", "organisation"],
  ["display_name", "name"],
  ["email", "email"],
  ["password", "password"],
]);

const BAD_EMAIL = "Enter a whole email address, like asha@yourcompany.in.";

export function problemsIn(page: SignInPage, typed: Record<FieldName, string>): Refusal[] {
  const { organisation, name, email, password } = typed;
  // Signing in checks no length: an older account's password may be shorter
  // than a new one's must be.
  const found: [FieldName, string | null][] =
    page === "sign-up"
      ? [
          ["organisation", checkName(organisation, "Enter your organisation name.").error],
          ["name", checkName(name).error],
          ["email", emailProblem(email, "Enter your work email.")],
          ["password", checkNewPassword(password)],
        ]
      : [
          ["email", emailProblem(email, "Enter your email.")],
          ["password", password === "" ? "Enter your password." : null],
        ];
  return found.flatMap(([at, words]) => (words === null ? [] : [{ at, words }]));
}

// Only its shape; whether it is an account's is the api's to say.
function emailProblem(email: string, blank: string): string | null {
  if (email.trim() === "") return blank;
  return /^[^\s@]+@[^\s@]+$/.test(email.trim()) ? null : BAD_EMAIL;
}

export function refusalOf(error: unknown): Refusal {
  if (error instanceof ApiError) {
    const code = readEnvelopeCode(error.body);
    if (code === "INVALID_CREDENTIALS") {
      const words = "That email and password don't match an account.";
      return { at: "form", words, differs: true };
    }
    if (code === "EMAIL_ALREADY_REGISTERED") {
      return { at: "email", words: "This email already has an account.", taken: true };
    }
    if (code === "PASSWORD_REFUSED") return { at: "password", words: formatErrorDetail(error) };
    const field = fieldRefused(error.body);
    if (field !== null) return field;
  }
  return { at: "form", words: formatErrorDetail(error), differs: false };
}

// FastAPI's own 422: {"detail": [{"loc": ["body", "email"], "msg": "..."}]}.
function fieldRefused(body: unknown): Refusal | null {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (!Array.isArray(detail)) return null;
  const { loc, msg } = (detail[0] ?? {}) as { loc?: unknown; msg?: unknown };
  const at = Array.isArray(loc) ? FIELDS.get(String(loc.at(-1))) : undefined;
  if (at === undefined || typeof msg !== "string") return null;
  // The rule for an email is a library's, and so are its words.
  return { at, words: at === "email" ? BAD_EMAIL : msg.replace(/^Value error, /, "") };
}
