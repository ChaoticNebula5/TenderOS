import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  getAccessToken,
  login,
  register,
  signedOutForSomeoneElse,
  startSession,
} from "../api/client";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { PasswordField, TextField } from "../components/ui/FormFields";
import type { PasswordSight } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { Wordmark } from "../components/Wordmark";
import { firstName } from "../format/firstName";
import { greeting } from "../home/homeWords";
import { usePageTitle } from "../shell/usePageTitle";
import { useLeftBehind } from "../uploads/leftBehind";
import type { LeftBehind } from "../uploads/uploadStore";
import { leftBehindWords } from "../uploads/uploadWords";
import { letterCanBeSigned } from "./ceremony";
import { companyDomain } from "./companyDomain";
import { Letter } from "./Letter";
import { newPasswordHelp } from "./passwordRule";
import { problemsIn, refusalOf } from "./refusal";
import type { FieldName, Refusal, SignInPage } from "./refusal";
import {
  forgetPerson,
  organisationShown,
  readRememberedPerson,
  rememberPerson,
} from "./rememberedPerson";
import { askForSignatureFont, canSignInScript } from "./signatureFont";
import { signatory } from "./signatory";
import "./SignInScreen.css";

// Signing in and signing up (DESIGN.md, "Sign in and sign up"): a letter of bid
// on the left that follows the form on the right. Three views:
//   Coming back  this browser remembers who last signed in (rememberedPerson.ts)
//   New device   it does not, so the letter stays blank until the account is read
//   First time   a new organisation, whose letter fills as the form does
//
// No name ever comes from an email address (companyDomain.ts, signatory.ts).
//
// SignInScreens.tsx renders this for the two addresses, and for the moment
// after, while the letter is signed and leaves.

// sending: the password is on its way. loading: it was accepted, and the
// account is being read. loaded: that read has ended; with no account to show
// for it the page says so, and reloading tries again.
type Phase = "form" | "sending" | "loading" | "loaded" | "reloading";

// What the letter shows once the account is known, and the notice as it was: the
// page that opens under the letter forgets the files (UploadsProvider.tsx).
interface Accepted {
  organisation: string | null;
  name: string | null;
  domain: string | null;
  script: boolean;
  left: LeftBehind;
  // The page asked for, as it was read while this page had the address.
  to: string;
}

interface SignInScreenProps {
  page: SignInPage;
  // The password is accepted, and only the letter is still to go. The address
  // changes once this has been drawn, not before.
  leaving: boolean;
  onLeaving: () => void;
}

// What comes with the address and is not in it (the router's state).
interface Arrived {
  // Set by RequireAuth: the page this person was on their way to.
  from?: string;
  // Set by "Sign in instead": the email typed on the sign-up page a moment ago.
  // Never a password.
  email?: string;
}

const sameEmail = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

