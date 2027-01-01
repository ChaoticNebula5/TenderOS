import { useCan } from "../auth/useCan";

// Who may change which item of the library, for the two old pages that list all of
// them (TalentLibrary.tsx, KnowledgeSelections.tsx). The api decides by the item
// (knowledge_service.manage_action_for); this only keeps a control it would refuse
// off the page.

const PEOPLES: ReadonlySet<string> = new Set(["employee", "certification"]);
const COMPANY_DOCUMENT = "company_document";

export interface LibraryRoles {
  // The capability statement, and the projects and capabilities read from it.
  managesCompanyPapers: boolean;
  // May change its status here.
  maySetStatus: (itemType: string) => boolean;
  // May choose it for a bid.
  mayChoose: (itemType: string) => boolean;
}

export function useLibraryRoles(): LibraryRoles {
  const people = useCan("manage_people_records");
  const company = useCan("manage_company_papers");
  const money = useCan("manage_money_papers");
  return {
    managesCompanyPapers: company,
    // A company document has a way of its own to be archived, and the api refuses
    // this one for every role. People's items stay as they were.
    maySetStatus: (itemType) => itemType !== COMPANY_DOCUMENT && (PEOPLES.has(itemType) || company),
    mayChoose: (itemType) => {
      if (PEOPLES.has(itemType)) return people;
      // The list does not say whether it is one of the money papers, which need the
      // other action, so this takes both.
      return itemType === COMPANY_DOCUMENT ? company && money : company;
    },
  };
}
