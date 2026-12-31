import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { apiGet, apiSend } from "./bid.js";

// One person in an organization's library, put there through the api by whoever is
// signed in on the page: a résumé read, and the profile verified for bids. TenderOS
// can then name them as proof, and stops counting them while they are archived. The
// screens that do this for a person are golden-path.spec.ts's.

export const RESUME = "resume_dana_whitfield.docx";
const FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../data/synthetic/tender_a",
  RESUME,
);

export interface KnownPerson {
  archive: () => Promise<void>;
  bringBack: () => Promise<void>;
}

type Batch = { id: string; total_items: number; completed_items: number; failed_items: number };
type Item = { target_knowledge_item_id: string | null };

export async function addToLibrary(page: Page): Promise<KnownPerson> {
  const { organization_id: organization } = (
    await apiGet<{ memberships: { organization_id: string }[] }>(page, "/auth/me")
  ).memberships[0];
  const buffer = await readFile(FILE);
  const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const { id: batch } = await apiSend<Batch>(
    page,
    "POST",
    `/organizations/${organization}/knowledge/import-batches/resumes`,
    { multipart: { files: { name: RESUME, mimeType, buffer } } },
  );
  await expect
    .poll(
      async () => {
        const now = await apiGet<Batch>(page, `/knowledge/import-batches/${batch}`);
        return [now.total_items, now.completed_items, now.failed_items];
      },
      { timeout: 120_000, message: "the résumé is read" },
    )
    .toEqual([1, 1, 0]);
  const [item] = await apiGet<Item[]>(page, `/knowledge/import-batches/${batch}/items`);
  const person = item.target_knowledge_item_id!;
  await apiSend(page, "POST", `/employees/${person}/verify`, { data: { eligible_for_bid: true } });

  const mark = (status: string) => async () => {
    await apiSend(page, "PATCH", `/knowledge/${person}`, { data: { status } });
  };
  return { archive: mark("archived"), bringBack: mark("active") };
}
