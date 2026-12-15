import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Screenshots for a review, from apps/web against the running stack:
//
//   npm run shots -- <folder> <spec> [<spec> ...]
//   npm run shots -- pr66 harness.spec.ts
//
// It runs those specs with HARNESS_SHOTS set, so that checkState (checks.ts)
// saves every state it checks in light and dark, at 1440 and 380 px. The
// images are then the states that were checked, not a second set of pages.
// Output, none of it tracked by git:
//   .playwright-mcp/screens-review/<folder>/screens/        the images, INDEX.txt
//   .playwright-mcp/screens-review/<folder>/<folder>-screens.zip

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "../..");
const [name, ...specs] = process.argv.slice(2);

if (!/^[a-z0-9][a-z0-9-]*$/.test(name ?? "") || specs.length === 0) {
  console.error("usage: npm run shots -- <folder> <spec> [<spec> ...]");
  process.exit(2);
}

const review = resolve(web, "../../.playwright-mcp/screens-review", name);
const screens = join(review, "screens");
const zip = join(review, `${name}-screens.zip`);

// This script's own output from an earlier run, and nothing else.
rmSync(screens, { recursive: true, force: true });
rmSync(zip, { force: true });

const playwright = join(web, "node_modules/@playwright/test/cli.js");
const run = spawnSync(process.execPath, [playwright, "test", ...specs], {
  cwd: web,
  stdio: "inherit",
  env: { ...process.env, HARNESS_SHOTS: screens },
});
if (run.status !== 0) {
  console.error("The specs did not pass, so there is no zip. Any images are in", screens);
  process.exit(run.status ?? 1);
}

const index = join(screens, "INDEX.txt");
if (!existsSync(index)) {
  console.error("These specs check no registered state, so nothing was saved:", specs.join(", "));
  process.exit(1);
}
const rows = readFileSync(index, "utf8").trimEnd().split("\n").sort();
writeFileSync(index, ["file\tscreen\tstate\ttheme\twidth (px)", ...rows].join("\n") + "\n");
console.log(`${rows.length} images in ${screens}`);

// Windows has a tar that writes zip files. Elsewhere the folder is the result.
if (process.platform === "win32") {
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  const packed = spawnSync(tar, ["-a", "-c", "-f", zip, "-C", review, "screens"], {
    stdio: "inherit",
  });
  if (packed.status !== 0) {
    console.error("The images are saved, but the zip failed.");
    process.exit(1);
  }
  console.log(zip);
} else {
  console.log("No zip on this system: send the folder.");
}
