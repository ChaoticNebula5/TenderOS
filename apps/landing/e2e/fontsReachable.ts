import { readFileSync } from "node:fs";
import { FONT_HOSTS, NO_FONTS } from "./support.ts";

// Runs once, before any browser test. The page takes its fonts from Google, and in a
// fallback font every line breaks elsewhere, so a run without them says nothing about
// the page. It stops here, with that as its message, instead of in some test's layout.
// open() in support.ts asks again for every page, for a host that fails during the run.

const LIMIT = 15_000;

export default async function fontsReachable(): Promise<void> {
  const href = /href="(https:\/\/fonts\.googleapis\.com[^"]+)"/.exec(
    readFileSync("index.html", "utf8"),
  )?.[1];
  if (!href) throw new Error("index.html has no Google Fonts stylesheet.");
  try {
    const css = await get(href.replaceAll("&amp;", "&"));
    const font = /url\((https:\/\/fonts\.gstatic\.com[^)]+)\)/.exec(css)?.[1];
    if (!font) throw new Error(`the stylesheet names no file on ${FONT_HOSTS[1]}`);
    await get(font);
  } catch (error) {
    throw new Error(`${NO_FONTS} ${reason(error)}`, { cause: error });
  }
}

async function get(url: string): Promise<string> {
  const { host } = new URL(url);
  // A timer of its own, not AbortSignal.timeout(): that one does not keep Node running,
  // and a run that only waits on it ends with no test run and no error.
  const stop = new AbortController();
  const limit = setTimeout(
    () => stop.abort(new Error(`no answer in ${LIMIT / 1000} s`)),
    LIMIT,
  );
  try {
    const answer = await fetch(url, { signal: stop.signal });
    if (!answer.ok) throw new Error(`answered ${answer.status}`);
    return await answer.text();
  } catch (error) {
    throw new Error(`${host}: ${reason(error)}`, { cause: error });
  } finally {
    clearTimeout(limit);
  }
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
