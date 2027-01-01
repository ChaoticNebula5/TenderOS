// Typed fetch wrapper - one function per Part G route actually consumed by
// a screen, added as that screen is built (§7 of the B13 plan), not all up
// front. Request/response types mirror the real Pydantic schemas
// (apps/api/src/tenderos_api/schemas/*.py) - not invented client-side
// shapes. No TanStack Query or similar: "function before visual polish"
// (Part J) doesn't call for it, and this project's locked stack (CLAUDE.md)
// doesn't name one.

const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

// Plan item 34, option 2: the refresh token is an HttpOnly cookie that no
// script can read (apps/api session_cookie.py); the browser sends it on
// /api/auth requests only. The access token lives in this tab's
// sessionStorage: it survives a reload, not the tab, and no other tab sees
// it. A new tab, or one whose access token expired, refreshes with the
// cookie.
const ACCESS_TOKEN_KEY = "tenderos_access_token";
// Where both tokens lived before option 2 (localStorage). Deleted at start-up
// and on every clear: the client never reads them, and migration 027 revoked
// what they held.
const LEGACY_TOKEN_KEYS = ["tenderos_access_token", "tenderos_refresh_token"];
// In localStorage: set when a log out starts, cleared once the api has answered
// it. A script cannot clear an HttpOnly cookie, so a log out whose call was lost
// would otherwise leave the browser able to sign straight back in. Shared by
// every tab, and its `storage` event tells the other tabs (AuthContext).
export const LOGOUT_MARKER_KEY = "tenderos_logged_out";
// In localStorage: the user id of whoever signed in last on this browser, who
// is the person the refresh cookie belongs to. A `storage` event comes only
// when a value changes, so the other tabs hear of a different person and not of
// the same one signing in again.
export const SIGNED_IN_USER_KEY = "tenderos_signed_in_user";
// In this tab's sessionStorage: its session ended because somebody else signed
// in. Kept until the next sign-in on this tab, so a reload does not restore
// that other person here.
const SOMEONE_ELSE_KEY = "tenderos_someone_else";

// login, register, refresh and logout answer 403 without it (CSRF, plan item
// 34 option 2): a form post cannot set a header, and another origin's fetch
// that sets one needs a preflight the api refuses.
const CLIENT_HEADERS: Record<string, string> = { "X-TenderOS-Client": "web" };

export function getAccessToken(): string | null {
  return sessionStorage.getItem(ACCESS_TOKEN_KEY);
}

// The person this tab acts for: whoever its token names. A sign-in, a sign-up
// or a restore in a tab with no token sets it. A refresh keeps it, because it
// may bring only a token of the same person (requestTokens). sessionStorage
// survives a reload, and so does the person.
export function currentUserId(): string | null {
  return userIdOf(getAccessToken());
}

