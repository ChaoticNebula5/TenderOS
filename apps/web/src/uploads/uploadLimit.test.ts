import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ACCEPTED_EXTENSIONS,
  MAX_FILE_BYTES,
  MULTIPART_ALLOWANCE_BYTES,
  UPLOAD_LIMIT_MB,
} from "./uploadLimit";

// The web app's upload limit is one setting (uploadLimit.ts), and it must be
// the api's. Read from the backend's and nginx's own files, as
// tests/unit/test_web_proxy_config.py reads nginx's, so a change on one side
// fails here until the other follows.

const WEB = process.cwd();
const REPO = join(WEB, "../..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");

describe("the upload limit", () => {
  it("is the api's max_upload_size_mb", () => {
    const config = read("packages/tenderos_backend/src/tenderos_backend/core/config.py");
    const found = config.match(/^\s*max_upload_size_mb:\s*int\s*=\s*(\d+)\s*$/m);
    expect(found, "max_upload_size_mb is in the backend's settings").not.toBeNull();
    expect(UPLOAD_LIMIT_MB).toBe(Number(found![1]));
  });

  it("is under nginx's, which is one more, so nginx never answers first", () => {
    const nginx = read("apps/web/nginx.conf");
    const api = nginx.slice(nginx.indexOf("location /api/ {"));
    const block = api.slice(0, api.indexOf("\n    }"));
    expect(block.match(/client_max_body_size (\d+)m;/)?.[1]).toBe(String(UPLOAD_LIMIT_MB + 1));
  });

  it("leaves room for the form round the file, and a little more than was measured", () => {
    expect(MAX_FILE_BYTES + MULTIPART_ALLOWANCE_BYTES).toBe(UPLOAD_LIMIT_MB * 1024 * 1024);
    // 990 bytes measured for a 255-character name of three-byte characters.
    expect(MULTIPART_ALLOWANCE_BYTES).toBeGreaterThanOrEqual(990 * 4);
  });

  it("takes only types the api reads", () => {
    const route = read("apps/api/src/tenderos_api/routes/documents.py");
    const table = route.slice(route.indexOf("_ALLOWED_TYPES: dict"), route.indexOf("\n}\n"));
    const served = [...table.matchAll(/^\s{4}"(\.\w+)":/gm)].map((m) => m[1]);
    expect(served).toEqual(expect.arrayContaining([...ACCEPTED_EXTENSIONS]));
    // .csv is taken by the route and cannot be read (KNOWN_LIMITATIONS.md).
    expect(served).toContain(".csv");
    expect(ACCEPTED_EXTENSIONS).not.toContain(".csv");
  });

  it("is the one DESIGN.md's drop zone gives", () => {
    const zone = read("DESIGN.md").split("### Drop zone")[1]?.split("\n### ")[0] ?? "";
    // Written with a non-breaking space, as the app shows it (uploadWords.ts).
    const said = [...zone.matchAll(/up to (\d+)&nbsp;MB each/g)].map((m) => Number(m[1]));
    expect(said.length).toBeGreaterThan(0);
    expect(said.every((mb) => mb === UPLOAD_LIMIT_MB)).toBe(true);
  });
});

// Anything left behind when the limit changes: a size written into the app's
// own code instead of read from uploadLimit.ts. Tests may write sizes; they
// fail on their own when the limit moves.
describe("a size written anywhere else in the app", () => {
  // A space, a non-breaking one (\s holds it), the &nbsp; of JSX, or none.
  const WRITTEN = [/\d(?:\s|&nbsp;)?MB\b/, /\d+\s*\*\s*1024\s*\*\s*1024/, /\b5242\d{4}\b/];

  function sourceFiles(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(?:tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  it("is not there", () => {
    const files = sourceFiles(join(WEB, "src"));
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((path) => {
      const name = relative(WEB, path).replace(/\\/g, "/");
      if (name === "src/uploads/uploadLimit.ts") return [];
      const text = readFileSync(path, "utf8");
      return WRITTEN.filter((pattern) => pattern.test(text)).map((p) => `${name}: ${p}`);
    });
    expect(found).toEqual([]);
  });

  it.each([
    "up to 50 MB each",
    "up to 50\u00a0MB each",
    "up to 50&nbsp;MB each",
    // The escape as written in a source file: its "0MB" is found.
    "up to 50\\u00a0MB each",
    "50MB",
    "50 * 1024 * 1024",
    "52428800",
  ])("would be found in %j", (text) => {
    expect(WRITTEN.some((pattern) => pattern.test(text))).toBe(true);
  });
});
