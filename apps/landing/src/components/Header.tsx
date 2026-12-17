import { els } from "../world/store";
import { toggleFace, toggleTheme } from "../world/theme";

/**
 * Fixed header. The frame loop writes the chapter number and name into #where, and
 * theme.ts rewrites the theme button's icon and name, so React renders this once and
 * never again. The button is not a link, so it stands outside <nav>.
 */
export function Header() {
  const { icon, name } = toggleFace();
  return (
    <header>
      <a className="mark" href="#top">
        Tender<span>OS</span>
      </a>
      <p id="where" aria-live="polite">
        <b
          ref={(el) => {
            els.whereN = el;
          }}
        >
          1
        </b>
        <span
          ref={(el) => {
            els.whereT = el;
          }}
        >
          Overview
        </span>
      </p>
      <nav>
        <a href="#pack">Analysis</a>
        <a href="#proof">Evidence</a>
        <a href="#stress">Impact</a>
      </nav>
      <button
        id="th"
        type="button"
        aria-label={name}
        onClick={toggleTheme}
        ref={(el) => {
          els.themeBtn = el;
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d={icon}
            ref={(el) => {
              els.themeIcon = el;
            }}
          />
        </svg>
      </button>
    </header>
  );
}