// A token's claims (the backend's core/security.py). Not verified, which only
// the api can do: they decide what this tab sends, and nothing about what it
// may. Null with no token, or with one that cannot be read.
function claimsOf(token: string | null): Record<string, unknown> | null {
  const claims = token?.split(".")[1];
  if (!claims) return null;
  try {
    // A JWT is base64url, and atob reads base64. It does without the padding.
    const read: unknown = JSON.parse(atob(claims.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof read === "object" && read !== null ? (read as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// From the token's user_id claim. Null when it does not say.
function userIdOf(token: string | null): string | null {
  const id = claimsOf(token)?.user_id;
  return typeof id === "string" ? id : null;
}

// The seconds a token has left, from its exp claim and this browser's clock.
// Null when it does not say.
function secondsLeft(token: string): number | null {
  const exp = claimsOf(token)?.exp;
  return typeof exp === "number" ? exp - Date.now() / 1000 : null;
}

function setAccessToken(accessToken: string): void {
  sessionStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
}

export function removeLegacyTokens(): void {
  for (const key of LEGACY_TOKEN_KEYS) localStorage.removeItem(key);
}

// Counts this tab's sessions: raised when one starts and when one ends. A
// request and a refresh compare it before and after, so whatever belongs to a
// session that has since ended is dropped.
let sessionGeneration = 0;

// The files on their way to the api (xhrTransport), each with its stop. A file
// belongs to the session it was sent in, so a new count stops every one.
const filesBeingSent = new Set<() => void>();

function nextSession(): void {
  sessionGeneration += 1;
  for (const stop of [...filesBeingSent]) stop();
}

// For AuthProvider's reads of /auth/me, which compare it the same way.
export function currentSession(): number {
  return sessionGeneration;
}

// Ends the session in this tab only. Every ending goes through here, so none
// leaves the count as it was.
export function clearTokens(): void {
  sessionStorage.removeItem(ACCESS_TOKEN_KEY);
  removeLegacyTokens();
  nextSession();
}

export function logoutPending(): boolean {
  return localStorage.getItem(LOGOUT_MARKER_KEY) !== null;
}

// Login and register: the api has set the cookie; this tab keeps the access
// token. Clearing the marker first means a log out left pending in another
// tab cannot end this new session.
export function startSession(accessToken: string): void {
  localStorage.removeItem(LOGOUT_MARKER_KEY);
  sessionStorage.removeItem(SOMEONE_ELSE_KEY);
  removeLegacyTokens();
  nextSession();
  setAccessToken(accessToken);
  tellOtherTabs(userIdOf(accessToken));
}

// When the id cannot be written (storage is full), an older person's may not
// stay: it would sign this one out at every page load. With no id, the other
// tabs find out at their next refresh.
function tellOtherTabs(userId: string | null): void {
  try {
    if (userId === null) localStorage.removeItem(SIGNED_IN_USER_KEY);
    else localStorage.setItem(SIGNED_IN_USER_KEY, userId);
  } catch {
    localStorage.removeItem(SIGNED_IN_USER_KEY);
  }
}

// Somebody else signed in on this browser, and the refresh cookie is theirs
// now. The session ends in this tab alone: no call to /auth/logout and no log
// out marker, because either would sign that other person out.
//
// The token goes first. If the mark cannot be written, the session is over all
// the same.
function endForSomeoneElse(): void {
  clearTokens();
  sessionStorage.setItem(SOMEONE_ELSE_KEY, "1");
  sessionExpiredHandler?.();
}

export function signedOutForSomeoneElse(): boolean {
  return sessionStorage.getItem(SOMEONE_ELSE_KEY) !== null;
}

// Asked when another tab signs somebody in, and at a page load, for a tab the
// browser had put to sleep and which heard nothing. It reads the id as it is
// now, not as an event had it: of two people who sign in at the same moment,
// the last one stays.
export function endIfSomeoneElseSignedIn(): boolean {
  const mine = currentUserId();
  const signedIn = localStorage.getItem(SIGNED_IN_USER_KEY);
  if (mine === null || signedIn === null || signedIn === mine) return false;
  endForSomeoneElse();
  return true;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  // Seconds from the response's Retry-After header, or null when the header
  // is absent, unreadable or not a whole number of seconds. Readable at all
  // only because the API's CORS config exposes Retry-After (Phase 4 blocker
  // 1); a cross-origin page cannot see a non-safelisted header otherwise.
  retryAfterSeconds: number | null;

  constructor(status: number, body: unknown, retryAfterSeconds: number | null = null) {
    // tsconfig's erasableSyntaxOnly forbids parameter properties (they
    // require emitting assignment code, not just erasing types) - fields
    // declared and assigned explicitly instead.
    super(`API error ${status}: ${JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// The api's own code for a refusal ("DOCUMENT_IN_USE"), from the error's
// body. Null for anything that is not an ApiError, and for one with no code.
export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const code = (err.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : null;
}

// Retry-After may also be an HTTP date; this API only ever sends whole
// seconds (rate_limit.py), so a date, or anything else, reads as null and
// the UI falls back to a message without a number.
export function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  return Number(value.trim());
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  auth?: boolean; // default true - most routes require it, G1's own four don't uniformly
  idempotencyKey?: string; // Part I1 - required for the six operations it names
}

async function handleResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let parsedBody: unknown = null;
    try {
      parsedBody = await response.json();
    } catch {
      // Non-JSON error body (e.g. a bare 500) - ApiError still carries the
      // status; the caller decides how to render an unparseable error.
    }
    throw new ApiError(
      response.status,
      parsedBody,
      parseRetryAfter(response.headers.get("Retry-After")),
    );
  }
  // 204 is the only status this used to special-case, but a 2xx can come
  // with no body (uploadKnowledgeDocument's 202 had none until plan item
  // 78) - awaiting .json() on an empty body throws a SyntaxError, failing
  // every successful call. Checking the body text itself, not a fixed
  // status list, covers any no-content 2xx response without hard-coding
  // which statuses the API happens to use that way today.
  const text = await response.text();
  if (text === "") return undefined as T;
  return JSON.parse(text) as T;
}

// Phase 4 plan item 34: an expired access token is refreshed, not a logout.
// Every request goes through send(), which on a 401 gets a new access
// token from POST /auth/refresh and retries the request once. The retry
// rebuilds only the Authorization header: the body and the Idempotency-Key
// are fixed before the first attempt, so a retried POST carries the same
// key (the API answers 401 before it claims a key, so the first attempt
// left no record; tests/route/test_idempotency_after_auth.py).
//
// These two never refresh: a 401 from login is a wrong password, and a 401
// from refresh is the end of the session.
const NO_REFRESH_PATHS = new Set(["/auth/login", "/auth/refresh"]);

// Single-flight: every 401 that arrives while a refresh is running waits
// for that one refresh instead of starting its own.
let refreshInFlight: Promise<string> | null = null;
let sessionExpiredHandler: (() => void) | null = null;

// AuthProvider registers this, so a session that cannot be refreshed
// reaches the screens: it nulls meResponse and RequireAuth redirects to
// /sign-in with the current location as `from`, unless logout() is running.
export function setSessionExpiredHandler(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

// PR 69: AuthProvider registers this too, and ignores it while no one is signed
// in. A 403 may mean the person's role changed since this tab last read
// /auth/me. One from /auth/me itself starts no second read: AuthProvider runs
// one at a time.
let forbiddenHandler: (() => void) | null = null;

export function setForbiddenHandler(handler: (() => void) | null): void {
  forbiddenHandler = handler;
}

function expireSession(): void {
  clearTokens();
  sessionExpiredHandler?.();
}

// The session changed while a refresh was in flight: the user logged out,
// or logged in again, or the refresh found somebody else's cookie. The answer
// belongs to a session that is gone, so it is dropped, and the session as it
// now is stays untouched.
class SessionChangedError extends Error {}

const LOGGED_OUT = () => new ApiError(401, { detail: "Logged out" });

// Plan item 34, options 3 and 2: every refresh rotates the refresh token.
// The browser sends the cookie and stores the rotated one from the answer's
// Set-Cookie before fetch resolves; this tab keeps only the access token. A
// rejected refresh's 401 clears the cookie too.
//
// Bounded, because it runs under the refresh lock every tab shares: a hung
// refresh would otherwise stall refreshing in every tab until this one
// closed. A design number, not measured. An abort is not an ApiError, so it
// is handled as a network failure: the session is kept, the lock released,
// and the request that needed the refresh gets its original 401.
const REFRESH_TIMEOUT_MS = 10_000;

async function requestTokens(generation: number): Promise<string> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REFRESH_TIMEOUT_MS);
  let tokens: { access_token: string };
  try {
    const response = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: CLIENT_HEADERS,
      credentials: "same-origin",
      signal: abort.signal,
    });
    tokens = await handleResponse<{ access_token: string }>(response);
  } finally {
    clearTimeout(timer);
  }
  // Found in option 3's live check: storing it unconditionally wrote an
  // access token into storage a logout had just emptied, signing the user
  // back in. Here: this tab's session changed, or a log out started in any
  // tab, while the call was out.
  if (generation !== sessionGeneration || logoutPending()) throw new SessionChangedError();
  const held = getAccessToken();
  const theirs = userIdOf(tokens.access_token);
  if (held !== null) keepSamePerson(userIdOf(held), theirs);
  // A restore. The cookie is this person's, whatever id an older sign-in left,
  // and an older one left there would sign them out at the next page load.
  else tellOtherTabs(theirs);
  setAccessToken(tokens.access_token);
  return tokens.access_token;
}

// Every tab shares the cookie, so a refresh may bring the token of somebody who
// has signed in since. The browser has already stored the cookie that refresh
// rotated, and it is still that person's: their tabs lose nothing. Their token
// is dropped here. A token that does not say whose it is is refused, as a
// rejected refresh is.
function keepSamePerson(mine: string | null, theirs: string | null): void {
  if (mine === null || theirs === null) throw new ApiError(401, { detail: "Unreadable token" });
  if (mine === theirs) return;
  endForSomeoneElse();
  throw new SessionChangedError();
}

// The single-flight promise below lives in one tab, so the refresh also runs
// under a Web Lock every tab shares. Without it, two tabs whose access
// tokens expire together would send the same cookie at once. Under the lock
// the second tab waits, and by then the browser holds the first tab's
// rotated cookie, so it sends that one and rotates it in turn: one refresh
// per tab, each with its own access token. A tab cannot read the cookie to
// see that another tab rotated, and does not need to.
//
// Without the lock (navigator.locks missing: plain HTTP, old browsers,
// jsdom), the two refreshes do race, and the api makes that safe: the
// second gets the same rotated token back (auth_service._grace_resend), so
// both answers set the same live cookie and neither tab is signed out
// whichever the browser processes last (plan item 34, option 2's
// condition; tests/route/test_auth_routes.py).
const REFRESH_LOCK_NAME = "tenderos-refresh";

function underRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = (navigator as { locks?: LockManager }).locks;
  return locks ? locks.request(REFRESH_LOCK_NAME, work) : work();
}

// While a log out is pending (in this tab or another), no refresh is sent:
// the session is ending, and a refresh racing the log out call would only
// rotate a token the log out is about to revoke. Checked again under the
// lock, for a log out that started while this tab waited. So is the session: if
// it ended meanwhile, the cookie to rotate may be the next person's.
async function refreshTokens(): Promise<string> {
  const generation = sessionGeneration;
  if (logoutPending()) throw LOGGED_OUT();
  return underRefreshLock(async () => {
    if (logoutPending()) throw LOGGED_OUT();
    if (generation !== sessionGeneration) throw new SessionChangedError();
    return requestTokens(generation);
  });
}

// sentToken is the token the rejected request carried. If the stored token
// is already a different one, another request refreshed after this one was
// sent, so this one only needs to retry with it: without this check a 401
// arriving just after a refresh finished would start a second refresh.
function freshAccessToken(sentToken: string | null): Promise<string> {
  const current = getAccessToken();
  if (current !== null && current !== sentToken) return Promise.resolve(current);
  if (refreshInFlight === null) {
    refreshInFlight = refreshTokens().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

// Start-up, with no access token in this tab (a new tab, or the first load
// after signing in elsewhere): get one from the cookie before /auth/me, rather
// than letting /auth/me fail with a 401 first. Rejects with the refresh's
// ApiError (401: no live session) or a network error, as send()'s refresh does.
export function restoreSession(): Promise<string> {
  return freshAccessToken(null);
}

// A refresh the API rejected (a 4xx other than 429: the refresh token
// expired, or was signed with another key) ends the session. A network
// failure, a 5xx or a 429 says nothing about the session, so the tokens
// stay and the caller gets the original 401, the same split
// AuthContext.refresh() makes for /auth/me (KNOWN_LIMITATIONS.md, the
// B16/B17 destination entry). A 429 is transient, and behind a proxy that
// puts every user on one IP (Phase 4 blocker 1, limit 3) it is plausible:
// logging users out for it would turn a rate limit into a mass logout. A
// SessionChangedError is not an ApiError, so it ends nothing either: the
// storage already holds whatever session the user now has.
function refreshWasRejected(err: unknown): boolean {
  return err instanceof ApiError && err.status < 500 && err.status !== 429;
}

async function send<T>(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  auth: boolean,
): Promise<T> {
  return handleResponse<T>(await sendRaw(path, method, headers, body, auth));
}

// One attempt at a request, answered with a Response. Every request goes by
// fetch but a file, which goes by xhrTransport: only XMLHttpRequest says how
// many of its bytes have gone. sendWithRefresh takes either, so both keep the
// same session rules.
type Transport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: BodyInit | undefined },
) => Promise<Response>;

// same-origin is fetch's default; written out because the /api/auth routes
// depend on the cookie it sends.
const fetchTransport: Transport = (url, init) =>
  fetch(url, { ...init, credentials: "same-origin" });

// What a file's sender hears: how many bytes have gone, and a stop of its own.
export interface FileSending {
  onSent?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

const stopped = () => new DOMException("The file was stopped before it was sent.", "AbortError");

// A file, by XMLHttpRequest. It answers as fetch does, so everything after it
// reads the two alike: a Response for any status (handleResponse, ApiError and
// Retry-After as for fetch), a TypeError when no answer comes, an AbortError
// when it was stopped. It is stopped by its own signal, or by the end of the
// session it was sent in (nextSession).
//
// The bytes sent are not the file stored: nginx takes the whole body before
// the api reads any of it, so the answer can come a while after the last byte.
function xhrTransport({ onSent, signal }: FileSending = {}): Transport {
  return (url, { method, headers, body }) =>
    new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) {
        reject(stopped());
        return;
      }
      const xhr = new XMLHttpRequest();
      const stop = () => xhr.abort();
      const done = () => {
        filesBeingSent.delete(stop);
        signal?.removeEventListener("abort", stop);
      };
      xhr.open(method, url);
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      // Set before send(), or a browser may send no upload events at all.
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onSent?.(event.loaded, event.total);
      };
      xhr.upload.onload = (event) => onSent?.(event.loaded, event.total);
      xhr.onload = () => {
        done();
        if (xhr.status < 200 || xhr.status > 599) reject(new TypeError("No answer came."));
        else resolve(responseOf(xhr));
      };
      xhr.onerror = () => {
        done();
        reject(new TypeError("The connection was lost."));
      };
      xhr.onabort = () => {
        done();
        reject(stopped());
      };
      filesBeingSent.add(stop);
      signal?.addEventListener("abort", stop, { once: true });
      xhr.send((body ?? null) as XMLHttpRequestBodyInit | null);
    });
}

// The answer as a Response, headers and all, so Retry-After reads as it does
// from fetch. Only the headers CORS lets this page see are there, as with fetch.
function responseOf(xhr: XMLHttpRequest): Response {
  const headers = new Headers();
  for (const line of xhr.getAllResponseHeaders().split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const noBody = [204, 205, 304].includes(xhr.status);
  return new Response(noBody ? null : xhr.responseText, { status: xhr.status, headers });
}

// send() reads the Response as JSON; fetchDocumentFile reads a file's bytes.
// Both get the same session handling, because both go through here, and so do
// the files sent by xhrTransport.
async function sendRaw(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  auth: boolean,
  transport: Transport = fetchTransport,
  sendBytes?: number,
): Promise<Response> {
  const response = await sendWithRefresh(path, method, headers, body, auth, transport, sendBytes);
  if (response.status === 403) forbiddenHandler?.();
  return response;
}

// How long a file of this many bytes may take to send: at 1 Mbit/s (125,000
// bytes a second), as slow as a person adding a bid's documents is expected
// to be, and a minute more for the api to read it and answer. Design numbers,
// not measured. A token with less time left than that is refreshed before the
// file goes (sendWithRefresh). A token that does not say when it ends is not:
// its 401, if it comes, is handled as any other.
const SLOWEST_SEND_BYTES_PER_SECOND = 125_000;
const ANSWER_MARGIN_SECONDS = 60;

function endsBeforeSent(token: string, sendBytes: number): boolean {
  const left = secondsLeft(token);
  if (left === null) return false;
  return left < sendBytes / SLOWEST_SEND_BYTES_PER_SECOND + ANSWER_MARGIN_SECONDS;
}

// PR 54: the request and its one refresh-and-retry, returning the Response
// itself.
//
// A request belongs to the session it was sent in. Once that has ended it is
// not sent again, whoever is signed in by then, and its 401 ends nothing: the
// caller gets the 401.
//
// A file's retry sends the whole file again: the api reads a form before it
// checks the token, so its 401 comes after the last byte. So a file whose send
// may outlast the token (sendBytes, its size) refreshes the token first, by
// the same refresh a 401 makes, with the same rules: refused, or bringing
// somebody else's token, it ends the session, and the file is not sent; not
// answered (a network failure, a 5xx, a 429), it keeps the session, and the
// file goes with the token there is.
async function sendWithRefresh(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  auth: boolean,
  transport: Transport = fetchTransport,
  sendBytes?: number,
): Promise<Response> {
  const attempt = (token: string | null) => {
    const withAuth = { ...headers };
    if (auth && token) withAuth["Authorization"] = `Bearer ${token}`;
    return transport(`${BASE_URL}${path}`, { method, headers: withAuth, body });
  };

  const session = sessionGeneration;
  const ended = () => session !== sessionGeneration;
  let sentToken = auth ? getAccessToken() : null;
  if (sentToken !== null && sendBytes !== undefined && endsBeforeSent(sentToken, sendBytes)) {
    try {
      sentToken = await freshAccessToken(sentToken);
    } catch (err) {
      if (refreshWasRejected(err) && !ended()) expireSession();
    }
    if (ended()) throw stopped();
  }
  const response = await attempt(sentToken);
  if (response.status !== 401 || !auth || NO_REFRESH_PATHS.has(path) || ended()) {
    return response;
  }
  // A screen still up after its session ended (a log out waiting for its
  // answer). The cookie may be somebody else's by now, so no refresh.
  if (sentToken === null) {
    expireSession();
    return response;
  }

  let token: string;
  try {
    token = await freshAccessToken(sentToken);
  } catch (err) {
    if (refreshWasRejected(err) && !ended()) expireSession();
    return response;
  }
  if (ended()) return response;

  // Once only: a 401 with a token just issued means the session is over
  // (the user deactivated, the signing key rotated), and refreshing again
  // would loop.
  const retried = await attempt(token);
  if (retried.status === 401 && !ended()) expireSession();
  return retried;
}

// Not exported - every route gets its own named function below (or in a
// screen's own api/*.ts module as screens are built), never called with a
// raw path from outside this module. Keeps the "one function per Part G
// route" contract real rather than a suggestion.
async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true, idempotencyKey } = options;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  // The api requires it on login and register (and on refresh and logout,
  // which send their own); /auth/me ignores it.
  if (path.startsWith("/auth/")) Object.assign(headers, CLIENT_HEADERS);

  return send<T>(
    path,
    method,
    headers,
    body === undefined ? undefined : JSON.stringify(body),
    auth,
  );
}

// Separate from apiFetch, not a variant of it: a multipart body must not
// carry a JSON Content-Type header (the browser sets its own, including
// the multipart boundary) and is never JSON.stringify'd.
// `fields`: plain text form fields sent beside the file (PR 57: the bid
// upload's `kind`).
//
// Every file goes by xhrTransport, whichever screen sends it, so a file ends
// with its session wherever it was sent from.
function sendFile(
  path: string,
  file: File,
  fields?: Record<string, string>,
  sending?: FileSending,
): Promise<Response> {
  const formData = new FormData();
  formData.append("file", file);
  for (const [name, value] of Object.entries(fields ?? {})) formData.append(name, value);

  return sendRaw(path, "POST", {}, formData, true, xhrTransport(sending), file.size);
}

async function apiUpload<T>(path: string, file: File, fields?: Record<string, string>): Promise<T> {
  return handleResponse<T>(await sendFile(path, file, fields));
}

// uploadResumes (G6) is the one route taking multiple files under one
// field name ("files", matching routes/knowledge.py's own UploadFile
// list parameter) - a second small helper rather than overloading
// apiUpload's single-file signature.
async function apiUploadMultiple<T>(path: string, files: File[]): Promise<T> {
  const formData = new FormData();
  for (const file of files) formData.append("files", file);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);

  return handleResponse<T>(await sendRaw(path, "POST", {}, formData, true, xhrTransport(), bytes));
}

// ----------------------------------------------------------------------
// G1. Auth - mirrors apps/api/src/tenderos_api/schemas/auth.py exactly
// ----------------------------------------------------------------------

export interface UserResponse {
  id: string;
  email: string;
  // PR 48: required; every user has one (migration 052).
  display_name: string;
  is_active: boolean;
}

export interface RegisterRequest {
  email: string;
  password: string;
  organization_name: string;
  display_name: string;
}

export interface RegisterResponse {
  user: UserResponse;
  organization_id: string;
  access_token: string;
  token_type: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

// Plan item 34, option 2: no refresh_token; the api sets it as a cookie.
export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface MeMembership {
  organization_id: string;
  // PR 48: the organisation switcher labels each membership by name.
  organization_name: string;
  role: string;
  // PR 67: what this role may do in this organisation, sorted by name. The
  // api checks the role again on every request.
  actions: PermissionAction[];
}

export interface MeResponse {
  user: UserResponse;
  memberships: MeMembership[];
}

// PR 67: every action name the api's role table uses (schemas/permissions.py;
// tests/unit/test_permission_actions.py keeps the two equal). Names only:
// which role may take which action comes from the api, never from here.
export type PermissionAction =
  | "approve_compliance"
  | "approve_cost_budget"
  | "build_submission_pack"
  | "cancel_workflow_run"
  | "create_bid"
  | "decide_finding_resolution_gate"
  | "edit_proposal"
  | "final_readiness_approval"
  | "generate_readiness"
  | "manage_company_papers"
  | "manage_money_papers"
  | "manage_people_records"
  | "manage_users_roles"
  | "reground_claims"
  | "resolve_commercial_finding"
  | "resolve_redteam_finding"
  | "review_requirements"
  | "select_resource"
  | "trigger_graph_projection"
  | "upload_client_docs"
  | "view_bid"
  | "view_compliance_trace"
  | "view_gates"
  | "view_graph"
  | "view_knowledge"
  | "view_members"
  | "view_money_papers"
  | "view_personal_details"
  | "view_pricing"
  | "view_proposal_trace"
  | "view_readiness"
  | "view_submission_pack"
  | "view_workflow";

// PR 67: one row of GET /auth/role-permissions (every role, for any signed-in
// person), in the api's order of roles.
export interface RolePermissionsResponse {
  role: string;
  actions: PermissionAction[];
}

// PR 49: the answer to POST /organizations/{org_id}/memberships (adding a
// member).
export interface MembershipResponse {
  id: string;
  organization_id: string;
  user_id: string;
  display_name: string;
  role: string;
  created_at: string;
}

// PR 48: one row of GET /organizations/{org_id}/members. email is null unless
// the person asking is an admin: everyone has one, so null means hidden.
export interface MemberResponse {
  user_id: string;
  display_name: string;
  role: string;
  email: string | null;
}

// PR 49: one row of GET /workflow-runs/{run_id}/events, kept in step with
// the api; no screen calls it yet. actor_name is the acting person's display
// name when actor_type is "user", null for a system actor.
export interface AuditEventResponse {
  id: string;
  actor_type: string;
  actor_id: string;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  created_at: string;
}

// Plan item 34, options 3 and 2: logout ends the session on the server too.
// POST /auth/logout revokes the cookie's whole refresh-token family, clears
// the cookie, and needs no access token, which may already have expired.
// Access tokens already issued are not revoked: one stays valid until it
// expires, up to JWT_ACCESS_MINUTES (15).
//
// In order:
// 1. The marker goes into localStorage and this tab's access token is
//    cleared, BEFORE the call (plan item 39's review), so a tab closed during
//    the wait stays signed out. The other tabs get the marker's `storage`
//    event and sign out at once (AuthContext); their access tokens are their
//    own, so nothing else would tell them for up to 15 minutes.
// 2. The call, with keepalive, so it can finish after the tab has gone
//    (KNOWN_LIMITATIONS.md says how far that was observed). Same-origin, so
//    no preflight. Bounded, and the caller still waits for it.
// 3. A 204 means the family is revoked and the cookie gone: the marker is
//    cleared. Any other outcome leaves it, and the next page load in any tab
//    sends the call again before showing the login screen (AuthContext), so
//    a lost call cannot leave the browser able to sign straight back in.
const LOGOUT_TIMEOUT_MS = 5_000;

// True while logout() runs. The access token is already gone by then, so a
// screen polling during the wait gets a 401 and expires the session.
// AuthProvider reads this to treat that expiry as the deliberate log out it
// is, with no page to return to.
let loggingOut = false;
let logoutInFlight: Promise<void> | null = null;

export function isLoggingOut(): boolean {
  return loggingOut;
}

export function logout(): Promise<void> {
  logoutInFlight ??= endSession().finally(() => {
    logoutInFlight = null;
  });
  return logoutInFlight;
}

async function endSession(): Promise<void> {
  localStorage.setItem(LOGOUT_MARKER_KEY, new Date().toISOString());
  clearTokens();
  loggingOut = true;
  try {
    const response = await fetch(`${BASE_URL}/auth/logout`, {
      method: "POST",
      headers: CLIENT_HEADERS,
      credentials: "same-origin",
      keepalive: true,
      signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
    });
    if (response.status === 204) localStorage.removeItem(LOGOUT_MARKER_KEY);
  } catch {
    // Best effort: a network failure or the timeout still logs out here, and
    // the marker stays for the next load to finish the job.
  } finally {
    loggingOut = false;
  }
}

// The api sets the refresh cookie on these two (plan item 34, option 2).
// Each waits for this tab's log out call, if one is still out: that call's
// answer clears the cookie by name and path, so arriving after the new
// session's Set-Cookie it would delete the new cookie. Bounded by the log
// out's own 5 s.
//
// Each then takes the lock every tab refreshes under. A refresh already on its
// way finishes first, so its answer cannot put the last person's cookie back
// over the one set here. Neither ever refreshes (auth is false, so a 401 goes
// straight to the form), so neither can wait for the lock it holds.
//
// The lock is held no longer than a refresh may hold it, or a sign-in that
// hangs would stop every tab from refreshing. The sign-in itself goes on.
async function signIn<T>(path: string, body: unknown): Promise<T> {
  await logoutInFlight;
  const sent = await underRefreshLock(async () => {
    const answer = apiFetch<T>(path, { method: "POST", body, auth: false });
    await settledWithin(answer, REFRESH_TIMEOUT_MS);
    // In an object: an async function would wait for a bare promise.
    return { answer };
  });
  return sent.answer;
}

function settledWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

export function register(body: RegisterRequest): Promise<RegisterResponse> {
  return signIn<RegisterResponse>("/auth/register", body);
}

export function login(body: LoginRequest): Promise<TokenResponse> {
  return signIn<TokenResponse>("/auth/login", body);
}

export function me(): Promise<MeResponse> {
  return apiFetch<MeResponse>("/auth/me");
}

// The person's own display name, in every organisation they belong to. 422 when
// it breaks the api's rule (organisation/nameRule.ts has the same one).
export function updateMyName(displayName: string): Promise<MeResponse> {
  return apiFetch<MeResponse>("/auth/me", { method: "PATCH", body: { display_name: displayName } });
}

export function listRolePermissions(): Promise<RolePermissionsResponse[]> {
  return apiFetch<RolePermissionsResponse[]>("/auth/role-permissions");
}

// ----------------------------------------------------------------------
// Members of an organisation - mirrors
// apps/api/src/tenderos_api/schemas/memberships.py. Everyone in it may read the
// list; the other three are an admin's, and answer 403 to anyone else. A repeat
// of any of them changes nothing more, so none carries an Idempotency-Key.
// ----------------------------------------------------------------------

// By display name.
export function listMembers(organizationId: string): Promise<MemberResponse[]> {
  return apiFetch<MemberResponse[]>(`/organizations/${organizationId}/members`);
}

// Someone who already has an account: 404 USER_NOT_FOUND otherwise, and 409
// ALREADY_MEMBER for someone who is there.
export function addMember(
  organizationId: string,
  body: { email: string; role: string },
): Promise<MembershipResponse> {
  return apiFetch<MembershipResponse>(`/organizations/${organizationId}/memberships`, {
    method: "POST",
    body,
  });
}

// 404 MEMBER_NOT_FOUND, and 409 LAST_ADMIN when no admin would be left. Both
// hold for removing too, and for the person's own membership.
export function changeMemberRole(
  organizationId: string,
  userId: string,
  role: string,
): Promise<MemberResponse> {
  return apiFetch<MemberResponse>(`/organizations/${organizationId}/members/${userId}`, {
    method: "PATCH",
    body: { role },
  });
}

export function removeMember(organizationId: string, userId: string): Promise<void> {
  return apiFetch<void>(`/organizations/${organizationId}/members/${userId}`, {
    method: "DELETE",
  });
}

// ----------------------------------------------------------------------
// G2. Tenders - mirrors apps/api/src/tenderos_api/schemas/tenders.py
// ----------------------------------------------------------------------

// PR 51 (decision 0147): a bid's status (ck_tender_status). Nothing in the
// workflow writes it; a person does, through PATCH. "created" is the one open
// status; the Home read lists open bids by default.
export type TenderStatus = "created" | "submitted" | "withdrawn" | "won" | "lost";

export interface TenderResponse {
  id: string;
  organization_id: string;
  name: string;
  client_name: string | null;
  // PR 50 (decision 0146): the bid's facts. Optional: creating a bid replays
  // the answer stored before PR 50 added them.
  tender_number?: string | null;
  // INR, as a decimal string ("1500000.00"), never a number.
  estimated_value?: string | null;
  // Always written in IST ("2027-03-31T15:00:00+05:30").
  submission_due_at?: string | null;
  // The due's IST calendar date ("2027-03-31").
  submission_due_date?: string | null;
  // False: the due was given as a date alone; show "time not set".
  due_time_set?: boolean;
  // PR 51: "created" is open; the other four close a bid.
  status: TenderStatus;
  state_version: number;
  created_by: string | null;
  // PR 49: the creator's display name. Optional: creating a bid replays the
  // answer stored before PR 49 added it.
  created_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

// PR 50: submission_due_at is a date alone ("2027-03-31": due at the end of
// that IST day) or a date and time with its offset
// ("2027-03-31T15:00:00+05:30"); a time without an offset is refused (422).
// estimated_value is a string of digits with at most two decimal places.
// An unknown field (the removed submission_date) is refused.
export interface TenderCreateRequest {
  name: string;
  client_name?: string | null;
  tender_number?: string | null;
  estimated_value?: string | null;
  submission_due_at?: string | null;
}

// PATCH /tenders/{id}: a field not sent is left alone; null clears
// client_name, tender_number, estimated_value and submission_due_at. There is
// no version check: the last write wins (bid/saveDetails.ts reads first).
export interface TenderUpdateRequest {
  name?: string;
  client_name?: string | null;
  tender_number?: string | null;
  estimated_value?: string | null;
  submission_due_at?: string | null;
  // PR 51: any other value is refused (422).
  status?: TenderStatus;
}

// PR 51 (decision 0147): where a bid is. The Home read
// (GET /organizations/{org_id}/tenders) and the bid read
// (GET /tenders/{tender_id}) serve the same item, built by the same backend
// code (domain/bid_progress.py decides the phase and the outcome), so no
// screen works either out for itself. Who holds the bid follows from it:
// open_gate.can_decide is "Needs you"; an active run with no open gate is
// TenderOS working; outcome.kind "signed_off" is Approved.

export interface BidPhase {
  number: 1 | 2 | 3;
  label: "The tender" | "Our response" | "Submission";
}

// Requirement extraction's batches answered out of batches to answer. It
// never goes down, across a retry too. Done equal to total while the run is
// still at extracting_requirements: the mandatory requirements are being
// checked.
export interface ExtractionProgress {
  done: number;
  total: number;
}

// The run's step: where it is, or where it ended (null before its first
// step). The graph's fine-grained statuses (core/enums.py RUN_STEPS).
export type RunStep =
  | "planning"
  | "extracting_requirements"
  | "awaiting_requirement_review"
  | "awaiting_cost_budget_review"
  | "running_specialists"
  | "awaiting_compliance_review"
  | "awaiting_resource_selection"
  | "awaiting_commercial_approval"
  | "drafting"
  | "projecting_graph"
  | "red_teaming"
  | "awaiting_finding_resolution"
  | "generating_readiness"
  | "awaiting_final_approval";

// The bid's latest run.
export interface BidRunSummary {
  id: string;
  status: string;
  step: RunStep | null;
  revision_count: number;
  max_revisions: number;
  // PR 59: reviews sent back so far, and the run's limit.
  send_back_count: number;
  max_send_backs: number;
  started_at: string | null;
  completed_at: string | null;
  extraction: ExtractionProgress | null;
}

// Every document on the bid, by parse status: total 0 is "Add the tender
// documents"; no run and parsed equal to total is "Start the run".
export interface BidDocumentCounts {
  total: number;
  parsed: number;
  failed: number;
}

// The final review's snapshot without its blocker list.
export interface FinalReadinessCounts {
  ready: boolean;
  blocker_count: number;
  counts: ReadinessCounts | null;
}

interface OpenGateBase {
  gate_id: string;
  requested_at: string;
  deciders: GateDecider[];
  can_decide: boolean;
}

export interface OpenComplianceReview extends OpenGateBase {
  gate_type: "compliance_review";
  summary: ComplianceReviewSummary;
  // Not the snapshot's: how many answers need a person now and are closed to
  // the signed-in person (LiveComplianceReviewSummary).
  closed_needs_judgement_count: number;
}

// The latest run's review waiting on a person. Its summary is the snapshot
// from when the review opened; the review page shows live counts.
export type BidOpenGate =
  | (OpenGateBase & { gate_type: "requirement_review"; summary: RequirementReviewSummary })
  | OpenComplianceReview
  | (OpenGateBase & { gate_type: "resource_selection"; summary: ResourceSelectionSummary })
  | (OpenGateBase & { gate_type: "commercial_approval"; summary: CommercialApprovalSummary })
  | (OpenGateBase & { gate_type: "finding_resolution"; summary: FindingResolutionSummary })
  | (OpenGateBase & { gate_type: "cost_budget"; summary: CostBudgetSummary })
  | (OpenGateBase & { gate_type: "final_readiness"; summary: FinalReadinessCounts });

export type RunFailureCode =
  | "TIMED_OUT"
  | "WORKER_LOST"
  | "NEXT_STEP_NOT_STARTED"
  | "AI_PROVIDER_FAILED"
  | "AI_ANSWER_UNREADABLE"
  | "UNEXPECTED_ERROR";

// A fixed code and its plain message ("Timed out taking requirements").
export interface RunFailureReason {
  code: RunFailureCode;
  message: string;
}

// How the latest run ended. gate_type and the decider: the final review
// for signed_off, the review that asked for changes, or the one a reviewer
// stopped the bid at.
export interface BidOutcome {
  kind: "signed_off" | "changes_requested" | "cancelled" | "stopped" | "failed";
  gate_type: string | null;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  reason: RunFailureReason | null;
}

export interface BidListItemResponse extends TenderResponse {
  phase: BidPhase;
  documents: BidDocumentCounts;
  run: BidRunSummary | null;
  open_gate: BidOpenGate | null;
  outcome: BidOutcome | null;
}

export type BidListState = "open" | "closed" | "all";

// Open bids by default; closest due first, no due last, then by name.
export function listTenders(
  orgId: string,
  state: BidListState = "open",
): Promise<BidListItemResponse[]> {
  return apiFetch<BidListItemResponse[]>(`/organizations/${orgId}/tenders?state=${state}`);
}

// The key makes a second try safe: the api answers the same key and the same
// body with the first bid, so a try whose answer was lost does not make two
// (newbid/attemptKeys.ts says which key a try carries).
export function createTender(
  orgId: string,
  body: TenderCreateRequest,
  idempotencyKey: string,
): Promise<TenderResponse> {
  return apiFetch<TenderResponse>(`/organizations/${orgId}/tenders`, {
    method: "POST",
    body,
    idempotencyKey,
  });
}

// PR 51: the bid list's item for this one bid.
export function getTender(tenderId: string): Promise<BidListItemResponse> {
  return apiFetch<BidListItemResponse>(`/tenders/${tenderId}`);
}

// Changes a bid's details, or its status. Bid managers and admins (create_bid).
export function updateTender(tenderId: string, body: TenderUpdateRequest): Promise<TenderResponse> {
  return apiFetch<TenderResponse>(`/tenders/${tenderId}`, { method: "PATCH", body });
}

// PR 52: a bid's history (GET /tenders/{tender_id}/history), mirrors
// apps/api/src/tenderos_api/schemas/history.py. Rows grouped on the server:
// one actor, one family, no more than 10 minutes between rows. An entry
// carries action keys, the actor, times, counts and target labels, never a
// before or after value or a note. Pricing rows reach pricing roles only.
// tests/unit/test_history_schema.py holds these lists equal to the API's.
export type HistoryFamily =
  | "bid"
  | "documents"
  | "run"
  | "tenderos_work"
  | "requirements"
  | "submission_items"
  | "compliance"
  | "team"
  | "knowledge"
  | "proposal"
  | "red_team"
  | "reviews"
  | "pricing";

export type HistoryActionKey =
  | "bid_created"
  | "bid_marked_submitted"
  | "bid_marked_withdrawn"
  | "bid_marked_won"
  | "bid_marked_lost"
  | "bid_reopened"
  | "bid_details_edited"
  | "submission_pack_requested"
  | "claims_check_again_requested"
  | "document_added"
  | "document_processed_again"
  | "document_kind_changed"
  | "document_replaced"
  | "document_removed"
  | "run_started"
  | "run_cancelled"
  | "run_stopped_worker_lost"
  | "run_stopped_timed_out"
  | "work_finished"
  | "submission_pack_built"
  | "requirement_confirmed"
  | "requirement_set_aside"
  | "requirement_restored"
  | "requirement_edited"
  | "requirements_merged"
  | "requirement_split"
  | "requirement_check_requested"
  | "submission_item_changed"
  | "compliance_approved"
  | "compliance_confirmed_together"
  | "compliance_overridden"
  | "compliance_tenderos_answer_taken"
  | "compliance_approval_cleared_on_reevaluation"
  | "compliance_approval_cleared_on_requirement_edit"
  | "compliance_check_requested"
  | "candidate_selected"
  | "candidate_deselected"
  | "knowledge_selected"
  | "knowledge_deselected"
  | "knowledge_change_reapply_requested"
  | "proposal_section_edited"
  | "redteam_finding_resolved"
  | "review_decided"
  | "review_sent_back"
  | "pricing_finding_resolved"
  | "pricing_unit_set";

// What a label's fields hold, by kind: document (name: file name);
// requirement and compliance_entry (code: the requirement's code, name: its
// opening words); proposal_section (name); approval_gate (name: the review
// type, detail: its decision); role_match (name: the role, detail: the
// person); redteam_finding (name: its category); submission_item (name);
// pricing_finding (name: its type, detail: the sheet); knowledge_item
// (name: its title, detail: its type); workflow_task (name: the task type).
// A target since removed has no name.
export type HistoryTargetKind =
  | "document"
  | "requirement"
  | "compliance_entry"
  | "proposal_section"
  | "approval_gate"
  | "role_match"
  | "redteam_finding"
  | "submission_item"
  | "pricing_finding"
  | "knowledge_item"
  | "workflow_task";

export interface HistoryActor {
  kind: "person" | "tenderos";
  user_id: string | null;
  display_name: string | null;
}

export interface HistoryTargetLabel {
  kind: HistoryTargetKind;
  id: string;
  name: string | null;
  code: string | null;
  detail: string | null;
}

export interface BidHistoryEntry {
  id: string;
  family: HistoryFamily;
  actor: HistoryActor;
  at: string;
  first_at: string;
  count: number;
  counts: Partial<Record<HistoryActionKey, number>>;
  labels: Partial<Record<HistoryActionKey, HistoryTargetLabel[]>>;
}

export interface BidHistoryPage {
  entries: BidHistoryEntry[];
  next_cursor: string | null;
}

// Newest first; pass a page's next_cursor for the older page. limit 1 to 50.
export function getBidHistory(
  tenderId: string,
  cursor?: string,
  limit?: number,
): Promise<BidHistoryPage> {
  const params = new URLSearchParams();
  if (cursor !== undefined) params.set("cursor", cursor);
  if (limit !== undefined) params.set("limit", String(limit));
  const query = params.toString();
  return apiFetch<BidHistoryPage>(`/tenders/${tenderId}/history${query ? `?${query}` : ""}`);
}

// ----------------------------------------------------------------------
// G2. Documents - mirrors apps/api/src/tenderos_api/schemas/documents.py
// ----------------------------------------------------------------------

export interface DocumentResponse {
  id: string;
  tender_id: string | null;
  organization_id: string | null;
  side: string;
  doc_type: string;
  filename: string;
  sha256: string;
  mime_type: string | null;
  file_size_bytes: number | null;
  page_count: number | null;
  parse_status: string;
  version: number;
  created_at: string;
  // PR 54 (decision 0150). Optional: an answer cached before PR 54 lacks
  // them.
  // A workbook's sheets; null for other types and for a workbook processed
  // before PR 54 (not counted yet, which is not zero).
  sheet_count?: number | null;
  // Who uploaded the file; both null when that account is gone.
  uploaded_by?: string | null;
  uploaded_by_name?: string | null;
  // PR 57: who gave the document its kind, and when. All three null while
  // the kind is TenderOS's guess from the file's name; the time alone is set
  // when that account is gone. Optional: an answer cached before PR 57 lacks
  // them. A workbook's unit is not here: it is pricing data
  // (PricingDocumentResponse.amount_unit).
  kind_set_by?: string | null;
  kind_set_by_name?: string | null;
  kind_set_at?: string | null;
  // Whether requirement extraction has read the document. Null for a
  // library document. parts_unread of parts_total are not read yet; both
  // null for a kind extraction never reads.
  extraction_state?: ExtractionState | null;
  parts_total?: number | null;
  parts_unread?: number | null;
  // A running extraction has this document on its list. Shown beside the
  // state, never instead of it: nothing is read until the extraction ends.
  being_read?: boolean;
  // Why the parse failed, only while parse_status is "failed": a fixed code
  // and its fixed sentence.
  failure_code?: IngestionFailureCode | null;
  failure_message?: string | null;
  // PR 57b: the document's place among its file's versions. Only the
  // current version counts on the bid; listDocuments leaves the others out
  // unless asked. superseded_by_document_id is the version that replaced
  // this one, null while it is current. Optional: an answer cached before
  // PR 57b lacks them.
  is_current?: boolean;
  superseded_at?: string | null;
  supersedes_document_id?: string | null;
  superseded_by_document_id?: string | null;
}

// PR 57: the kinds a person may give a bid's document
// (core/document_kinds.BID_SETTABLE_KINDS; the same test holds the two
// equal). doc_type itself stays a string: a document can hold a kind that is
// not on this list (the library's capability_statement, or one this version
// does not know). "pricing_workbook" is refused for a file that is not .xlsx.
export type BidDocumentKind =
  | "rfp"
  | "amendment"
  | "clarification"
  | "annexure"
  | "unclassified"
  | "pricing_workbook"
  | "resume"
  | "certification_documents"
  | "employee_master"
  | "bidder_document";

// PR 54: core/document_kinds.ExtractionState.
// tests/unit/test_document_client_types.py holds the two equal.
export type ExtractionState =
  "no_text" | "not_a_requirement_source" | "not_parsed" | "not_read" | "partly_read" | "read";

// PR 54: domain/ingestion_failures.py's six codes (the same test).
// PR 57b: BEING_READ is on the ingestion run only. The re-parse met a
// running requirement extraction and wrote nothing, and the document stays
// parsed, so a document read never serves it as its failure.
export type IngestionFailureCode =
  | "BEING_READ"
  | "FILE_PROTECTED"
  | "FILE_UNREADABLE"
  | "INTERNAL_ERROR"
  | "STORAGE_UNAVAILABLE"
  | "TEXT_RECOGNITION_FAILED"
  | "UNSUPPORTED_TYPE";

// ----------------------------------------------------------------------
// PR 54: a document's file (GET /documents/{id}/file, decision 0150)
// ----------------------------------------------------------------------
//
// The file is fetched with the session's token and held as a Blob. A Blob
// carries none of the response's headers (no nosniff, no sandbox, no
// attachment), and a blob: URL has THIS page's origin: a web page opened
// from one would run script as TenderOS. So this module decides what the
// Blob is, and never lets the response decide:
//
// - The Blob's type is one of the two literals below. It is never the
//   response's Content-Type.
// - A file is "viewable" (opened in a tab) only when the server answered
//   inline AND said PDF AND the bytes start with the PDF signature. The
//   server answers inline only for a stored PDF that starts as one
//   (file_headers.py), so the three agree for every real PDF; a response
//   where they do not is saved, never opened.
// - Everything else is application/octet-stream and is saved through a
//   download link, never opened in a tab.
// - The object URL is revoked once it has been used.
const PDF_TYPE = "application/pdf";
const SAVED_TYPE = "application/octet-stream";
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const FALLBACK_FILENAME = "document";
// How long an object URL lives after it is handed to the browser: long
// enough for a new tab to load it or a download to start. A tab that has
// loaded the file keeps showing it afterwards; reloading that tab does not
// (KNOWN_LIMITATIONS.md).
export const OBJECT_URL_LIFETIME_MS = 60_000;

export interface DocumentFile {
  filename: string;
  // True for a PDF the browser may show; false for a file to save.
  viewable: boolean;
  // Typed by this module: application/pdf when viewable, else
  // application/octet-stream.
  blob: Blob;
}

function dispositionIsInline(header: string | null): boolean {
  return header !== null && /^\s*inline\s*(;|$)/i.test(header);
}

// The file's name from Content-Disposition: filename* (RFC 5987, the real
// name) before filename (its ASCII fallback). Never a path: separators and
// control characters become "_".
export function filenameFromDisposition(header: string | null): string {
  let name: string | null = null;
  if (header !== null) {
    const encoded = /filename\*\s*=\s*UTF-8''([^;]*)/i.exec(header);
    if (encoded) {
      try {
        name = decodeURIComponent(encoded[1].trim());
      } catch {
        name = null; // a malformed escape: fall back to the plain name
      }
    }
    if (name === null) {
      const plain = /filename\s*=\s*"([^"]*)"/i.exec(header);
      if (plain) name = plain[1];
    }
  }
  // eslint-disable-next-line no-control-regex
  const cleaned = (name ?? "").replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim();
  return cleaned === "" ? FALLBACK_FILENAME : cleaned;
}

function startsWithPdfSignature(bytes: Uint8Array): boolean {
  return PDF_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

// Fetches a document's file. Rejects with ApiError as every call here does:
// 403 DOCUMENT_RESTRICTED when the caller's role may not open it (see
// documentRestrictedTo), 404 when the document or its file is gone.
export async function fetchDocumentFile(documentId: string): Promise<DocumentFile> {
  const response = await sendRaw(`/documents/${documentId}/file`, "GET", {}, undefined, true);
  if (!response.ok) return handleResponse<DocumentFile>(response);

  const bytes = new Uint8Array(await response.arrayBuffer());
  const saidPdf = (response.headers.get("Content-Type") ?? "").split(";")[0].trim() === PDF_TYPE;
  const viewable =
    dispositionIsInline(response.headers.get("Content-Disposition")) &&
    saidPdf &&
    startsWithPdfSignature(bytes);
  return {
    filename: filenameFromDisposition(response.headers.get("Content-Disposition")),
    viewable,
    blob: new Blob([bytes], { type: viewable ? PDF_TYPE : SAVED_TYPE }),
  };
}

// Opens an empty tab for a PDF that is still to be fetched. Call it inside the
// press itself: a browser lets a page open a tab then, and may block one that
// is opened after a wait. Null when the browser refused, and when it saves
// PDFs instead of showing them, where the tab would stay empty; presentDocumentFile
// then does what it does without one.
//
// The caller closes the tab if the file does not come. The tab cannot reach
// back into this page (opener is cleared).
export function openTabForFile(waitingWords: string): Window | null {
  if (navigator.pdfViewerEnabled === false) return null;
  const tab = window.open("", "_blank");
  if (tab === null) return null;
  tab.opener = null;
  tab.document.title = waitingWords;
  tab.document.body.textContent = waitingWords;
  return tab;
}

// Hands a fetched file to the browser: a viewable PDF opens in a new tab
// (at `page` when given), anything else is saved under its name. A file
// that is not viewable is never opened, whatever the caller asks.
//
// tab: one openTabForFile opened for this file. A viewable PDF is shown there,
// unless the person has closed it; for a file to save, it is closed.
export function presentDocumentFile(
  file: DocumentFile,
  page?: number,
  tab: Window | null = null,
): void {
  const url = URL.createObjectURL(file.blob);
  const viewable = file.viewable && file.blob.type === PDF_TYPE;
  const atPage =
    page !== undefined && Number.isInteger(page) && page > 0 ? `${url}#page=${page}` : url;

  if (viewable && tab !== null) {
    if (!tab.closed) tab.location.replace(atPage);
  } else {
    tab?.close();
    const link = document.createElement("a");
    if (viewable) {
      link.href = atPage;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link.href = url;
      link.download = file.filename;
    }
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
}

export type DocumentRestrictedTo = "pricing" | "money_papers" | "personal_details" | "nobody";

const RESTRICTED_TO: readonly DocumentRestrictedTo[] = [
  "pricing",
  "money_papers",
  "personal_details",
  "nobody",
];

// Who can open a file this caller was refused: the word a 403
// DOCUMENT_RESTRICTED carries (the same word a withheld citation carries).
// Null for any other error.
export function documentRestrictedTo(err: unknown): DocumentRestrictedTo | null {
  if (!(err instanceof ApiError) || err.status !== 403) return null;
  const error = (err.body as { error?: { code?: string; details?: { restricted_to?: unknown } } })
    ?.error;
  if (error?.code !== "DOCUMENT_RESTRICTED") return null;
  const word = error.details?.restricted_to;
  return RESTRICTED_TO.find((one) => one === word) ?? "nobody";
}

// PR 57b: the bid's current documents; includeSuperseded adds the versions
// they replaced (is_current false).
export function listDocuments(
  tenderId: string,
  includeSuperseded = false,
): Promise<DocumentResponse[]> {
  const query = includeSuperseded ? "?include_superseded=true" : "";
  return apiFetch<DocumentResponse[]>(`/tenders/${tenderId}/documents${query}`);
}

// Adds a file to a bid, for the tab's upload store (uploads/uploadStore.ts):
// with how many bytes have gone, a stop, and whether the file was new.
// `existed` is the 200 the api gives the same bytes already on the bid, under
// whatever name; a new file is 202. Rejects with an ApiError, and with the
// transport's TypeError or AbortError when no answer came.
//
// PR 57: `kind` is the uploader's own choice of kind, recorded as theirs
// (kind_set_by). Without it TenderOS guesses from the file's name. A kind the
// file cannot be given is 422 DOCUMENT_KIND_INVALID and nothing is stored. A
// file already on the bid is returned as it is, its kind unchanged.
export async function uploadDocumentWithProgress(
  tenderId: string,
  file: File,
  sending: FileSending,
  kind?: BidDocumentKind,
): Promise<{ document: DocumentResponse; existed: boolean }> {
  const fields = kind === undefined ? undefined : { kind };
  const response = await sendFile(`/tenders/${tenderId}/documents`, file, fields, sending);
  const document = await handleResponse<DocumentResponse>(response);
  return { document, existed: response.status === 200 };
}

// PR 57: gives a bid's document its kind. The roles that upload may call it.
// The kind it already has changes nothing and answers 200, so no
// Idempotency-Key. Refused with an ApiError and nothing stored:
// 403 DOCUMENT_RESTRICTED (documentRestrictedTo reads the word): the document
// is of a kind this caller cannot open, and only someone who can may move it;
// 422 DOCUMENT_KIND_INVALID: not a settable kind, or the pricing workbook for
// a file that is not .xlsx; 409 DOCUMENT_BEING_READ: a requirement extraction
// is reading it; 409 PRICING_CHECK_RUNNING: a pricing check is running and
// the change is to or from a pricing workbook; 404.
//
// A change away from a kind that is read for requirements marks the
// document's requirements (RequirementResponse.source_mark_reason) and
// readiness blocks on them until each is confirmed, edited or set aside. A
// change away from a pricing workbook clears its unit, and its sheets and
// findings stop counting until the kind comes back. The Documents page calls
// it ("Say what it is").
export const DOCUMENT_KIND_INVALID = "DOCUMENT_KIND_INVALID";
export const DOCUMENT_BEING_READ = "DOCUMENT_BEING_READ";
export const PRICING_CHECK_RUNNING = "PRICING_CHECK_RUNNING";

export function setDocumentKind(
  documentId: string,
  kind: BidDocumentKind,
): Promise<DocumentResponse> {
  return apiFetch<DocumentResponse>(`/documents/${documentId}`, {
    method: "PATCH",
    body: { doc_type: kind },
  });
}

// PR 57b: refused with 409 DOCUMENT_SUPERSEDED for a version that has been
// replaced, and 409 DOCUMENT_BEING_READ while a requirement extraction is
// reading it.
export function reprocessDocument(documentId: string): Promise<DocumentResponse> {
  return apiFetch<DocumentResponse>(`/documents/${documentId}/reprocess`, { method: "POST" });
}

// PR 57b: the refusals of replace and remove, each an ApiError with nothing
// stored. DOCUMENT_SUPERSEDED: the document has been replaced; only the
// current version (details.current_document_id) is replaced, removed,
// processed again or given a kind or a unit. DOCUMENT_DUPLICATE: these bytes
// are already another document of the bid (details.document_id).
// DOCUMENT_IN_USE: the bid rests on what was read from the document
// (details.used_by counts each kind of pointer); replace it instead.
// PRICING_FINDING_SUPERSEDED: resolving a finding on a replaced workbook.
export const DOCUMENT_SUPERSEDED = "DOCUMENT_SUPERSEDED";
export const DOCUMENT_DUPLICATE = "DOCUMENT_DUPLICATE";
export const DOCUMENT_IN_USE = "DOCUMENT_IN_USE";
export const PRICING_FINDING_SUPERSEDED = "PRICING_FINDING_SUPERSEDED";
// PR 61: a kind change, replace or remove while the bid's submission pack is
// being built (queued or running). The build lists the bid's files and then
// copies them; try again when its operation has finished.
export const SUBMISSION_PACK_BUILDING = "SUBMISSION_PACK_BUILDING";

// PR 61: the bid's submission pack, for the bid manager and the admin only
// (any other role gets 403, which the Readiness page reads as "hide the
// block"). requestSubmissionPack answers 202 with the build's operation
// (kind "submission_pack"), the active one when a build is already queued or
// running. getSubmissionPack is null before the first build.
// fetchSubmissionPackFile is the zip as a Blob under TenderOS's own name;
// 404 SUBMISSION_PACK_NOT_FOUND with no pack. Each download is recorded.
export const SUBMISSION_PACK_NOT_FOUND = "SUBMISSION_PACK_NOT_FOUND";
// PR 61: a submission item matched (PATCH /submission-items/{id}) to a
// document that is not a current document of the item's own bid.
export const SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID = "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID";

export type SubmissionPackState =
  "signed_off" | "changed_since_sign_off" | "sign_off_unrecorded" | "not_signed_off";

export interface SubmissionPackResponse {
  built_at: string;
  built_by_name: string | null;
  file_size_bytes: number;
  sha256: string;
  state: SubmissionPackState;
  changed_files: string[];
  sign_off: {
    gate_id: string;
    decided_by_name: string | null;
    decided_at: string | null;
    waived: boolean;
  } | null;
  entries: { path: string; bytes: number; sha256: string }[];
  // False when a pack built now would differ from this one.
  up_to_date: boolean;
}

export function requestSubmissionPack(tenderId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/tenders/${tenderId}/submission-pack`, { method: "POST" });
}

export function getSubmissionPack(tenderId: string): Promise<SubmissionPackResponse | null> {
  return apiFetch<SubmissionPackResponse | null>(`/tenders/${tenderId}/submission-pack`);
}

export async function fetchSubmissionPackFile(tenderId: string): Promise<DocumentFile> {
  const response = await sendRaw(
    `/tenders/${tenderId}/submission-pack/file`,
    "GET",
    {},
    undefined,
    true,
  );
  if (!response.ok) return handleResponse<DocumentFile>(response);
  return {
    filename: filenameFromDisposition(response.headers.get("Content-Disposition")),
    viewable: false,
    blob: new Blob([await response.arrayBuffer()], { type: SAVED_TYPE }),
  };
}

// PR 57b: a newer version of a bid's document. The roles that upload may
// call it. The file is checked as an upload is, and the new version is
// parsed like one (202). The same bytes as the document's own, or a retry of
// a replacement already made, answer 200 with nothing written, so no
// Idempotency-Key. `kind` gives the new version another kind; without it the
// version keeps the document's kind. A kind not everyone can open closes the
// older versions too, and may be one the caller cannot open: 403 is about the
// document as it is now. Requirements read from the old version are marked
// "replaced" until the next run finds them again or a person confirms, edits
// or sets them aside. Refused: 403 DOCUMENT_RESTRICTED, 404, 409
// DOCUMENT_SUPERSEDED, DOCUMENT_DUPLICATE, DOCUMENT_BEING_READ,
// PRICING_CHECK_RUNNING, 413, 415, 422 DOCUMENT_KIND_INVALID. The Bid page
// replaces a file through replaceDocumentWithProgress below.
export function replaceDocument(
  documentId: string,
  file: File,
  kind?: BidDocumentKind,
): Promise<DocumentResponse> {
  return apiUpload<DocumentResponse>(
    `/documents/${documentId}/replacement`,
    file,
    kind === undefined ? undefined : { kind },
  );
}

// The same route, for the tab's upload store (uploads/uploadStore.ts): with
// how many bytes have gone, a stop, and whether anything was written.
// `existed` is the 200 the api gives the document's own bytes, or a
// replacement already made, whatever `kind` was sent; a new version is 202.
export async function replaceDocumentWithProgress(
  documentId: string,
  file: File,
  sending: FileSending,
  kind?: BidDocumentKind,
): Promise<{ document: DocumentResponse; existed: boolean }> {
  const response = await sendFile(
    `/documents/${documentId}/replacement`,
    file,
    kind === undefined ? undefined : { kind },
    sending,
  );
  const document = await handleResponse<DocumentResponse>(response);
  return { document, existed: response.status === 200 };
}

// PR 57b: removes a bid's current document while nothing on the bid rests on
// it (204). Removing a replacement makes the version it replaced current
// again. A repeat is 404, so no Idempotency-Key. Refused: 403
// DOCUMENT_RESTRICTED, 404, 409 DOCUMENT_IN_USE, DOCUMENT_SUPERSEDED,
// DOCUMENT_DUPLICATE, DOCUMENT_BEING_READ, PRICING_CHECK_RUNNING. The Bid
// page calls it for a file that could not be read, the Documents page for any.
export function removeDocument(documentId: string): Promise<void> {
  return apiFetch<void>(`/documents/${documentId}`, { method: "DELETE" });
}

// ----------------------------------------------------------------------
// G3. Workflow - mirrors apps/api/src/tenderos_api/schemas/workflow.py
// ----------------------------------------------------------------------

export interface WorkflowRunResponse {
  id: string;
  tender_id: string;
  langgraph_thread_id: string;
  status: string;
  plan_version: number;
  prompt_bundle_version: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  // Plan item 19: why a failed run failed; null for any other run.
  error_code?: "WORKER_LOST" | "DISPATCH_FAILED" | "JOB_TIMEOUT" | null;
  // PR 51: where the run is, or ended; its automatic revision passes and the
  // limit it started with. Optional: a replayed body may predate them.
  step?: RunStep | null;
  revision_count?: number;
  max_revisions?: number | null;
  // PR 59: reviews sent back so far, and the run's limit. Optional: a
  // replayed body may predate them.
  send_back_count?: number;
  max_send_backs?: number | null;
}

export interface WorkflowTaskResponse {
  id: string;
  workflow_run_id: string;
  task_key: string;
  task_type: string;
  assigned_agent: string;
  status: string;
  priority: number;
  attempt_count: number;
  max_attempts: number;
  error_code: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  // Plan item 123a: a failed task whose scheduled retry is waiting
  // (retrying), when it is due, and whether the failure was the AI
  // provider's. Optional: a cached or older response may lack them.
  retry_due_at?: string | null;
  retrying?: boolean;
  waiting_on_provider?: boolean;
  // PR 51: requirement extraction's batches answered out of batches to
  // answer (never going down); null for every other task.
  progress_done?: number | null;
  progress_total?: number | null;
}

export function createWorkflowRun(
  tenderId: string,
  idempotencyKey: string,
): Promise<WorkflowRunResponse> {
  return apiFetch<WorkflowRunResponse>(`/tenders/${tenderId}/workflow-runs`, {
    method: "POST",
    idempotencyKey,
  });
}

// Newest-first (the repository's own ordering) - a tender can have
// several runs; picking which one counts as "the" active one is the
// caller's decision, not this function's.
export function listWorkflowRuns(tenderId: string): Promise<WorkflowRunResponse[]> {
  return apiFetch<WorkflowRunResponse[]>(`/tenders/${tenderId}/workflow-runs`);
}

export function getWorkflowRun(runId: string): Promise<WorkflowRunResponse> {
  return apiFetch<WorkflowRunResponse>(`/workflow-runs/${runId}`);
}

// Plan item 72: I6's cancel (routes/workflow.py, cancel_workflow_run). The
// server takes no Idempotency-Key here: cancelling a run that has already
// ended is a no-op that answers with the run as it is, so a repeat is safe.
// Allowed for bid manager, approver and admin (rbac.py); others get 403.
export function cancelWorkflowRun(runId: string): Promise<WorkflowRunResponse> {
  return apiFetch<WorkflowRunResponse>(`/workflow-runs/${runId}/cancel`, { method: "POST" });
}

export function listWorkflowTasks(runId: string): Promise<WorkflowTaskResponse[]> {
  return apiFetch<WorkflowTaskResponse[]>(`/workflow-runs/${runId}/tasks`);
}

// B15: not in Part G's locked route list (same precedent as getEmployee
// above) - mints the short-lived, single-use ticket useEventStream.ts uses
// in place of the real access JWT, which used to ride in the SSE URL's own
// query string for its full 15-minute life (KNOWN_LIMITATIONS.md).
export interface SSETicketResponse {
  ticket: string;
  expires_in_seconds: number;
}

export function mintWorkflowEventsTicket(runId: string): Promise<SSETicketResponse> {
  return apiFetch<SSETicketResponse>(`/workflow-runs/${runId}/events/ticket`, { method: "POST" });
}

// ----------------------------------------------------------------------
// G4. Gates - mirrors apps/api/src/tenderos_api/schemas/gates.py's
// discriminated union exactly, gate_type by gate_type. TypeScript narrows
// `gate.summary`'s fields from a `switch`/`if` on `gate.gate_type` the
// same way Pydantic narrows on the backend - the two are meant to be read
// side by side, not just kept "compatible."
// ----------------------------------------------------------------------

export interface GateTargetRef {
  target_type: string;
  target_id: string;
}

interface GateResponseBase {
  gate_id: string;
  workflow_run_id: string;
  status: string;
  targets: GateTargetRef[];
  allowed_decisions: string[];
  decision_payload: Record<string, unknown> | null;
  // "pricing": the decision has a note this caller may not read, and the
  // payload's notes is null (gates/privateNote.ts has the words). Null with
  // no note, and when the note is there. Optional, as the fields below.
  note_restricted_to?: "pricing" | null;
  decided_by: string | null;
  // PR 49 (decision 0145). Optional: a decision's replay answers with the
  // body stored when it was decided, which before PR 49 had none of these.
  // decided_by_name: the decider's current display name; null when no
  // person decided. decided_by_role: their role when they decided; null when
  // no person decided, and for a gate decided before PR 49 (role not
  // recorded). deciders: every member who may decide this gate type.
  // can_decide: the gate is pending and the caller's role may decide it.
  decided_by_name?: string | null;
  decided_by_role?: string | null;
  deciders?: GateDecider[];
  can_decide?: boolean;
  requested_at: string;
  decided_at: string | null;
  // PR 59: a review reopened by a send-back names the gate sent back and its
  // send-back number; both null on a first opening. Optional: a replayed
  // body may predate them.
  reopened_from_gate_id?: string | null;
  send_back_number?: number | null;
}

export interface GateDecider {
  user_id: string;
  display_name: string;
  role: string;
}

// Plan item 73, decision 3: `summary` is the snapshot taken when the gate
// opened; `live_summary` is the same counts as they are now, sent for a
// pending gate only (null once decided; never for final_readiness, whose
// live counts are the Readiness page's own report). Both come from the
// backend's gate_summary_service.
// unverified_mandatory_count is the total of the two counts after it (plan
// item 59, Q5), which are absent from a snapshot taken before they existed.
export interface RequirementReviewSummary {
  requirement_count: number;
  mandatory_count: number;
  unverified_mandatory_count: number;
  submission_item_count: number;
  clarification_count: number;
  mandatory_not_verified_yet_count?: number | null;
  mandatory_verification_failed_count?: number | null;
  // The requirements that need a person's look (RequirementResponse.needs_look
  // is set). It goes down as they are looked at, which the counts above do
  // not. Absent or null on a snapshot stored before it existed.
  needs_look_count?: number | null;
}

export interface RequirementReviewGateResponse extends GateResponseBase {
  gate_type: "requirement_review";
  summary: RequirementReviewSummary;
  live_summary?: RequirementReviewSummary | null;
}

export interface ComplianceReviewSummary {
  compliance_entry_count: number;
  pending_count: number;
  high_risk_count: number;
  // PR 51: every entry by status, for the tally ("34 met, 2 partly met").
  // Absent on a review opened before PR 51.
  status_counts?: Record<string, number> | null;
  // The answers that need a person (ComplianceResponse.needs_look is set). It
  // goes down as they are approved, which the statuses do not. Absent on a
  // snapshot stored before it existed.
  needs_judgement_count?: number | null;
  // The three below are absent or null on a snapshot stored before they
  // existed. Those of the answers above that are met: opened again, or given
  // for older words. status_counts' met less these are the met ones that need
  // nobody.
  met_needs_judgement_count?: number | null;
  // Requirements with no answer yet: nobody can judge those.
  not_checked_count?: number | null;
  // Requirements whose answer, or missing answer, blocks the sign-off. One of
  // them can need nobody: a met answer whose certificate has run out.
  blocking_count?: number | null;
}

// The counts as they are now, with one that is the signed-in person's own.
export interface LiveComplianceReviewSummary extends ComplianceReviewSummary {
  // Of needs_judgement_count, those they may not read, and so cannot answer
  // (ComplianceResponse.answer_closed or latest_closed).
  closed_needs_judgement_count: number;
}

export interface ComplianceReviewGateResponse extends GateResponseBase {
  gate_type: "compliance_review";
  summary: ComplianceReviewSummary;
  live_summary?: LiveComplianceReviewSummary | null;
}

// candidate_count and unselected_count count (role, candidate) matches;
// unselected_role_count counts roles with no pick (plan item 73), absent
// from a snapshot taken before it existed. archived_selected_count counts
// selections whose employee is now archived (plan item 86), absent from
// older snapshots the same way.
export interface ResourceSelectionSummary {
  role_count: number;
  candidate_count: number;
  unselected_count: number;
  unselected_role_count?: number | null;
  archived_selected_count?: number | null;
}

export interface ResourceSelectionGateResponse extends GateResponseBase {
  gate_type: "resource_selection";
  summary: ResourceSelectionSummary;
  live_summary?: ResourceSelectionSummary | null;
}

export interface CommercialApprovalSummary {
  finding_count: number;
  pending_count: number;
  critical_count: number;
}

export interface CommercialApprovalGateResponse extends GateResponseBase {
  gate_type: "commercial_approval";
  summary: CommercialApprovalSummary;
  live_summary?: CommercialApprovalSummary | null;
}

export interface FindingResolutionSummary {
  open_finding_count: number;
  critical_count: number;
}

// PR 60: a proposal section a redraft kept as it was, because a person
// edited or approved it (schemas/gates.py, KeptSection).
export interface KeptSection {
  section_id: string;
  title: string;
  reason: "edited" | "approved";
}

export interface FindingResolutionGateResponse extends GateResponseBase {
  gate_type: "finding_resolution";
  summary: FindingResolutionSummary;
  live_summary?: FindingResolutionSummary | null;
  // PR 60: on a reopened Final check, the sections its redraft kept.
  kept_sections?: KeptSection[] | null;
}

// Plan item 73: the cost-budget gate (schemas/gates.py, CostBudgetSummary),
// missing from this union until it got a screen.
export interface CostBudgetSummary {
  accumulated_cost_usd: number;
  budget_usd: number;
  overage_usd: number;
}

export interface CostBudgetGateResponse extends GateResponseBase {
  gate_type: "cost_budget";
  summary: CostBudgetSummary;
  live_summary?: CostBudgetSummary | null;
}

// One readiness blocker, as the readiness routes and the final gate's
// summary serve it (schemas/readiness.py). PR 55 (decision 0151): the server
// writes the words. `title` and `message` hold no raw id, code or status
// name, and a screen shows them as they are; it builds no sentence from
// `facts`. `decided_line` and `added_line` are whole lines, in IST ("Decided
// by Asha Rao on 3 Dec 2026, 14:05 IST."). `facts` (codes, flags, numbers,
// ids) and `labels` (a requirement's code, a file's name) are for links and
// filters. `stored_wording` true: a report stored before PR 55, whose
// `message` is the sentence stored then.
//
// Every field added in PR 55 is always sent; they are optional here only so
// existing test fixtures need no change (as `citations` is).
export interface ReadinessBlocker {
  category: string;
  target_type: string;
  target_id: string | null;
  message: string;
  reason?: string | null;
  title?: string;
  facts?: Record<string, unknown>;
  labels?: Record<string, unknown>;
  // What was done: "decided", "approved", "changed_wording", "selected",
  // "deselected", "marked_missing", or "analysed" when the answer is
  // TenderOS's own (then decided_by is null).
  decision_kind?: string | null;
  decided_by?: string | null;
  decided_by_name?: string | null;
  decided_at?: string | null;
  decided_line?: string | null;
  // Who added the file a document blocker is about. Not a decision.
  added_by?: string | null;
  added_by_name?: string | null;
  added_at?: string | null;
  added_line?: string | null;
  stored_wording?: boolean;
  // PR 63: false for a blocker the sign-off's waiver cannot pass (today
  // claims_not_regrounded; the server's readiness_blockers.NOT_WAIVABLE).
  // Absent reads as true: a summary stored before PR 63 has none.
  waivable?: boolean;
}

// PR 63: the readiness blocker for claims that could not be grounded again
// after a compliance answer changed. Its remedy is Check again, on the
// Readiness page.
export const CLAIMS_NOT_REGROUNDED = "claims_not_regrounded";

// PR 63: the sign-off refused while the bid's claims are being grounded again
// (409 CLAIMS_REGROUNDING), and an approval refused because a blocker cannot
// be waived (409 READINESS_NOT_WAIVABLE, details.blockers the categories).
export const CLAIMS_REGROUNDING = "CLAIMS_REGROUNDING";
export const READINESS_NOT_WAIVABLE = "READINESS_NOT_WAIVABLE";

// PR 63: Check again (POST /tenders/{id}/claim-regrounding), for the bid
// manager and the admin (403 otherwise). Answers 202 with the
// claim_regrounding operation, the active one when one is queued or running.
export function requestClaimRegrounding(tenderId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/tenders/${tenderId}/claim-regrounding`, {
    method: "POST",
  });
}

export interface FinalReadinessGateResponse extends GateResponseBase {
  gate_type: "final_readiness";
  summary: {
    ready: boolean;
    blockers: ReadinessBlocker[];
    counts: Record<string, number> | null;
    degraded_stages: string[];
  };
  // PR 60: the steps Request changes may send the bid back to, in run
  // order, while it is offered; empty otherwise.
  send_back_steps?: SignOffStep[];
  // PR 60: on a sign-off reopened by a redo, the sections its drafting kept.
  kept_sections?: KeptSection[] | null;
}

// PR 60: the steps a sign-off's Request changes can send the bid back to
// (orchestration/gates.py, SIGN_OFF_STEPS).
export type SignOffStep = "requirements" | "compliance" | "team" | "pricing" | "proposal";

export type GateResponse =
  | RequirementReviewGateResponse
  | ComplianceReviewGateResponse
  | ResourceSelectionGateResponse
  | CommercialApprovalGateResponse
  | FindingResolutionGateResponse
  | CostBudgetGateResponse
  | FinalReadinessGateResponse;

// Every gate type, as the union names it: gates/gateScreens.ts is keyed by
// this, so a gate type with no screen fails `tsc -b` (plan item 73).
export type GateType = GateResponse["gate_type"];

export interface GateDecisionRequest {
  decision: "approve" | "reject" | "request_changes";
  notes?: string | null;
  waive?: boolean;
  // PR 60: required on the sign-off's Request changes, refused elsewhere.
  send_back_to?: SignOffStep | null;
}

export function listGates(runId: string): Promise<GateResponse[]> {
  return apiFetch<GateResponse[]>(`/workflow-runs/${runId}/gates`);
}

export function getGate(gateId: string): Promise<GateResponse> {
  return apiFetch<GateResponse>(`/gates/${gateId}`);
}

export function decideGate(
  gateId: string,
  body: GateDecisionRequest,
  idempotencyKey: string,
): Promise<GateResponse> {
  return apiFetch<GateResponse>(`/gates/${gateId}/decision`, {
    method: "POST",
    body,
    idempotencyKey,
  });
}

// ----------------------------------------------------------------------
// G5. Requirements - mirrors apps/api/src/tenderos_api/schemas/
// requirements.py. The Requirements page (routes/Requirements.tsx) uses all of
// them. tests/unit/test_requirement_client_types.py holds what a split and a
// join send to the api's own schemas.
// ----------------------------------------------------------------------

// PR 53 (decision 0149): where a piece of document text came from. Mirrors
// apps/api/src/tenderos_api/schemas/sources.py. One set of field names for a
// requirement's citations, a role's source and the evidence on both traces.
// Location by format: a PDF has page_num (and page_count, for "Page 67 of
// 240"), an Excel file sheet_name, a Word file heading_path (outermost
// first, no page). At most one of page_num and sheet_name is set.
// Need-to-know: text this caller may not read is null with text_withheld
// true, and text_restricted_to says who can read it, so a screen writes its
// sentence without working the rule out from document_kind. A money paper's
// headings and sheet names are its own words, so they are left out with its
// text: heading_path is empty and sheet_name null. Its page_num stays.
export type TextRestrictedTo = "pricing" | "money_papers" | "personal_details" | "nobody";

export interface SourceLocation {
  chunk_id: string;
  document_id: string;
  document_filename: string;
  document_kind: string;
  page_num: number | null;
  page_count: number | null;
  sheet_name: string | null;
  heading_path: string[];
  text_withheld: boolean;
  text_restricted_to: TextRestrictedTo | null;
  // PR 57b: the chunk is no longer in its file as the file now reads (a
  // re-parse did not produce it again), and the chunk's document has been
  // replaced by a newer version. Served either way, as what was read.
  // Optional: an answer cached before PR 57b lacks them.
  no_longer_in_file?: boolean;
  document_superseded?: boolean;
}

// The place and the chunk's text. text is null exactly when text_withheld
// is true. contact_details_masked: a resume's text is served to every role,
// with contact details replaced by "[contact hidden]" for a role that does
// not read personal details.
export interface SourceCitation extends SourceLocation {
  contact_details_masked: boolean;
  text: string | null;
}

export interface PastProjectFacts {
  client_name: string | null;
  start_date: string | null;
  end_date: string | null;
}

// PR 57b: why a requirement is marked for a person's look, also its
// readiness blocker's reason. not_a_source: its document is of a kind
// requirements are not taken from. replaced: its document has been replaced
// by a newer version. text_gone: its text is no longer in the file as the
// file now reads.
export type SourceMarkReason = "not_a_source" | "replaced" | "text_gone";

// Why a requirement needs a person's look. The api decides it, in one place
// (domain/requirement_look.py), so a screen never works it out from the other
// fields. tests/unit/test_requirement_client_types.py holds both lists to the
// api's.
export type RequirementNeedsLook =
  // What it was read from has changed since.
  | "source_changed"
  // Mandatory, and not checked against its page yet.
  | "not_checked"
  // Mandatory, the check failed, and which part of it is not known.
  | "did_not_match"
  // Mandatory, and its page does not say it.
  | "not_on_page"
  // Mandatory, and its page says it but not that it is a must.
  | "not_mandatory_on_page";

export type RequirementReviewKind =
  "confirmed" | "changed" | "joined" | "split" | "set_aside" | "brought_back";

// The last thing a person did to a requirement.
export interface RequirementLastReview {
  what: RequirementReviewKind;
  user_id: string;
  // Null when that person no longer has an account.
  display_name: string | null;
  at: string;
}

export interface RequirementResponse {
  id: string;
  tender_id: string;
  display_code: string;
  requirement_text: string;
  category: string;
  mandatory: boolean;
  source_chunk_id: string;
  // PR 53: each chunk the requirement was found in, the primary citation
  // first: its file and place, with no text (the list). Always sent;
  // optional only so existing test fixtures need no change.
  citations?: SourceLocation[];
  confidence: number | null;
  verified: boolean;
  // Plan item 59, Q5 (PR 21): when the last verdict was written. With
  // verified false, null is "not verified yet" and a time is "verification
  // failed".
  verification_checked_at: string | null;
  // The last check's two answers: whether its page says it, and whether the
  // page says it is a must. Both null when it was not checked, and when it was
  // checked before the answers were kept. These four are always sent; optional
  // only so existing test fixtures need no change.
  supported_by_source?: boolean | null;
  mandatory_language_supported?: boolean | null;
  // Null when it needs none.
  needs_look?: RequirementNeedsLook | null;
  // Null when nobody has looked at it, and on the later parts of a split.
  last_review?: RequirementLastReview | null;
  human_reviewed: boolean;
  rejected_at: string | null;
  // PR 55: whether a compliance entry exists for it. False for a requirement
  // set aside before compliance ran and then restored: it is in no compliance
  // list until a new run checks it. Always sent; optional only so existing
  // test fixtures need no change.
  compliance_checked?: boolean;
  // PR 57: set while the requirement needs a person's look because of where
  // it was read from. PR 57b: one of three reasons (SourceMarkReason). Both
  // null otherwise, and always null for a requirement that is set aside. A
  // confirm, an edit or a set aside clears it; readiness blocks on the bid
  // until none is left, with the reason as its blocker's reason. Always
  // sent; optional only so existing test fixtures need no change.
  source_marked_at?: string | null;
  source_mark_reason?: SourceMarkReason | null;
  created_at: string;
  updated_at: string;
}

// PR 55: "restore" brings back a requirement that was set aside ("reject").
// Both ignore field edits sent with them. A request that changes nothing and
// carries no note writes nothing, and answers with the requirement as it is.
export interface PatchRequirementRequest {
  requirement_text?: string | null;
  category?: string | null;
  mandatory?: boolean | null;
  action?: "confirm" | "reject" | "restore" | null;
  notes?: string | null;
}

// The live ones. The Requirements page asks for those set aside as well
// (rejected_at is set on each); to every other page they are not on the bid.
export function listRequirements(
  tenderId: string,
  { includeSetAside = false }: { includeSetAside?: boolean } = {},
): Promise<RequirementResponse[]> {
  const query = includeSetAside ? "?include_set_aside=true" : "";
  return apiFetch<RequirementResponse[]>(`/tenders/${tenderId}/requirements${query}`);
}

// What the tender asks to be sent with the bid: each paper it names, found by
// the run (schemas/requirements.py, SubmissionItemResponse). The list is in the
// order the tender asks for them. `location` is where it asks, null when that
// place is gone. A person cannot add an item.
// tests/unit/test_document_client_types.py holds the statuses to the api's.
export type SubmissionItemStatus = "missing" | "present" | "needs_review" | "not_applicable";

export interface SubmissionItemResponse {
  id: string;
  tender_id: string;
  name: string;
  mandatory: boolean;
  status: SubmissionItemStatus;
  source_chunk_id: string | null;
  matched_document_id: string | null;
  location: SourceLocation | null;
}

// One answer, in full. With "present" the file is always sent, null for a paper
// that goes in on paper: left out, the api would keep the file it had. The
// other two hold no file, and one sent with them is a 422. (The api also takes
// "needs_review", which only a replaced file sets here.)
export type SubmissionItemAnswer =
  | { status: "present"; matched_document_id: string | null }
  | { status: "missing" | "not_applicable" };

export function listSubmissionItems(tenderId: string): Promise<SubmissionItemResponse[]> {
  return apiFetch<SubmissionItemResponse[]>(`/tenders/${tenderId}/submission-items`);
}

// For the roles that review requirements. The same answer again changes
// nothing, so no Idempotency-Key. Refused with 422
// SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID when the file has been replaced or
// removed. Two people answering: the last one stands.
export function answerSubmissionItem(
  itemId: string,
  answer: SubmissionItemAnswer,
): Promise<SubmissionItemResponse> {
  return apiFetch<SubmissionItemResponse>(`/submission-items/${itemId}`, {
    method: "PATCH",
    body: answer,
  });
}

// PR 53: one requirement, as the single read and the writes answer: each
// citation with its text, as the caller's role may read it.
export interface RequirementDetailResponse extends RequirementResponse {
  citations?: SourceCitation[];
  // Why the last check said what it said, in the model's own sentence. It may
  // quote the page, so it is null for a role that does not read that page as
  // written, and it is never in the list.
  check_reasoning?: string | null;
}

export function getRequirement(requirementId: string): Promise<RequirementDetailResponse> {
  return apiFetch<RequirementDetailResponse>(`/requirements/${requirementId}`);
}

export function patchRequirement(
  requirementId: string,
  body: PatchRequirementRequest,
): Promise<RequirementDetailResponse> {
  return apiFetch<RequirementDetailResponse>(`/requirements/${requirementId}`, {
    method: "PATCH",
    body,
  });
}

// Check one requirement against its page again. Answers 202 with a
// requirement_check operation whose target_id is the requirement; follow it
// with getOperation or its event stream, then re-read the requirement. A
// second request while the requirement's check is queued or running answers
// with that same operation.
//
// Refused with an ApiError and nothing stored: 404; 409
// REQUIREMENT_SET_ASIDE; 409 BID_CLOSED; 409 COST_CHECK_PENDING; 429
// MANUAL_ANALYSIS_LIMIT_REACHED (the constants beside checkCompliance). The
// operation itself can end "failed" with REQUIREMENT_GONE,
// REQUIREMENT_TEXT_CHANGED or REQUIREMENT_SOURCE_CHANGED (the operations
// section).
export function verifyRequirement(
  requirementId: string,
  idempotencyKey: string,
): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/requirements/${requirementId}/verify`, {
    method: "POST",
    idempotencyKey,
  });
}

// PR 55: a split's request. `expected_text` is required: the requirement's
// wording as the person saw it, sent back unchanged. The server compares it
// with the stored wording, exactly, and refuses with 409
// REQUIREMENT_TEXT_CHANGED when they differ (a second click of the same
// split, or an edit in between), writing nothing.
export interface SplitRequirementItem {
  requirement_text: string;
  category?: string | null;
  mandatory?: boolean | null;
}

export interface SplitRequirementRequest {
  expected_text: string;
  // At least two.
  new_items: SplitRequirementItem[];
}

// The code of a split's 409 when the wording changed since it was read.
// PR 56: also a compliance check's or a requirement check's error_code when
// the wording changed while it ran (OperationResponse.error_code); see the
// operations section.
export const REQUIREMENT_TEXT_CHANGED = "REQUIREMENT_TEXT_CHANGED";

// Answers with every part, the first being the original under its new words.
// No idempotency key: the answer carries citation text by role, and a stored
// answer must not be replayed to another role (PR 53).
export function splitRequirement(
  requirementId: string,
  body: SplitRequirementRequest,
): Promise<RequirementDetailResponse[]> {
  return apiFetch<RequirementDetailResponse[]>(`/requirements/${requirementId}/split`, {
    method: "POST",
    body,
  });
}

// Joins two or more into the first, which keeps its code and gets the others'
// pages. The others are deleted, and nothing brings them back. The api does not
// compare the wording, so whoever joins reads them again first
// (requirements/joinRequirements.ts).
export interface MergeRequirementsRequest {
  // At least two, each once.
  requirement_ids: string[];
  merged_text: string;
  category: string;
  mandatory: boolean;
}

// A split's or a join's 409 when one of them is set aside. `details` names
// their codes.
export const REQUIREMENT_REJECTED = "REQUIREMENT_REJECTED";
// A join's 409 when their compliance answers differ. `details` has a sentence
// for each code.
export const MERGE_COMPLIANCE_CONFLICT = "MERGE_COMPLIANCE_CONFLICT";

// Answers with the first, under its new words. No idempotency key, as a split.
export function mergeRequirements(
  body: MergeRequirementsRequest,
): Promise<RequirementDetailResponse> {
  return apiFetch<RequirementDetailResponse>("/requirements/merge", { method: "POST", body });
}

// ----------------------------------------------------------------------
// G6. Company Knowledge and Talent Onboarding - mirrors
// apps/api/src/tenderos_api/schemas/knowledge.py. Screens 2 (talent
// library), 3 (import batches/review queue), 4 (employee profile detail/
// verification).
// ----------------------------------------------------------------------

export interface KnowledgeItemResponse {
  id: string;
  organization_id: string;
  item_type: string;
  title: string;
  status: string;
  valid_from: string | null;
  valid_until: string | null;
  source_document_id: string | null;
  source_chunk_id: string | null;
  created_at: string;
  updated_at: string;
  // PR 47: true when the source is a resume the caller may not see; both
  // source ids are then null. Always sent; optional only so existing test
  // fixtures need no change.
  personal_details_hidden?: boolean;
}

export interface EmployeeResponse {
  knowledge_item_id: string;
  organization_id: string;
  employee_code: string | null;
  name: string;
  email: string | null;
  current_title: string | null;
  years_experience: number | null;
  professional_location: string | null;
  availability_status: string;
  availability_as_of: string | null;
  eligible_for_bid: boolean;
  profile_review_status: string;
  profile_last_verified_at: string | null;
  profile_verified_by: string | null;
  // PR 49: the verifier's display name.
  profile_verified_by_name?: string | null;
  resume_document_id: string | null;
  // Plan item 128: the resumes whose projects were not linked to this
  // employee. Sent by the routes that answer with one employee; null on the
  // bid-eligible list.
  project_link_failures?: ProjectLinkFailure[] | null;
  // PR 47: true when email, professional_location and resume_document_id
  // were hidden from the caller's role (null here means hidden, not "not on
  // file"). Always sent; optional only so existing test fixtures need no
  // change.
  personal_details_hidden?: boolean;
}

// Plan item 128: one resume whose projects were not linked. `source_ref` is
// the import item's (sourceRefLabel shows its file name); `retryable` is
// false for an archived employee, whom the retry refuses.
export interface ProjectLinkFailure {
  import_item_id: string;
  source_ref: string;
  error_code: string | null;
  reason: string | null;
  retryable: boolean;
}

export interface ImportBatchResponse {
  id: string;
  organization_id: string;
  import_type: string;
  source_document_id: string | null;
  status: string;
  total_items: number;
  completed_items: number;
  failed_items: number;
  created_at: string;
}

export interface ImportItemResponse {
  id: string;
  batch_id: string;
  source_ref: string;
  status: string;
  target_knowledge_item_id: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  // Plan item 128: whether this resume's projects were linked to its
  // employee (null for an item that never settled into one), and, once
  // failed, the code and its fixed sentence.
  project_links_status?: "pending" | "linked" | "failed" | null;
  project_links_error_code?: string | null;
  project_links_message?: string | null;
}

// Plan item 80: the employee a resume item names, as the review panel
// shows it. `fingerprint` goes back on Approve; the API refuses it (409
// IMPORT_ITEM_TARGET_CHANGED) once the employee's values differ.
// One profile field as the merge sees it, in the merge's own order
// (knowledge_service.resume_merge_fields): the screen renders these and
// computes nothing.
export interface ImportItemFieldChange {
  field: string;
  on_file: string | number | null;
  from_resume: string | number | null;
  changes: boolean;
  // Plan item 111: the resume's email belongs to another employee, so the
  // merge keeps this one's.
  held_by_other: boolean;
}

export interface ImportItemTarget {
  knowledge_item_id: string;
  name: string;
  email: string | null;
  current_title: string | null;
  professional_location: string | null;
  years_experience: number | null;
  resume_document_id: string | null;
  profile_review_status: string;
  fingerprint: string;
  merged_into_existing: boolean;
  // What approving writes; null when the item's extracted payload is not a
  // valid profile (Reject only; the API answers 409 IMPORT_ITEM_PAYLOAD_INVALID).
  changes: ImportItemFieldChange[] | null;
}

// Plan item 111: one employee a resume item in review matches, with the
// signals it matched on, its own fingerprint (sent back with a pick) and
// what merging into it would change.
export interface ImportItemCandidate {
  knowledge_item_id: string;
  name: string;
  email: string | null;
  current_title: string | null;
  professional_location: string | null;
  years_experience: number | null;
  resume_document_id: string | null;
  profile_review_status: string;
  archived: boolean;
  signals: string[];
  fingerprint: string;
  changes: ImportItemFieldChange[];
}

// The candidates' fingerprint goes back with either decision; strong_match
// means "Import as a new person" is refused (409 IMPORT_ITEM_STRONG_MATCH).
export interface ImportItemCandidates {
  fingerprint: string;
  candidates: ImportItemCandidate[];
  strong_match: boolean;
}

// Plan item 112: one field as an employee-master apply sees it
// (knowledge_service.MasterApplyField), in the apply's order: name,
// employee_code, current_title, status. The screen renders these and
// computes nothing.
export interface MasterApplyField {
  field: string;
  on_file: string | null;
  from_sheet: string | null;
  changes: boolean;
  // The sheet's code belongs to another employee, so it is not written.
  held_by_other: boolean;
}

// The employee a master item names. `fingerprint` goes back on Approve;
// `archived` means approving leaves them archived (nothing restores).
export interface MasterTarget {
  knowledge_item_id: string;
  name: string;
  employee_code: string | null;
  current_title: string | null;
  status: string;
  archived: boolean;
  fingerprint: string;
  // null when the item's payload is not a master row (Reject only).
  changes: MasterApplyField[] | null;
}

export interface MasterCandidate {
  knowledge_item_id: string;
  name: string;
  employee_code: string | null;
  current_title: string | null;
  status: string;
  archived: boolean;
  signals: string[];
  fingerprint: string;
  changes: MasterApplyField[];
}

// strong_match: a code matched, or an employee was made from this same row,
// so "Import as a new person" is refused (409 IMPORT_ITEM_STRONG_MATCH).
export interface MasterCandidates {
  fingerprint: string;
  candidates: MasterCandidate[];
  strong_match: boolean;
}

// Plan item 112: a live employee a certification item can be given to.
export interface CertificateHolder {
  knowledge_item_id: string;
  name: string;
  employee_code: string | null;
  email: string | null;
  current_title: string | null;
  fingerprint: string;
}

export interface ImportItemDetailResponse extends ImportItemResponse {
  extracted_payload: Record<string, unknown>;
  // Set for a resume item that names an employee; null otherwise.
  target_employee: ImportItemTarget | null;
  // Set for a resume item in review whose resume can be read; null otherwise.
  candidates: ImportItemCandidates | null;
  // Plan item 112: set for an employee-master item that names an employee,
  // and for one in review whose row can be read; null otherwise.
  master_target: MasterTarget | null;
  master_candidates: MasterCandidates | null;
}

export interface PatchKnowledgeItemRequest {
  title?: string | null;
  status?: "active" | "expired" | "archived" | "unverified" | null;
}

export interface PatchEmployeeProfileRequest {
  name?: string | null;
  email?: string | null;
  current_title?: string | null;
  professional_location?: string | null;
  years_experience?: number | null;
  availability_status?: "available" | "partially_available" | "unavailable" | "unknown" | null;
  availability_as_of?: string | null;
}

export function uploadEmployeeMaster(orgId: string, file: File): Promise<ImportBatchResponse> {
  return apiUpload<ImportBatchResponse>(
    `/organizations/${orgId}/knowledge/import-batches/employee-master`,
    file,
  );
}

export function uploadCertifications(orgId: string, file: File): Promise<ImportBatchResponse> {
  return apiUpload<ImportBatchResponse>(
    `/organizations/${orgId}/knowledge/import-batches/certifications`,
    file,
  );
}

export function uploadResumes(orgId: string, files: File[]): Promise<ImportBatchResponse> {
  return apiUploadMultiple<ImportBatchResponse>(
    `/organizations/${orgId}/knowledge/import-batches/resumes`,
    files,
  );
}

// 202, no body (route returns None - extraction hasn't run yet, poll
// listOrganizationKnowledge for the result).
// Plan item 78: answers 202 with the capability statement's import batch
// (it had no body), which the talent library follows until it finishes.
export function uploadKnowledgeDocument(orgId: string, file: File): Promise<ImportBatchResponse> {
  return apiUpload<ImportBatchResponse>(`/organizations/${orgId}/knowledge/documents`, file);
}

export function listImportBatches(orgId: string): Promise<ImportBatchResponse[]> {
  return apiFetch<ImportBatchResponse[]>(`/organizations/${orgId}/knowledge/import-batches`);
}

export function getImportBatch(batchId: string): Promise<ImportBatchResponse> {
  return apiFetch<ImportBatchResponse>(`/knowledge/import-batches/${batchId}`);
}

export function listImportItems(batchId: string): Promise<ImportItemDetailResponse[]> {
  return apiFetch<ImportItemDetailResponse[]>(`/knowledge/import-batches/${batchId}/items`);
}

// Plan item 80: a resume merge sends the fingerprint of the employee values
// the reviewer was shown (target_employee.fingerprint); other items send
// none.
// Plan item 111: a pick names the candidate and sends the candidate list's
// fingerprint too. Plan item 112: an employee-master item sends its
// master_target's (or a master candidate's) fingerprint; a certification
// item names the chosen holder with the holder's fingerprint and no list.
export function approveImportItem(
  itemId: string,
  targetFingerprint: string | null = null,
  pick: { employeeId: string; candidatesFingerprint?: string } | null = null,
): Promise<ImportItemResponse> {
  const body: Record<string, string | null> = { target_fingerprint: targetFingerprint };
  if (pick !== null) {
    body.target_employee_id = pick.employeeId;
    if (pick.candidatesFingerprint !== undefined) {
      body.candidates_fingerprint = pick.candidatesFingerprint;
    }
  }
  return apiFetch<ImportItemResponse>(`/knowledge/import-items/${itemId}/approve`, {
    method: "POST",
    body,
  });
}

// Plan item 112: the employees a certification batch's items can be given to.
export function listCertificateHolders(batchId: string): Promise<CertificateHolder[]> {
  return apiFetch<CertificateHolder[]>(`/knowledge/import-batches/${batchId}/holders`);
}

// Plan item 111: the resume becomes a new employee (plan item 112: or the
// employee-master row does).
export function importItemAsNewEmployee(
  itemId: string,
  candidatesFingerprint: string,
): Promise<ImportItemResponse> {
  return apiFetch<ImportItemResponse>(`/knowledge/import-items/${itemId}/import-as-new`, {
    method: "POST",
    body: { candidates_fingerprint: candidatesFingerprint },
  });
}

export function rejectImportItem(
  itemId: string,
  reason: string | null,
): Promise<ImportItemResponse> {
  return apiFetch<ImportItemResponse>(`/knowledge/import-items/${itemId}/reject`, {
    method: "POST",
    body: { reason },
  });
}

// Plan item 122: re-queue one failed resume (409 IMPORT_ITEM_NOT_FAILED once
// it is no longer failed, so a second click queues nothing).
export function retryImportItem(itemId: string): Promise<ImportItemResponse> {
  return apiFetch<ImportItemResponse>(`/knowledge/import-items/${itemId}/retry`, {
    method: "POST",
  });
}

// Plan item 128: the WORKED_ON call again, for an imported resume whose
// projects failed to link. 409 PROJECT_LINKS_NOT_FAILED when they did not.
export function retryProjectLinks(itemId: string): Promise<ImportItemResponse> {
  return apiFetch<ImportItemResponse>(`/knowledge/import-items/${itemId}/project-links/retry`, {
    method: "POST",
  });
}

export function listOrganizationKnowledge(
  orgId: string,
  itemType?: string,
): Promise<KnowledgeItemResponse[]> {
  const query = itemType ? `?item_type=${encodeURIComponent(itemType)}` : "";
  return apiFetch<KnowledgeItemResponse[]>(`/organizations/${orgId}/knowledge${query}`);
}

export function listBidEligibleEmployees(orgId: string): Promise<EmployeeResponse[]> {
  return apiFetch<EmployeeResponse[]>(`/organizations/${orgId}/employees`);
}

export function getKnowledgeItem(knowledgeItemId: string): Promise<KnowledgeItemResponse> {
  return apiFetch<KnowledgeItemResponse>(`/knowledge/${knowledgeItemId}`);
}

export function patchKnowledgeItem(
  knowledgeItemId: string,
  body: PatchKnowledgeItemRequest,
): Promise<KnowledgeItemResponse> {
  return apiFetch<KnowledgeItemResponse>(`/knowledge/${knowledgeItemId}`, {
    method: "PATCH",
    body,
  });
}

// B13: added alongside screen 4 - Part G's own G6 list never named this
// route (see KNOWN_LIMITATIONS.md). Every member reads it (view_knowledge),
// with the personal details their role may not see left out.
export function getEmployee(knowledgeItemId: string): Promise<EmployeeResponse> {
  return apiFetch<EmployeeResponse>(`/employees/${knowledgeItemId}`);
}

export function patchEmployeeProfile(
  knowledgeItemId: string,
  body: PatchEmployeeProfileRequest,
): Promise<EmployeeResponse> {
  return apiFetch<EmployeeResponse>(`/employees/${knowledgeItemId}/profile`, {
    method: "PATCH",
    body,
  });
}

export function verifyEmployee(
  knowledgeItemId: string,
  eligibleForBid: boolean,
): Promise<EmployeeResponse> {
  return apiFetch<EmployeeResponse>(`/employees/${knowledgeItemId}/verify`, {
    method: "POST",
    body: { eligible_for_bid: eligibleForBid },
  });
}

export function replaceEmployeeResume(
  knowledgeItemId: string,
  file: File,
): Promise<EmployeeResponse> {
  return apiUpload<EmployeeResponse>(`/employees/${knowledgeItemId}/resume`, file);
}

// ----------------------------------------------------------------------
// G7. Compliance - mirrors apps/api/src/tenderos_api/schemas/compliance.py.
// Screen 9 (Compliance matrix), reuses GateDecisionPanel for the
// compliance_review gate.
// ----------------------------------------------------------------------

// Why a compliance answer needs a person. The api decides it, in one place
// (domain/compliance_look.py), as it does what an answer blocks, so a screen
// never works either out from the other fields. tests/unit/
// test_compliance_client_types.py holds the four lists here to the api's.
export type ComplianceNeedsLook =
  // The requirement's words changed after the answer was given.
  | "wording_changed"
  // A person's answer, and TenderOS has answered differently since.
  | "opened_again"
  // Not met, and nobody has approved it.
  | "not_met";

// What an answer blocks the sign-off with, by the readiness report's own
// names. An answer can need nobody and still block.
export type ComplianceBlock =
  | "unresolved_mandatory_requirement"
  | "mandatory_requirement_not_met"
  | "compliance_decision_predates_edit"
  | "reopened_compliance_decision"
  | "compliant_decision_without_valid_evidence";

// Why TenderOS's own answer is lower than its reason reads.
export type ComplianceLoweredBecause =
  // It cites no proof.
  | "none_cited"
  // None of its proof counts, all for this one reason.
  | "expired"
  | "unverified"
  | "withdrawn"
  // None of its proof counts, for more than one reason.
  | "none_valid"
  // Only part of its proof counts.
  | "only_part_valid";

export type ComplianceDecisionKind =
  "confirmed" | "confirmed_with_others" | "changed" | "took_tenderos_answer";

// The last thing a person did to the answer in effect.
export interface ComplianceLastDecision {
  what: ComplianceDecisionKind;
  user_id: string;
  // Null when that person no longer has an account.
  display_name: string | null;
  at: string;
}

// A company paper that not every member may open, and that one of an entry's
// answers was written after reading. Named to every member, whether or not it
// closes the answer to them. None of the paper's own words is here.
export interface MoneyPaperRead {
  document_id: string;
  name: string;
  kind: string;
  // Read for the answer in effect, and for TenderOS's latest answer.
  in_effect: boolean;
  read_for_latest: boolean;
  // That answer also names it as its proof.
  cited: boolean;
  cited_by_latest: boolean;
}

export interface ComplianceResponse {
  id: string;
  requirement_id: string;
  status: string;
  // Null when answer_closed.
  reasoning_summary: string | null;
  // Plan item 121: the analysis's own last answer, and whose decision
  // status is. A reviewer's decision that is not approved was reopened by a
  // changed analysis answer.
  automated_status: string;
  // Null when latest_closed.
  automated_reasoning_summary: string | null;
  // Null when TenderOS's answer was not lowered, and on one from before the
  // reason was kept.
  automated_lowered_because: ComplianceLoweredBecause | null;
  // What TenderOS's latest answer asks the client, also after a person
  // answered otherwise. Null when it asks nothing, and when question_closed.
  question: string | null;
  // The money papers read for it, the same for every member, and what they
  // close to this one: the answer in effect, TenderOS's latest, and its
  // question. One who may not read the answer in effect may not confirm it, one
  // who may not read the latest may not take it, and a change needs both (403
  // ANSWER_RESTRICTED).
  money_papers: MoneyPaperRead[];
  answer_closed: boolean;
  latest_closed: boolean;
  question_closed: boolean;
  decided_by: "analysis" | "reviewer";
  confidence: number | null;
  human_approved: boolean;
  // Null when it needs nobody.
  needs_look: ComplianceNeedsLook | null;
  // Empty when it blocks nothing.
  blocks: ComplianceBlock[];
  // Null when the answer in effect is TenderOS's and nobody has approved it.
  last_decision: ComplianceLastDecision | null;
  // Plan item 127: when the requirement's words changed after this decision
  // was made; null otherwise. Cleared by an approve or an override.
  requirement_changed_at: string | null;
  // PR 56: whether TenderOS's analysis was made for the requirement's
  // wording as it is now. True on an entry whose wording has not changed
  // since its decision (requirement_changed_at null). On one marked "text
  // changed": true once a check has analysed the new wording (a person still
  // approves or changes the answer), false while the answer is for the old
  // wording. Always sent; optional only so existing test fixtures need no
  // change.
  analysis_for_current_wording?: boolean;
  last_evaluated_at: string;
  // Which answer this is. Everything a person does to it sends this back, so
  // the api can refuse one they have not seen (409 COMPLIANCE_ENTRY_CHANGED,
  // nothing written). The string goes back exactly as it came: it has
  // microseconds, and a Date keeps only thousandths, which never match.
  updated_at: string;
}

// Another status with its reason, or another reason alone. A status that
// changes with no reason, or a blank reason, answers 422
// COMPLIANCE_REASON_REQUIRED; nothing to change, 422
// COMPLIANCE_NOTHING_TO_CHANGE.
export interface PatchComplianceRequest {
  updated_at: string;
  status?: string | null;
  // At most 2,000 characters, not counting spaces around it.
  reasoning_summary?: string | null;
}

export function listCompliance(tenderId: string): Promise<ComplianceResponse[]> {
  return apiFetch<ComplianceResponse[]>(`/tenders/${tenderId}/compliance`);
}

export function patchCompliance(
  complianceId: string,
  body: PatchComplianceRequest,
): Promise<ComplianceResponse> {
  return apiFetch<ComplianceResponse>(`/compliance/${complianceId}`, { method: "PATCH", body });
}

export function getCompliance(complianceId: string): Promise<ComplianceResponse> {
  return apiFetch<ComplianceResponse>(`/compliance/${complianceId}`);
}

// One piece of proof behind an answer: the fields the claim trace serves too
// (schemas/sources.py). It counts when `verified` is true and `validity_status`
// is "valid", as judged when it was asked for.
export type EvidenceTraceResponse = ClaimEvidenceTraceResponse;

export interface ComplianceTraceResponse {
  requirement_id: string;
  requirement_text: string;
  compliance_entry_id: string;
  status: string;
  reasoning_summary: string | null;
  human_approved: boolean;
  // What the answer in effect rests on.
  evidence: EvidenceTraceResponse[];
  automated_status: string;
  automated_reasoning_summary: string | null;
  decided_by: "analysis" | "reviewer";
  // What TenderOS's latest answer cites. The same as `evidence`, unless the
  // answer is a person's and TenderOS has answered since they gave it.
  automated_evidence: EvidenceTraceResponse[];
  // As ComplianceResponse's: which of the two sentences above is null because
  // of a money paper, and the papers.
  money_papers: MoneyPaperRead[];
  answer_closed: boolean;
  latest_closed: boolean;
  // As the answer's own. Another time means that this is the proof of another
  // answer than the one that was read.
  updated_at: string;
}

export function getComplianceTrace(complianceId: string): Promise<ComplianceTraceResponse> {
  return apiFetch<ComplianceTraceResponse>(`/compliance/${complianceId}/trace`);
}

// The request names the answer the screen showed, which is what the person
// approves, by its updated_at. If the entry changed since, the API writes
// nothing and answers 409 COMPLIANCE_ENTRY_CHANGED.
export function approveCompliance(
  complianceId: string,
  shownUpdatedAt: string,
): Promise<ComplianceResponse> {
  return apiFetch<ComplianceResponse>(`/compliance/${complianceId}/approve`, {
    method: "POST",
    body: { updated_at: shownUpdatedAt },
  });
}

// TenderOS's latest answer in place of the one a person gave, with the proof it
// cites. No reason is asked, and it is TenderOS's answer afterwards. The time
// names both answers: a check moves it too. Refused besides with 409
// COMPLIANCE_ANSWER_NOT_OFFERED (answerNotOffered below says why).
export function takeTenderosAnswer(
  complianceId: string,
  shownUpdatedAt: string,
): Promise<ComplianceResponse> {
  return apiFetch<ComplianceResponse>(`/compliance/${complianceId}/take-tenderos-answer`, {
    method: "POST",
    body: { updated_at: shownUpdatedAt },
  });
}

// Why confirming many left one out, the first of these that is true.
export type ComplianceLeftOutBecause =
  // It is not on this bid any more, or its requirement is set aside.
  | "gone"
  // Met, and somebody has said yes to it.
  | "already_confirmed"
  // Another answer than the one the page showed.
  | "changed"
  // Written after reading a paper this person may not open.
  | "proof_is_closed"
  // The three that need a person.
  | "wording_changed"
  | "opened_again"
  | "not_met"
  // Met, and none of its proof counts.
  | "proof_does_not_count";

export interface ConfirmComplianceItem {
  id: string;
  updated_at: string;
}

export interface ConfirmComplianceResponse {
  confirmed: ComplianceResponse[];
  left_out: { id: string; reason: ComplianceLeftOutBecause }[];
}

// The most answers one request confirms.
export const CONFIRM_MAX_ANSWERS = 500;

// Confirms the met answers a person saw, each named with its time, in one
// transaction. One that cannot be is left out and stops no other, so this
// answers also when none was confirmed. The same list again confirms nothing
// twice.
export function confirmCompliance(
  tenderId: string,
  entries: readonly ConfirmComplianceItem[],
): Promise<ConfirmComplianceResponse> {
  return apiFetch<ConfirmComplianceResponse>(`/tenders/${tenderId}/compliance/confirm`, {
    method: "POST",
    body: { entries },
  });
}

// What the acts on one answer are refused with. Nothing is written.
export const COMPLIANCE_ENTRY_CHANGED = "COMPLIANCE_ENTRY_CHANGED";
export const COMPLIANCE_REASON_REQUIRED = "COMPLIANCE_REASON_REQUIRED";
export const COMPLIANCE_NOTHING_TO_CHANGE = "COMPLIANCE_NOTHING_TO_CHANGE";
export const COMPLIANCE_ANSWER_NOT_OFFERED = "COMPLIANCE_ANSWER_NOT_OFFERED";

// Why TenderOS's answer cannot be taken: the one in effect is its own already,
// or its latest is for the words the requirement had before. Null for any other
// error.
export type AnswerNotOffered = "already_tenderos_answer" | "for_older_words";

export function answerNotOffered(err: unknown): AnswerNotOffered | null {
  if (apiErrorCode(err) !== COMPLIANCE_ANSWER_NOT_OFFERED) return null;
  const { body } = err as ApiError;
  const reason = (body as { error: { details?: { reason?: unknown } } }).error.details?.reason;
  return reason === "already_tenderos_answer" || reason === "for_older_words" ? reason : null;
}

// 403: the answer an act is about was written after reading company papers that
// this person's role may not open. Their names, which every member sees
// (MoneyPaperRead). Null for any other error.
export const ANSWER_RESTRICTED = "ANSWER_RESTRICTED";

export function papersThatCloseIt(err: unknown): string[] | null {
  if (apiErrorCode(err) !== ANSWER_RESTRICTED) return null;
  const { body } = err as ApiError;
  const papers = (body as { error: { details?: { papers?: unknown } } }).error.details?.papers;
  return Array.isArray(papers) ? papers.filter((name) => typeof name === "string") : [];
}

// PR 56: check one requirement's compliance again
// (POST /requirements/{id}/compliance-check). Answers 202 with a
// compliance_check operation whose target_id is the requirement; follow it
// with getOperation or its event stream, then re-read the compliance list. A
// second request while the requirement's check is queued or running answers
// with that same operation. An approved answer stays approved when the
// analysis agrees with it, and is reopened when it does not.
//
// Refused with an ApiError and nothing stored: 404; 409
// REQUIREMENT_SET_ASIDE; 409 BID_CLOSED; 409 COMPLIANCE_STEP_RUNNING; 409
// COST_CHECK_PENDING; 429 MANUAL_ANALYSIS_LIMIT_REACHED (the constants
// below). The operation itself can end "failed" with REQUIREMENT_GONE or
// REQUIREMENT_TEXT_CHANGED (the operations section). The Requirements page
// asks for it, for a requirement that has no answer.
export function checkCompliance(
  requirementId: string,
  idempotencyKey: string,
): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/requirements/${requirementId}/compliance-check`, {
    method: "POST",
    idempotencyKey,
  });
}

// The codes of the refusals a compliance check, a requirement check and a
// reanalysis re-run share (COMPLIANCE_STEP_RUNNING is not a requirement
// check's).
export const REQUIREMENT_SET_ASIDE = "REQUIREMENT_SET_ASIDE";
export const COMPLIANCE_STEP_RUNNING = "COMPLIANCE_STEP_RUNNING";
export const COST_CHECK_PENDING = "COST_CHECK_PENDING";
// 429; error.details.limit is the bid's limit in 24 hours, as text.
export const MANUAL_ANALYSIS_LIMIT_REACHED = "MANUAL_ANALYSIS_LIMIT_REACHED";

// ----------------------------------------------------------------------
// PR 56: reanalysis claims - mirrors apps/api/src/tenderos_api/schemas/
// reanalysis.py. When a knowledge item is selected for a bid or deselected,
// TenderOS works out again what that changes; each attempt is a claim. A
// failed one blocks readiness until it is applied again.
// ----------------------------------------------------------------------

// db/models/reanalysis_claim.py's four codes
// (tests/unit/test_reanalysis_failure_codes.py holds them equal).
export type ReanalysisFailureCode =
  "EVALUATION_FAILED" | "GRAPH_STALE" | "INTERNAL_ERROR" | "WORKER_LOST";

export type ReanalysisClaimStatus = "running" | "completed" | "failed";

export interface ReanalysisClaim {
  id: string;
  knowledge_item_id: string;
  // Null when the knowledge item no longer exists.
  item_title: string | null;
  // The bid's state version at the selection change: the same on every
  // attempt at one change.
  state_version: number;
  // 1 is TenderOS's own attempt; 2 and up a person's re-run.
  attempt: number;
  status: ReanalysisClaimStatus;
  started_at: string;
  completed_at: string | null;
  failed_at: string | null;
  // Both null unless status is "failed". The message is safe to show as is.
  failure_code: ReanalysisFailureCode | null;
  failure_message: string | null;
  // This row is what readiness's "knowledge change not applied" blocker is
  // about.
  blocks_readiness: boolean;
  // The caller may apply this row again now (rerunReanalysis).
  can_rerun: boolean;
  // The item's queued or running re-run, on the blocking row; null otherwise.
  rerun_operation_id: string | null;
}

export interface ReanalysisClaimPage {
  claims: ReanalysisClaim[];
  next_cursor: string | null;
}

// Newest first, one row per attempt; pass a page's next_cursor for the older
// page. limit 1 to 200 (50 when left out).
export function listReanalysisClaims(
  tenderId: string,
  cursor?: string,
  limit?: number,
): Promise<ReanalysisClaimPage> {
  const params = new URLSearchParams();
  if (cursor !== undefined) params.set("cursor", cursor);
  if (limit !== undefined) params.set("limit", String(limit));
  const query = params.toString();
  return apiFetch<ReanalysisClaimPage>(
    `/tenders/${tenderId}/reanalysis-claims${query ? `?${query}` : ""}`,
  );
}

// Apply a failed knowledge change again
// (POST /reanalysis-claims/{id}/rerun). Answers 202 with a reanalysis_rerun
// operation whose target_id is the knowledge item; a second request while
// that item's re-run is queued or running answers with the same operation.
//
// Refused with an ApiError and nothing stored: 404; 409
// REANALYSIS_NOT_RERUNNABLE (see reanalysisNotRerunnableReason); 409
// COMPLIANCE_STEP_RUNNING; 409 COST_CHECK_PENDING; 429
// MANUAL_ANALYSIS_LIMIT_REACHED. The operation itself can end "failed" with
// BID_KEPT_CHANGING or EVALUATION_FAILED. No screen calls it yet.
export function rerunReanalysis(
  claimId: string,
  idempotencyKey: string,
): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/reanalysis-claims/${claimId}/rerun`, {
    method: "POST",
    idempotencyKey,
  });
}

export const REANALYSIS_NOT_RERUNNABLE = "REANALYSIS_NOT_RERUNNABLE";

// Why a claim cannot be applied again: it is running or completed
// (not_failed), its change was applied by a later attempt (already_applied),
// a later attempt at it failed and is the one to apply (superseded), or its
// knowledge item no longer exists (item_gone: only a waiver clears it).
export type ReanalysisNotRerunnableReason =
  "not_failed" | "already_applied" | "superseded" | "item_gone";

const NOT_RERUNNABLE_REASONS: readonly string[] = [
  "not_failed",
  "already_applied",
  "superseded",
  "item_gone",
];

// The reason a 409 REANALYSIS_NOT_RERUNNABLE carries; null for any other
// error, or for a reason this client does not know.
export function reanalysisNotRerunnableReason(err: unknown): ReanalysisNotRerunnableReason | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const error = (err.body as { error?: { code?: string; details?: { reason?: unknown } } })?.error;
  if (error?.code !== REANALYSIS_NOT_RERUNNABLE) return null;
  const reason = error.details?.reason;
  return typeof reason === "string" && NOT_RERUNNABLE_REASONS.includes(reason)
    ? (reason as ReanalysisNotRerunnableReason)
    : null;
}

// ----------------------------------------------------------------------
// G8. Talent - mirrors apps/api/src/tenderos_api/schemas/talent.py.
// Screen 11 (Team workspace), reuses GateDecisionPanel for the
// resource_selection gate. A candidate is selected through select-candidate;
// a gate decision carries no per-item changes.
// ----------------------------------------------------------------------

export interface RoleRequirementResponse {
  id: string;
  tender_id: string;
  role_name: string;
  min_experience_years: number | null;
  required_skills: unknown[];
  required_certs: unknown[];
  // PR 53: the chunk the role was read from, with its file, place and text
  // as the caller's role may read it; null for a role with no source.
  // Always sent; optional only so existing test fixtures need no change.
  source?: SourceCitation | null;
}

export interface RoleMatchResponse {
  id: string;
  role_requirement_id: string;
  employee_knowledge_item_id: string;
  score: number | null;
  strengths: unknown[];
  gaps: unknown[];
  human_selected: boolean;
  // Plan item 86: the employee is archived (removed from the roster), read
  // by the api at request time. Optional only for a response from an api
  // older than this field.
  employee_archived?: boolean;
}

export function listRoles(tenderId: string): Promise<RoleRequirementResponse[]> {
  return apiFetch<RoleRequirementResponse[]>(`/tenders/${tenderId}/roles`);
}

export function listMatches(roleId: string): Promise<RoleMatchResponse[]> {
  return apiFetch<RoleMatchResponse[]>(`/roles/${roleId}/matches`);
}

export function selectCandidate(
  roleId: string,
  employeeKnowledgeItemId: string,
  selected: boolean,
  idempotencyKey: string,
): Promise<RoleMatchResponse> {
  return apiFetch<RoleMatchResponse>(`/roles/${roleId}/select-candidate`, {
    method: "POST",
    body: { employee_knowledge_item_id: employeeKnowledgeItemId, selected },
    idempotencyKey,
  });
}

// ----------------------------------------------------------------------
// G9. Commercial - mirrors apps/api/src/tenderos_api/schemas/commercial.py.
// Screen 12 (Commercial findings), reuses GateDecisionPanel for the
// commercial_approval gate.
// ----------------------------------------------------------------------

export interface PricingDocumentResponse {
  id: string;
  tender_id: string;
  document_id: string;
  sheet_name: string;
  // PR 50 (decision 0146): the currency every priced line carries, else null.
  currency: string | null;
  // The sheet's total as a decimal string, never rounded; null until the
  // workbook is validated or when it cannot be read. Optional: older
  // answers lack it.
  grand_total?: string | null;
  // "cell" (the Total row's own number) or "sum_of_lines".
  grand_total_source?: "cell" | "sum_of_lines" | null;
  // Rupees, lakhs or crores: null until a person sets it on the workbook
  // (PR 57, setWorkbookUnit). Every sheet of one workbook carries the same
  // unit.
  amount_unit?: AmountUnit | null;
  // PR 57: the total multiplied out to rupees by the server, exactly, as a
  // decimal string. Null unless currency is "INR", the unit is set and the
  // sheet has a total. Compare THIS with the bid's estimated value, and only
  // when the bid has exactly one sheet with a total; never multiply
  // grand_total in a screen. Optional: older answers lack it.
  grand_total_in_rupees?: string | null;
  // PR 54: the line rows the last validation's checks ran over, the Total
  // row not counted; null until the sheet is validated.
  rows_checked?: number | null;
}

// PR 54 (decision 0150): one cell of a pricing sheet. amount is the cell's
// number as a decimal string, never rounded; null when it holds no number
// (a formula with no cached value has its own text as raw_value).
export interface PricingCell {
  cell_ref: string;
  raw_value: string | null;
  amount: string | null;
  formula: string | null;
}

// One sheet row. The Total row has is_total true and only line_total.
export interface PricingRow {
  row_number: number;
  description: string | null;
  is_total: boolean;
  unit_cost: PricingCell | null;
  quantity: PricingCell | null;
  line_total: PricingCell | null;
  currency: string | null;
}

export interface PricingLineItemsResponse {
  pricing_document_id: string;
  sheet_name: string;
  currency: string | null;
  rows_checked: number | null;
  // "validate_again": the sheet was last validated before its cells kept
  // their column, so rows is empty until it is validated again.
  state: "ready" | "validate_again";
  rows: PricingRow[];
  // Pass as `cursor` for the next page; null on the last.
  next_cursor: number | null;
}

// A page of a sheet's rows, in sheet order (200 rows unless `limit` says
// otherwise, 500 at most).
export function listPricingLineItems(
  pricingDocumentId: string,
  cursor?: number,
  limit?: number,
): Promise<PricingLineItemsResponse> {
  const query = new URLSearchParams();
  if (cursor !== undefined) query.set("cursor", String(cursor));
  if (limit !== undefined) query.set("limit", String(limit));
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return apiFetch<PricingLineItemsResponse>(
    `/pricing-documents/${pricingDocumentId}/line-items${suffix}`,
  );
}

export interface PricingFindingResponse {
  id: string;
  tender_id: string;
  // PR 50: the sheet the finding came from; null for cross_doc_mismatch,
  // whose two sheets are item_a_ref and item_b_ref.
  pricing_document_id: string | null;
  finding_type: string;
  item_a_ref: Record<string, unknown> | null;
  item_b_ref: Record<string, unknown> | null;
  delta: number | null;
  severity: string;
  note: string;
  resolved: boolean;
  created_at: string;
}

export function listPricingDocuments(tenderId: string): Promise<PricingDocumentResponse[]> {
  return apiFetch<PricingDocumentResponse[]>(`/tenders/${tenderId}/pricing-documents`);
}

// Phase 4 Stage 2: starts a re-validation of the document's whole tender in
// the background and returns at once with the operation to follow (202). One
// operation per tender: a call from any of its documents while one is queued
// or running returns that same operation.
export function validatePricingDocument(pricingDocumentId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/pricing-documents/${pricingDocumentId}/validate`, {
    method: "POST",
  });
}

// PR 57: starts the bid's pricing check without naming a sheet (202, the
// same commercial_validation operation as validatePricingDocument, one per
// bid). A workbook has no sheet until its first check, so this is the only
// way to check a document that has just been called a pricing workbook. It
// prices whatever is a pricing workbook when the worker runs it.
export function validatePricing(tenderId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/tenders/${tenderId}/pricing/validate`, {
    method: "POST",
  });
}

// PR 57: how a pricing workbook's figures are read
// (db/models/document.AMOUNT_UNITS; tests/unit/test_document_client_types.py
// holds the two equal).
export type AmountUnit = "rupees" | "lakhs" | "crores";

// A workbook's unit, who set it and when; all null when no unit is set.
export interface WorkbookUnitResponse {
  document_id: string;
  amount_unit: AmountUnit | null;
  amount_unit_set_by: string | null;
  amount_unit_set_by_name: string | null;
  amount_unit_set_at: string | null;
}

// PR 57: sets a pricing workbook's unit, or clears it with null. The pricing
// roles only. The same value again changes nothing and answers 200, so no
// Idempotency-Key. Refused: 409 NOT_A_PRICING_WORKBOOK for any other
// document; 404. Re-read listPricingDocuments afterwards for
// grand_total_in_rupees. No screen calls it yet.
export const NOT_A_PRICING_WORKBOOK = "NOT_A_PRICING_WORKBOOK";

export function setWorkbookUnit(
  documentId: string,
  amountUnit: AmountUnit | null,
): Promise<WorkbookUnitResponse> {
  return apiFetch<WorkbookUnitResponse>(`/documents/${documentId}/amount-unit`, {
    method: "PUT",
    body: { amount_unit: amountUnit },
  });
}

export function listPricingFindings(tenderId: string): Promise<PricingFindingResponse[]> {
  return apiFetch<PricingFindingResponse[]>(`/tenders/${tenderId}/pricing-findings`);
}

export function resolvePricingFinding(pricingFindingId: string): Promise<PricingFindingResponse> {
  return apiFetch<PricingFindingResponse>(`/pricing-findings/${pricingFindingId}/resolve`, {
    method: "POST",
  });
}

// ----------------------------------------------------------------------
// G6. Tender knowledge selections - screen 10. §3c: the PUT now requires
// Idempotency-Key (KNOWN_LIMITATIONS.md).
// ----------------------------------------------------------------------

export interface KnowledgeSelectionResponse {
  id: string;
  tender_id: string;
  knowledge_item_id: string;
  selected: boolean;
  selected_at: string | null;
  selected_by: string | null;
  deselected_at: string | null;
  deselected_by: string | null;
  change_reason: string | null;
  // PR 49: the two people's display names. Optional: a selection change
  // replays the answer stored before PR 49 added them.
  selected_by_name?: string | null;
  deselected_by_name?: string | null;
}

export function listKnowledgeSelections(tenderId: string): Promise<KnowledgeSelectionResponse[]> {
  return apiFetch<KnowledgeSelectionResponse[]>(`/tenders/${tenderId}/knowledge-selections`);
}

export function setKnowledgeSelection(
  tenderId: string,
  knowledgeItemId: string,
  selected: boolean,
  changeReason: string | null,
  idempotencyKey: string,
): Promise<KnowledgeSelectionResponse> {
  return apiFetch<KnowledgeSelectionResponse>(
    `/tenders/${tenderId}/knowledge-selections/${knowledgeItemId}`,
    {
      method: "PUT",
      body: { selected, change_reason: changeReason },
      idempotencyKey,
    },
  );
}

// ----------------------------------------------------------------------
// G12. Graph - mirrors apps/api/src/tenderos_api/schemas/graph.py. Screen
// 10's own impact-preview flow: Part G's own G6 documented POST .../
// impact-preview was never built (KNOWN_LIMITATIONS.md) - the real
// capability lives here, at POST .../graph/impact, instead.
// ----------------------------------------------------------------------

export interface GraphImpactRow {
  [key: string]: unknown;
}

export function triggerGraphProjection(tenderId: string, idempotencyKey: string): Promise<void> {
  return apiFetch<void>(`/tenders/${tenderId}/graph/project`, {
    method: "POST",
    idempotencyKey,
  });
}

export function previewGraphImpact(
  tenderId: string,
  knowledgeItemId: string,
): Promise<GraphImpactRow[]> {
  return apiFetch<GraphImpactRow[]>(`/tenders/${tenderId}/graph/impact`, {
    method: "POST",
    body: { knowledge_item_id: knowledgeItemId },
  });
}

// ----------------------------------------------------------------------
// G10. Proposal workspace - screens 13/16. listProposalClaims is a B13
// addition (KNOWN_LIMITATIONS.md: no route ever exposed a section's claim
// ids before this block) - not in Part G's original documented surface.
// ----------------------------------------------------------------------

export interface ProposalSectionResponse {
  id: string;
  tender_id: string;
  section_name: string;
  content: string;
  version: number;
  status: string;
  created_at: string;
  updated_at: string;
  // PR 52: who last edited this row's content and when, with their name.
  // Optional: a body stored before PR 52 lacks them. Null when no person
  // has edited the row (a redraft's new row included).
  last_edited_by?: string | null;
  last_edited_by_name?: string | null;
  last_edited_at?: string | null;
}

export interface ProposalClaimResponse {
  id: string;
  section_id: string;
  claim_text: string;
  claim_type: string;
  is_factual: boolean;
  grounding_status: string;
  // PR 58: where the claim is in its section's content. The span is in code
  // points, as Python counts; codePointSpanToUtf16 converts it for a
  // JavaScript string. position_status is located (span set), edited (a
  // person's edit cleared it), not_located (drafted with no sentence of its
  // own) or not_recorded (drafted before positions existed). A retired claim
  // (an in-place redraft stopped returning it) has no span and keeps the
  // status it had: read retired_at first. Always sent; optional only so
  // existing test fixtures need no change. The list is in reading order,
  // then the claims with no span.
  span_start?: number | null;
  span_end?: number | null;
  position_status?: string;
  retired_at?: string | null;
}

export interface ClaimEvidenceTraceResponse {
  evidence_link_id: string;
  source_kind: string;
  excerpt: string | null;
  verified: boolean;
  validity_status: string;
  knowledge_item_id: string | null;
  knowledge_item_title: string | null;
  document_id: string | null;
  document_filename: string | null;
  // PR 53 (decision 0149): the fields both traces serve of an evidence link
  // (schemas/sources.py, EvidenceSourceFields). The document and place
  // fields are null for a link with no chunk. excerpt is null when none was
  // recorded and when it is withheld (text_withheld), which are different:
  // text_restricted_to says who can read a withheld one. Always sent;
  // optional only so existing test fixtures need no change.
  document_kind?: string | null;
  page_num?: number | null;
  page_count?: number | null;
  sheet_name?: string | null;
  heading_path?: string[] | null;
  valid_until?: string | null;
  past_project?: PastProjectFacts | null;
  text_withheld?: boolean;
  text_restricted_to?: TextRestrictedTo | null;
  contact_details_masked?: boolean;
  // PR 57b: as SourceLocation's two flags.
  no_longer_in_file?: boolean;
  document_superseded?: boolean;
}

// PR 62: why a person does not back a claim, as the server judges it now.
export type ClaimPersonReason =
  "not_on_bid" | "not_selected" | "missing" | "expired" | "withdrawn" | "unverified";

// PR 62: one person a claim cites or names. cited is false for a person
// found only by their full name in the text and not linked to the claim.
export interface ClaimPersonTraceResponse {
  knowledge_item_id: string;
  name: string | null;
  current_title: string | null;
  selected_roles: string[];
  counts: boolean;
  reason: ClaimPersonReason | null;
  cited: boolean;
}

export interface ProposalClaimTraceResponse {
  claim_id: string;
  claim_text: string;
  claim_type: string;
  is_factual: boolean;
  grounding_status: string;
  section_id: string;
  section_name: string;
  requirement_ids: string[];
  employee_knowledge_item_ids: string[];
  evidence: ClaimEvidenceTraceResponse[];
  currently_in_scope_evidence: ClaimEvidenceTraceResponse[];
  section_is_data_gated: boolean;
  // PR 58: as ProposalClaimResponse's two, and whether the claim is current
  // (not retired, and on the latest version of its section). Always sent;
  // optional only so existing test fixtures need no change.
  position_status?: string;
  retired_at?: string | null;
  current?: boolean;
  // PR 62: the people the claim cites or names, each judged now; whether
  // its words were checked against one person's record; for a factual
  // claim, the words nothing backed. Always sent; optional only so existing
  // test fixtures need no change.
  people?: ClaimPersonTraceResponse[];
  record_checked?: boolean;
  unbacked_words?: string[];
}

export function listProposalSections(tenderId: string): Promise<ProposalSectionResponse[]> {
  return apiFetch<ProposalSectionResponse[]>(`/tenders/${tenderId}/proposal/sections`);
}

// Phase 4 Stage 2: starts proposal generation in the background and returns
// at once with the operation to follow (202); the sections are re-read once
// it has finished. A second call while one is queued or running returns that
// same operation; a retry with the same key replays the first 202.
export function generateProposal(
  tenderId: string,
  idempotencyKey: string,
): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/tenders/${tenderId}/proposal/generate`, {
    method: "POST",
    idempotencyKey,
  });
}

export function listProposalClaims(sectionId: string): Promise<ProposalClaimResponse[]> {
  return apiFetch<ProposalClaimResponse[]>(`/proposal/sections/${sectionId}/claims`);
}

export function patchProposalSection(
  sectionId: string,
  content: string,
): Promise<ProposalSectionResponse> {
  return apiFetch<ProposalSectionResponse>(`/proposal/sections/${sectionId}`, {
    method: "PATCH",
    body: { content },
  });
}

export function traceProposalClaim(claimId: string): Promise<ProposalClaimTraceResponse> {
  return apiFetch<ProposalClaimTraceResponse>(`/proposal/claims/${claimId}/trace`);
}

// ----------------------------------------------------------------------
// G11. Red-team findings - screen 14. triggerRedTeam calls the real
// Gemini API - see KNOWN_LIMITATIONS.md's own doc-gap entry (this route
// exists in code, undocumented in Part G's G11 section).
// ----------------------------------------------------------------------

export interface RedteamFindingResponse {
  id: string;
  tender_id: string;
  target_type: string;
  target_id: string | null;
  finding_category: string;
  severity: string;
  finding_text: string;
  rebuttal: string | null;
  evidence_refs: unknown[];
  violated_condition: string;
  resolved: boolean;
  resolution_note: string | null;
  created_at: string;
  // PR 58: where the claim a proposal_claim finding points at is; null for
  // every other target. Always sent; optional only so existing test
  // fixtures need no change.
  claim?: FindingClaim | null;
}

// PR 58 (schemas/redteam.py, FindingClaimResponse). The span is in code
// points into the section row's content: codePointSpanToUtf16 converts it.
// Read retired first: a retired claim has no span, and position_status is
// what it was when it was retired. current is false for a retired claim and
// for one on an earlier version of its section; the next full red-team pass
// closes such a finding.
export interface FindingClaim {
  claim_id: string;
  section_id: string;
  section_name: string;
  section_version: number;
  span_start: number | null;
  span_end: number | null;
  position_status: string;
  retired: boolean;
  current: boolean;
}

// Phase 4: starts a red-team run in the background and returns at once with
// the operation to follow (202). A second call while one is queued or
// running returns that same operation.
export function triggerRedTeam(tenderId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/tenders/${tenderId}/redteam/run`, {
    method: "POST",
  });
}

export function listRedteamFindings(tenderId: string): Promise<RedteamFindingResponse[]> {
  return apiFetch<RedteamFindingResponse[]>(`/tenders/${tenderId}/redteam-findings`);
}

export function resolveRedteamFinding(
  findingId: string,
  resolutionNote: string | null,
): Promise<RedteamFindingResponse> {
  return apiFetch<RedteamFindingResponse>(`/redteam-findings/${findingId}/resolve`, {
    method: "POST",
    body: { resolution_note: resolutionNote },
  });
}

// ----------------------------------------------------------------------
// G11. Readiness - screen 15.
// ----------------------------------------------------------------------

// ReadinessBlocker is declared once, with the gates (PR 55): the final gate's
// summary and these two routes serve the same model.

export interface ReadinessCounts {
  requirements_total: number;
  requirements_completed: number;
  mandatory_requirements_unresolved: number;
  compliance_decisions_awaiting_approval: number;
  requirements_lacking_valid_evidence: number;
  critical_major_redteam_findings: number;
  missing_submission_artefacts: number;
  commercial_findings_open: number;
  resource_gaps: number;
  proposal_claims_needing_review: number;
  open_clarifications: number;
  // Plan item 86: null on a report stored before this count existed.
  selected_employees_removed?: number | null;
  // Plan item 99: null on a report stored before this count existed.
  documents_not_parsed?: number | null;
  // Plan item 104: null on a report stored before this count existed.
  documents_not_extracted?: number | null;
  // PR 47b: parsed documents of a kind extraction never reads (the pricing
  // workbook), skipped by the not-extracted blocker. Null on a report stored
  // before this count existed.
  documents_skipped_by_kind?: number | null;
  // Plan item 121: null on a report stored before this count existed.
  compliance_decisions_reopened?: number | null;
  // Plan item 127: null on a report stored before this count existed.
  compliance_decisions_predating_edit?: number | null;
  // Plan item 131: null on a report stored before this count existed.
  mandatory_requirements_not_met?: number | null;
  // PR 55: live requirements with no compliance entry, mandatory or not.
  // Null on a report stored before this count existed.
  requirements_not_checked?: number | null;
  // PR 57: live requirements marked for a person's look because of where
  // they were read from (RequirementResponse.source_mark_reason). Null on a
  // report stored before this count existed.
  requirements_source_needs_review?: number | null;
  // PR 58: current factual claims a person's edit cleared, read "as drafted,
  // not checked since the edit" until a redraft. Null on a report stored
  // before this count existed.
  proposal_claims_unchecked_since_edit?: number | null;
  // Mandatory submission items to look at again: the matched file has a newer
  // version, or the item is marked for a look. Never also counted as missing.
  // Null on a report stored before this count existed.
  submission_items_need_review?: number | null;
}

export interface ReadinessReportResponse {
  id: string;
  tender_id: string;
  tender_state_version: number;
  counts: ReadinessCounts;
  blockers: ReadinessBlocker[];
  ready: boolean;
  generated_at: string;
  // Whether a complete final check has seen the bid as it is at this answer,
  // which can be a later version than the report's own. It says nothing about
  // what the check found.
  final_check_current: boolean;
}

export function getReadiness(tenderId: string): Promise<ReadinessReportResponse> {
  return apiFetch<ReadinessReportResponse>(`/tenders/${tenderId}/readiness`);
}

export function generateReadiness(tenderId: string): Promise<ReadinessReportResponse> {
  return apiFetch<ReadinessReportResponse>(`/tenders/${tenderId}/readiness/generate`, {
    method: "POST",
  });
}

// ----------------------------------------------------------------------
// G12. Graph - screen 17, the remaining 3 read routes (project/impact
// already wired for screen 10). node_labels/neighbor_labels only exist
// because get_graph_trace's own Cypher was fixed this step - see
// KNOWN_LIMITATIONS.md's updated [B10] entry on the trace shape.
// ----------------------------------------------------------------------

export interface GraphStatusResponse {
  fresh: boolean;
  current_state_version: number;
  projected_state_version: number | null;
  last_projected_at: string | null;
}

export interface GraphContradictionRow {
  [key: string]: unknown;
}

export interface GraphTraceResponse {
  n: Record<string, unknown> | null;
  node_labels: string[];
  // Empty for a node with none. An api from before that was so answers one row
  // with nothing in it, so a reader checks for the neighbour.
  neighbors: {
    relationship: string | null;
    neighbor: Record<string, unknown> | null;
    neighbor_labels: string[] | null;
  }[];
}

export function getGraphStatus(tenderId: string): Promise<GraphStatusResponse> {
  return apiFetch<GraphStatusResponse>(`/tenders/${tenderId}/graph/status`);
}

export function getGraphContradictions(tenderId: string): Promise<GraphContradictionRow[]> {
  return apiFetch<GraphContradictionRow[]>(`/tenders/${tenderId}/graph/contradictions`);
}

// Mirrors graph_projection/driver.py's TENDER_SCOPED_LABELS/SHARED_LABELS
// split - tender-scoped nodes are keyed by `id`, shared nodes by
// `knowledge_item_id` (graph_service.get_graph_trace's own docstring).
// Screen 17's click-to-expand needs to know which one to read off a
// clicked neighbor before it can re-query graph/trace for it.
const SHARED_GRAPH_LABELS = new Set(["Employee", "Certification", "Project", "Capability"]);

export function graphNodeIdFor(labels: string[], node: Record<string, unknown>): string | null {
  const isShared = labels.some((label) => SHARED_GRAPH_LABELS.has(label));
  const key = isShared ? "knowledge_item_id" : "id";
  const value = node[key];
  return typeof value === "string" ? value : null;
}

export function getGraphTrace(
  tenderId: string,
  nodeLabel: string,
  nodeId: string,
): Promise<GraphTraceResponse> {
  const params = new URLSearchParams({ node_label: nodeLabel, node_id: nodeId });
  return apiFetch<GraphTraceResponse>(`/tenders/${tenderId}/graph/trace?${params.toString()}`);
}

// ----------------------------------------------------------------------
// Phase 4. Async operations - mirrors apps/api/src/tenderos_api/schemas/
// operations.py. Long-running work (an LLM call, a red-team run) runs in the
// worker; the screen follows the operation until it is finished.
// ----------------------------------------------------------------------

export type OperationStatus = "queued" | "running" | "succeeded" | "failed";

// PR 56: the kinds of TargetedOperationKind act on one row of the bid; a bid
// can have one active operation of each of the others, and one per target of
// these. PR 61: submission_pack builds the bid's
// submission pack; following one needs the pack's own read (bid manager,
// admin). PR 63: claim_regrounding grounds the proposal's claims again
// after a compliance answer changed; every member may follow it, and the
// sign-off is refused while it is queued or running.
export type OperationKind =
  | "redteam_run"
  | "proposal_generation"
  | "commercial_validation"
  | "submission_pack"
  | "compliance_check"
  | "reanalysis_rerun"
  | "claim_regrounding"
  | "requirement_check";

export type TargetedOperationKind = "compliance_check" | "reanalysis_rerun" | "requirement_check";

// PR 56: error_code values an operation of a targeted kind can end "failed"
// with, beside the ones every kind shares. A compliance check:
// REQUIREMENT_GONE (merged into another requirement meanwhile) or
// REQUIREMENT_TEXT_CHANGED (the constant in the requirements section). A
// requirement check: those two, or REQUIREMENT_SOURCE_CHANGED (its wording is
// the same, and it was moved to another page meanwhile). A reanalysis re-run:
// BID_KEPT_CHANGING or EVALUATION_FAILED.
export const REQUIREMENT_GONE = "REQUIREMENT_GONE";
export const REQUIREMENT_SOURCE_CHANGED = "REQUIREMENT_SOURCE_CHANGED";
export const BID_KEPT_CHANGING = "BID_KEPT_CHANGING";
export const EVALUATION_FAILED = "EVALUATION_FAILED";

export interface OperationResponse {
  operation_id: string;
  tender_id: string;
  kind: OperationKind;
  // PR 56: the row a targeted kind acts on (a compliance_check's or a
  // requirement_check's requirement, a reanalysis_rerun's knowledge item);
  // null for the bid-wide kinds. Optional: an answer replayed from before
  // PR 56 lacks it.
  target_id?: string | null;
  status: OperationStatus;
  // Set when status is "failed"; safe to show as is.
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export function isFinishedOperation(operation: OperationResponse): boolean {
  return operation.status === "succeeded" || operation.status === "failed";
}

export function getOperation(operationId: string): Promise<OperationResponse> {
  return apiFetch<OperationResponse>(`/operations/${operationId}`);
}

// Stage 2: the tender's queued or running operation of this kind, or null.
// A screen asks on load, so after a reload it can show its button busy and
// follow the run it started before.
//
// PR 56: a targeted kind needs targetId (the requirement, or the knowledge
// item) and a bid-wide kind takes none; the API answers 422 otherwise.
export function getActiveOperation(
  tenderId: string,
  kind: OperationKind,
  targetId?: string,
): Promise<OperationResponse | null> {
  const params = new URLSearchParams({ kind });
  if (targetId !== undefined) params.set("target_id", targetId);
  return apiFetch<OperationResponse | null>(
    `/tenders/${tenderId}/operations/active?${params.toString()}`,
  );
}

// PR 56: every queued or running operation of a kind on the bid, oldest
// first. A screen with a row per requirement (or per knowledge item) reads
// it once on load and marks each row by target_id.
export function listActiveOperations(
  tenderId: string,
  kind: OperationKind,
): Promise<OperationResponse[]> {
  const params = new URLSearchParams({ kind, status: "active" });
  return apiFetch<OperationResponse[]>(`/tenders/${tenderId}/operations?${params.toString()}`);
}

export function mintOperationEventsTicket(operationId: string): Promise<SSETicketResponse> {
  return apiFetch<SSETicketResponse>(`/operations/${operationId}/events/ticket`, {
    method: "POST",
  });
}
