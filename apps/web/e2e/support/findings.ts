// What the screen checks report, and the rules for setting a finding aside.
// Pure: no page and no browser, so findings.test.ts drives it under vitest.
// checks.ts produces findings; screens.ts declares the exceptions.

export type Check = "axe" | "width" | "keyboard" | "dialog" | "disclosure" | "motion" | "csp";

export type Finding = {
  check: Check;
  // The rule broken: axe's own rule id, or this harness's name for its own.
  // A result axe could not decide has " (undecided)" after the id, so an
  // exception for one never hides the other.
  rule: string;
  // Where: a CSS selector, or a tab stop's role and name.
  target: string;
  // One sentence a person can act on.
  sentence: string;
  // The theme and width it was seen at, for the checks that run at several.
  seenAt?: string;
};

// Sets aside one finding on one state of one screen. There is no way to
// switch a rule off for every screen: each exception names the rule and the
// target, says why, and gives the date the reason was approved.
export type ScreenException = {
  state: string;
  check: Check;
  rule: string;
  target: string;
  reason: string;
  approved: string;
};

function matches(exception: ScreenException, finding: Finding): boolean {
  return (
    exception.check === finding.check &&
    exception.rule === finding.rule &&
    exception.target === finding.target
  );
}

// The findings no exception covers, plus a finding for each exception that
// covered nothing: once a problem is gone, its exception has to go too, or it
// would hide the problem's return.
export function applyExceptions(
  findings: readonly Finding[],
  exceptions: readonly ScreenException[],
): Finding[] {
  const left = findings.filter((finding) => !exceptions.some((e) => matches(e, finding)));
  const stale = exceptions
    .filter((exception) => !findings.some((finding) => matches(exception, finding)))
    .map((exception): Finding => ({
      check: exception.check,
      rule: exception.rule,
      target: exception.target,
      sentence: `The exception approved on ${exception.approved} no longer matches anything. Remove it from the registry.`,
    }));
  return [...left, ...stale];
}

// One line per problem. The same problem seen at several themes or widths is
// one line that lists them all.
export function formatFindings(where: string, findings: readonly Finding[]): string {
  const lines = new Map<string, string[]>();
  for (const finding of findings) {
    const line = `${finding.check} ${finding.rule} at ${finding.target}: ${finding.sentence}`;
    const seen = lines.get(line) ?? [];
    if (finding.seenAt !== undefined) seen.push(finding.seenAt);
    lines.set(line, seen);
  }
  const count = lines.size === 1 ? "1 finding" : `${lines.size} findings`;
  return [
    `${where}: ${count}`,
    ...[...lines].map(([line, seen]) =>
      seen.length > 0 ? `  ${line} (${seen.join(", ")})` : `  ${line}`,
    ),
  ].join("\n");
}

// The verdict on one state: throws with the whole list, unless every finding
// is covered by an exception for this state of this screen.
export function failOnFindings(
  screen: { name: string; exceptions: readonly ScreenException[] },
  stateId: string,
  findings: readonly Finding[],
): void {
  const exceptions = screen.exceptions.filter((exception) => exception.state === stateId);
  const left = applyExceptions(findings, exceptions);
  if (left.length > 0) throw new Error(formatFindings(`${screen.name}, ${stateId}`, left));
}

// A tab stop's name in the registry's form, 'button "Log in" [pressed]', from
// the first line of Playwright's aria snapshot of the focused element. The
// snapshot also carries a field's value ('textbox "Password": ...'); it is
// dropped here, because these names end up in failure messages and reports.
export function stopName(ariaSnapshot: string): string {
  const firstLine = ariaSnapshot.split("\n")[0].trim();
  // A line YAML would misread is wrapped in single quotes, with '' for '.
  const quoted = /^- '((?:[^']|'')*)'/.exec(firstLine);
  const line = quoted ? `- ${quoted[1].replace(/''/g, "'")}` : firstLine;
  const parts = /^- ([a-z]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]+\])*)/.exec(line);
  if (!parts) return "(no role or name)";
  return [parts[1], parts[2]].filter(Boolean).join(" ") + parts[3];
}

// Where the Tab path first leaves the one the registry declares, as a
// sentence, or null when they are the same.
export function firstDifference(
  expected: readonly string[],
  actual: readonly string[],
): string | null {
  const length = Math.max(expected.length, actual.length);
  for (let i = 0; i < length; i++) {
    if (expected[i] === actual[i]) continue;
    const said = expected[i] ?? "the end of the page";
    const got = actual[i] ?? "the end of the page";
    return `Tab stop ${i + 1} is ${got}; the registry says ${said}.`;
  }
  return null;
}
