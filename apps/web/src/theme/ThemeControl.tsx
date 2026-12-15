import { SegmentedControl } from "../components/ui/SegmentedControl";
import type { Segment } from "../components/ui/SegmentedControl";
import { chooseTheme, useThemeChoice } from "./themeChoice";
import type { ThemeChoice } from "./themeChoice";

const THEMES: readonly Segment<ThemeChoice>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

// The theme, wherever it can be chosen. Choosing one applies at once.
export function ThemeControl() {
  return (
    <SegmentedControl
      label="Theme"
      hint="System follows your device. Kept in this browser."
      segments={THEMES}
      value={useThemeChoice()}
      onChange={chooseTheme}
    />
  );
}
