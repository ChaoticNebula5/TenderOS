import { useState } from "react";
import { formatLetterDate } from "../format/date";
import { Seal } from "./Seal";
import "./Letter.css";

// The letter of bid beside the sign-in form: a picture of what a bidder signs,
// made up but for the person's own name and organisation (DESIGN.md, "Sign in
// and sign up"). It follows the form and says nothing the form does not, so the
// whole of it is hidden from a screen reader (SignInScreen.tsx).
//
// The price is the same for everyone and is nobody's.

export interface LetterProps {
  // Null while not known: a dotted line is left for it.
  organisation: string | null;
  name: string | null;
  // The bidder's own domain, from the work email (companyDomain.ts).
  domain: string | null;
  // The price is covered while the person is in the password field, and seen
  // through the cover while they look at the password.
  cover: "none" | "covered" | "peek";
  // The password did not match.
  differs: boolean;
  // Accepted: the name is signed, then the seal is stamped.
  signed: boolean;
  // The name can be written in the signature's own face (signatureFont.ts).
  script: boolean;
}

export function Letter({
  organisation,
  name,
  domain,
  cover,
  differs,
  signed,
  script,
}: LetterProps) {
  const [date] = useState(() => formatLetterDate());
  const covered = cover === "none" ? "letter__price" : `letter__price letter__price--${cover}`;
  return (
    <div className={signed ? "letter letter--signed" : "letter"}>
      {/* The sheet under it. An element of its own: behind a pseudo-element, the
          contrast of the letter's text cannot be checked (e2e/support/checks.ts). */}
      <div className="letter__under" />
      <div className="letter__sheet">
        <div className="letter__text">
          <div className="letter__head">
            {organisation === null ? (
              <span className="letter__blank letter__blank--head" />
            ) : (
              <span
                className={long(organisation) ? "letter__from letter__from--long" : "letter__from"}
              >
                {organisation}
              </span>
            )}
            <span className="letter__small letter__domain">{domain}</span>
          </div>
          <div className="letter__small letter__line">
            <span>Form 1, letter of bid</span>
            <span>{date}</span>
          </div>
          <p>To the Tender Inviting Authority,</p>
          <p>
            Having examined the tender documents, we offer to carry out the work in full for a total
            bid price of
            <span className="letter__sum">
              <span className={covered}>₹3,48,75,000</span>
            </span>
            <span className={covered}>
              rupees three crore forty-eight lakh seventy-five thousand only.
            </span>
          </p>
          <p>
            We confirm that everything stated in this bid is true, and that each answer is supported
            by the page it names.
          </p>
          <div className="letter__small letter__sign">
            <div>
              <div className="letter__pad">
                <span
                  className={`letter__pen ${penSize(name)}${script ? " letter__pen--script" : ""}`}
                >
                  {/* Written only as it is signed: before that the browser would
                      fetch the face for a name nobody sees. */}
                  {signed && name}
                </span>
                {differs && <span className="letter__differs">SIGNATURE DIFFERS</span>}
              </div>
              Authorised signatory
              <div className="letter__name">
                {name === null ? <span className="letter__blank" /> : name}
              </div>
            </div>
            <div className="letter__stamp">
              <span className="letter__stamp-here">Seal of the bidder</span>
              {organisation !== null && <Seal organisation={organisation} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const lengthOf = (text: string) => [...text].length;

const long = (organisation: string) => lengthOf(organisation) > 30;

// A longer name is written smaller, then on more than one line.
function penSize(name: string | null): string {
  const length = lengthOf(name ?? "");
  if (length <= 12) return "letter__pen--short";
  if (length <= 20) return "letter__pen--medium";
  if (length <= 44) return "letter__pen--long";
  return "letter__pen--longest";
}
