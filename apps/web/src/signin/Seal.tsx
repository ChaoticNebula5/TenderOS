import { sealInitials, sealRing } from "./sealRing";

// The rubber seal on the letter: the organisation's name round a ring and its
// initials in the middle (sealRing.ts has the words of both). The filter makes
// the ink uneven, as a stamp leaves it. Drawn in units of a 120 by 120 box;
// Letter.css gives its size and its colour.
//
// The ids are fixed: there is one letter on a page.

export function Seal({ organisation }: { organisation: string }) {
  const ring = sealRing(organisation);
  return (
    <svg className="letter__seal" viewBox="0 0 120 120">
      <defs>
        <path id="seal-ring" d="M17 60a43 43 0 1 1 86 0a43 43 0 1 1-86 0" />
        <filter id="seal-ink" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.55"
            numOctaves="2"
            seed="8"
            result="noise"
          />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.5" result="edges" />
          <feColorMatrix
            in="noise"
            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.4 2.75"
            result="thin"
          />
          <feComposite in="edges" in2="thin" operator="in" />
        </filter>
      </defs>
      <g filter="url(#seal-ink)" fill="currentColor">
        <circle cx="60" cy="60" r="57" fill="none" stroke="currentColor" strokeWidth="2.4" />
        <circle cx="60" cy="60" r="36" fill="none" stroke="currentColor" strokeWidth="1.3" />
        {ring !== null && (
          <text className="letter__ring">
            <textPath href="#seal-ring" textLength="268">
              {ring}
            </textPath>
          </text>
        )}
        <text className="letter__initials" x="60" y="68.5" textAnchor="middle">
          {sealInitials(organisation)}
        </text>
      </g>
    </svg>
  );
}