export function SignInScreen({ page, leaving, onLeaving }: SignInScreenProps) {
  const { meResponse, organizationId, refresh } = useAuth();
  const navigate = useNavigate();
  const arrived = useLocation().state as Arrived | null;
  const from = arrived?.from ?? "/";
  // What the links between the two pages take along: the page asked for.
  const onward = { from };
  const signUp = page === "sign-up";
  // Read once: as the letter leaves, the address is another page's already, and
  // its state has no email.
  const [carried] = useState(() =>
    !signUp && typeof arrived?.email === "string" ? arrived.email : null,
  );

  const [phase, setPhase] = useState<Phase>("form");
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const [wrong, setWrong] = useState<Refusal[]>([]);
  const [sight, setSight] = useState<PasswordSight>("away");
  const [typed, setTyped] = useState(() => ({
    organisation: "",
    name: "",
    email: carried ?? "",
    password: "",
  }));
  const form = useRef<HTMLFormElement>(null);

  // Read from the tab, so a reload still says it. Kept once seen: a new session
  // clears it before this page has gone. A page load can find it out only after
  // this first draws (AuthContext.tsx), so it is asked at each render.
  const [someoneElse, setSomeoneElse] = useState(signedOutForSomeoneElse);
  if (!someoneElse && signedOutForSomeoneElse()) setSomeoneElse(true);

  // Read once: a sign-in in another tab does not change a form in use. Not used
  // in a tab that was signed out for somebody else, because it may be theirs
  // and would say who they are. Nor for somebody who has just typed an email
  // that is not the remembered person's: they are asked for by that email.
  const [entry, setEntry] = useState(readRememberedPerson);
  const theirs = entry !== null && (carried === null || sameEmail(entry.email, carried));
  const remembered = signUp || someoneElse || !theirs ? null : entry;

  const values = { ...typed, email: remembered?.email ?? typed.email };
  const leftNow = useLeftBehind();
  const leftWords = leftBehindWords(accepted?.left ?? leftNow);

  // The account has been read: remember the person, and open the page they
  // asked for.
  useEffect(() => {
    if (!meResponse || accepted !== null || phase === "form" || phase === "sending") return;
    const { user } = meResponse;
    // Somebody typed this name a moment ago, so it counts whatever it is.
    const name = signUp ? user.display_name : signatory(user, readRememberedPerson());
    const organisation = organisationShown(meResponse, organizationId);
    rememberPerson({ email: user.email, name, organisation });
    setAccepted({
      organisation,
      name,
      domain: companyDomain(user.email),
      script: name !== null && canSignInScript(name),
      left: leftNow,
      to: from,
    });
    // With a letter to sign, the address changes below, a moment later.
    if (letterCanBeSigned()) onLeaving();
    else navigate(from, { replace: true });
  }, [meResponse, organizationId, accepted, phase, signUp, leftNow, onLeaving, navigate, from]);

  // The address changes only once the layer is drawn out of reach: an effect
  // runs after that is in the page. Changed in the same step, the address was
  // the next page's a moment before the layer was marked, and a frame could be
  // drawn between the two.
  const opened = useRef(false);
  useEffect(() => {
    if (!leaving || accepted === null || opened.current) return;
    opened.current = true;
    navigate(accepted.to, { replace: true });
  }, [leaving, accepted, navigate]);

  // Already signed in: nothing to ask.
  if (meResponse && phase === "form") return <Navigate to={from} replace />;

  function change(field: FieldName, value: string) {
    setTyped((was) => ({ ...was, [field]: value }));
    setWrong((was) => was.filter(({ at }) => at !== field && at !== "form"));
  }

  function show(problems: Refusal[]) {
    flushSync(() => setWrong(problems));
    // Focus goes to the first field to put right, and otherwise stays where it is.
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }

  // The signature's face, where a letter can be signed. Asked for when a person
  // starts on the form, and again as it is sent: a password manager fills a
  // form nobody entered, and Safari does not focus a button that is clicked.
  function askForFace() {
    if (letterCanBeSigned()) askForSignatureFont();
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    askForFace();
    // Covered again as soon as it is sent.
    setSight((was) => (was === "away" ? was : "hidden"));
    const problems = problemsIn(page, values);
    if (problems.length > 0) return show(problems);

    setWrong([]);
    setPhase("sending");
    const email = values.email.trim();
    const { password } = values;
    try {
      // Not retried (retryTransient): a 503 says when to try again, after
      // longer than a retry waits, and a 429 would spend more of the limit.
      const session = signUp
        ? await register({
            email,
            password,
            organization_name: values.organisation,
            display_name: values.name,
          })
        : await login({ email, password });
      // The api set the refresh cookie; this tab keeps the access token.
      startSession(session.access_token);
    } catch (error) {
      setPhase("form");
      show([refusalOf(error)]);
      return;
    }
    await readAccount("loading");
  }

  async function readAccount(how: "loading" | "reloading") {
    setPhase(how);
    await refresh();
    if (getAccessToken() !== null) return setPhase("loaded");
    // The session is gone again, so there is nothing to read the account with.
    setPhase("form");
    show([
      {
        at: "form",
        words: "You were signed out before your account could be loaded. Please try again.",
        differs: false,
      },
    ]);
  }

  function notYou() {
    // Not while a password is on its way: it would clear the page, and the
    // person would be signed in all the same.
    if (phase !== "form") return;
    forgetPerson();
    flushSync(() => {
      setEntry(null);
      setWrong([]);
      setTyped((was) => ({ ...was, email: "", password: "" }));
    });
    // The button is gone, and the email is what this page asks for now.
    (form.current?.elements.namedItem("email") as HTMLElement | null)?.focus();
  }

  const refused = wrong.find((problem) => problem.at === "form");
  const errorAt = (field: FieldName) => wrong.find(({ at }) => at === field)?.words;
  const emailTaken = wrong.some((problem) => problem.at === "email" && problem.taken);
  const busy = phase !== "form";
  const notLoaded =
    accepted === null && (phase === "reloading" || (phase === "loaded" && meResponse === null));

  const title = signUp
    ? "Create your organisation"
    : remembered === null
      ? "Sign in"
      : greeting(remembered.name === null ? null : firstName(remembered.name));

  const known = signUp
    ? { organisation: typed.organisation.trim() || null, name: typed.name.trim() || null }
    : { organisation: remembered?.organisation ?? null, name: remembered?.name ?? null };

  return (
    <div className="sign-in__inside" inert={leaving}>
      {/* The page under the letter has a title of its own. */}
      {!leaving && <TabTitle page={signUp ? "Create your organisation" : "Sign in"} />}
      <div className="sign-in__desk" aria-hidden="true">
        <Letter
          organisation={accepted === null ? known.organisation : accepted.organisation}
          name={accepted === null ? known.name : accepted.name}
          domain={accepted === null ? companyDomain(values.email) : accepted.domain}
          cover={
            accepted !== null || sight === "away" ? "none" : sight === "shown" ? "peek" : "covered"
          }
          differs={refused?.differs ?? false}
          signed={leaving}
          script={accepted?.script ?? false}
        />
      </div>
      <div className="sign-in__panel">
        <Wordmark />
        <main className="sign-in__main">
          <h1 className="sign-in__title">{title}</h1>
          {remembered !== null && (
            <p className="sign-in__who">
              <span>{remembered.email}</span>
              {!notLoaded && (
                <Button variant="text" onClick={notYou}>
                  Not you?
                </Button>
              )}
            </p>
          )}
          {/* It does not say who. */}
          {someoneElse && (
            <Notice variant="info" status>
              You were signed out of this tab because someone else signed in on this browser.
            </Notice>
          )}
          {/* The files the session's end stopped (uploads/leftBehind.ts). */}
          {leftWords.length > 0 && (
            <Notice variant="info" status>
              {leftWords.join(" ")}
            </Notice>
          )}
          {notLoaded ? (
            <AccountNotLoaded
              busy={phase === "reloading"}
              onTryAgain={() => void readAccount("reloading")}
            />
          ) : (
            // noValidate: the browser's own messages are not in the page's words.
            <form
              ref={form}
              className="sign-in__form"
              noValidate
              onSubmit={(event) => void send(event)}
              onFocus={askForFace}
            >
              {signUp && (
                <>
                  <TextField
                    label="Organisation name"
                    name="organisation"
                    autoComplete="organization"
                    placeholder="As it appears on your bids"
                    value={typed.organisation}
                    error={errorAt("organisation")}
                    onChange={(event) => change("organisation", event.target.value)}
                  />
                  <TextField
                    label="Your name"
                    name="name"
                    autoComplete="name"
                    value={typed.name}
                    error={errorAt("name")}
                    onChange={(event) => change("name", event.target.value)}
                  />
                </>
              )}
              {remembered === null ? (
                <TextField
                  label={signUp ? "Work email" : "Email"}
                  name="email"
                  type="email"
                  autoComplete={signUp ? "email" : "username"}
                  value={typed.email}
                  error={
                    emailTaken ? (
                      <>
                        {errorAt("email")}{" "}
                        {/* With the email, so it is not typed twice. In the
                            state and not the address, which is kept and shared. */}
                        <Link to="/sign-in" state={{ ...onward, email: typed.email.trim() }}>
                          Sign in instead
                        </Link>
                      </>
                    ) : (
                      errorAt("email")
                    )
                  }
                  onChange={(event) => change("email", event.target.value)}
                />
              ) : (
                // For a password manager, which pairs the password with it.
                <input
                  type="email"
                  name="email"
                  autoComplete="username"
                  value={remembered.email}
                  readOnly
                  hidden
                />
              )}
              <PasswordField
                label="Password"
                name="password"
                autoComplete={signUp ? "new-password" : "current-password"}
                value={typed.password}
                help={signUp ? newPasswordHelp(typed.password) : undefined}
                error={errorAt("password")}
                sight={sight}
                onSight={setSight}
                onChange={(event) => change("password", event.target.value)}
              />
              {refused !== undefined && (
                <Notice variant="failed" alert>
                  {refused.words}
                </Notice>
              )}
              <Button
                type="submit"
                variant="primary"
                busy={busy}
                busyLabel={signUp ? "Creating..." : "Signing in..."}
              >
                {signUp ? "Create organisation" : "Sign in"}
              </Button>
              {signUp ? (
                <p className="sign-in__other">
                  You'll be its admin. Already have an account?{" "}
                  <Link to="/sign-in" state={onward}>
                    Sign in
                  </Link>
                </p>
              ) : (
                remembered === null && (
                  <p className="sign-in__other">
                    New to TenderOS?{" "}
                    <Link to="/sign-up" state={onward}>
                      Create an organisation
                    </Link>
                  </p>
                )
              )}
            </form>
          )}
        </main>
      </div>
    </div>
  );
}

function TabTitle({ page }: { page: string }) {
  usePageTitle(page);
  return null;
}

// The password was right, so the person is signed in, but the page has no
// account to go on with. Asking for the password again would not help.
function AccountNotLoaded({ busy, onTryAgain }: { busy: boolean; onTryAgain: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  // It takes the place of the button that was just pressed.
  useEffect(() => button.current?.focus(), []);
  return (
    <div className="sign-in__form">
      <Notice variant="failed" alert>
        You are signed in, but TenderOS could not load your account.
      </Notice>
      <Button
        ref={button}
        variant="primary"
        busy={busy}
        busyLabel="Trying again..."
        onClick={onTryAgain}
      >
        Try again
      </Button>
    </div>
  );
}
