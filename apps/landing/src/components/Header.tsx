import { NAV } from "../data/chapters";
import { els } from "../world/store";
import { toggleFace, toggleTheme } from "../world/theme";

/**
 * Fixed header. The frame loop marks the link of the chapter on screen with
 * aria-current, and theme.ts rewrites the theme button's icon and name, so React
 * renders this once and never again. The button is not a link, so it stands outside
 * <nav>.
 */
export function Header() {
  const { icon, name } = toggleFace();
  return (
    <header>
      <a className="mark" href="#top">
        Tender<span>OS</span>
      </a>
      <nav>
        {NAV.map(({ ch, href, name }) => (
          <a
            key={ch}
            href={href}
            ref={(el) => {
              if (el) els.navLink[ch] = el;
            }}
          >
            {name}
          </a>
        ))}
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
