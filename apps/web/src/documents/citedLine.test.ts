import { describe, expect, it } from "vitest";
import { citedLine } from "./citedLine";

// citedLine.ts is held to what it was measured at: no wrong line, and no fewer
// found. Three sets, and then the checks.
//
// The first is the repo's synthetic tender, as its own parser and chunker cut
// it, without the codes planted in it. Each requirement is there as its page has
// it and in other words, which were written for this test and are not what the
// reading step wrote.
//
// The second was made up after the rule was chosen and before it was run on it,
// with traps in it. Every name and number there is invented.
//
// The third was written by somebody else, who had not written the rule. It is
// the hardest of the three: the rule found fewer than 7 in 10 of its lines
// before it read numbers in words and short plurals, and finds 86 in 100 since.
// So the first two say too much for the rule, and the third is the one to quote.

// ---------------------------------------------------------------- the synthetic tender

// The sentence on the page, and the same in other words.
const SENTENCES: Readonly<Record<string, readonly [string, string]>> = {
  "001": [
    "The platform shall integrate with the Authority's Active Directory for single sign-on.",
    "Single sign-on must work with the Authority's existing Active Directory.",
  ],
  "002": [
    "The bidder must hold a valid tax clearance certificate issued within the last twelve months.",
    "Hold a tax clearance certificate that is valid and was issued in the last 12 months.",
  ],
  "003": [
    "The bidder is required to demonstrate at least three comparable projects delivered in the past five years.",
    "Show three or more comparable projects completed within the last five years.",
  ],
  "004": [
    "Support for a dark-mode user interface is preferred but not required for this engagement.",
    "A dark mode for the user interface is preferred, not required.",
  ],
  "005": [
    "Pricing shall remain fixed for the full twelve-month contract term, with no mid-term escalation clauses.",
    "Prices stay fixed for the whole twelve-month term without mid-term escalation.",
  ],
  "006": [
    "A volume discount schedule for optional add-on modules is desirable.",
    "Offer a schedule of volume discounts for the optional add-on modules.",
  ],
  "007": [
    "Proposals must be submitted no later than 31 March 2026 at 17:00 local time.",
    "Submit the proposal by 31 March 2026, 17:00 local time.",
  ],
  "008": [
    "Late submissions shall not be considered under any circumstances whatsoever.",
    "Proposals received late are not considered.",
  ],
  "009": [
    "The successful bidder will be responsible for maintaining professional indemnity insurance of at least 1,000,000 for the contract duration.",
    "Maintain professional indemnity insurance of 1,000,000 or more throughout the contract.",
  ],
  "010": [
    "Where possible, the proposed team should include a certified project manager, though this is not a precondition for evaluation.",
    "The team should have a certified project manager where possible.",
  ],
  "011": [
    "The bidder must assign a dedicated technical lead who is available for the full duration of the engagement.",
    "Assign a dedicated technical lead for the whole engagement.",
  ],
  "012": [
    "All personal data processed under this contract must comply with applicable data-protection legislation.",
    "Comply with data-protection law when processing personal data.",
  ],
  "013": [
    "Bidders may optionally propose an accelerated delivery timeline if it does not compromise quality.",
    "An accelerated delivery timeline may be proposed if quality is not affected.",
  ],
  "014": [
    "The vendor shall not be required to provide on-site support outside standard business hours.",
    "On-site support outside business hours is not required.",
  ],
  "015": [
    "The solution must, at a minimum, support concurrent access for five hundred named users.",
    "Support at least five hundred named users at the same time.",
  ],
  "016": [
    "The bidder shall not have been subject to a debarment decision by any public authority within the past five years.",
    "No public authority may have debarred the bidder in the past five years.",
  ],
  "017": [
    "All prices quoted shall be inclusive of applicable duties and shall be denominated in USD.",
    "Quote prices in USD, with duties included.",
  ],
  "018": [
    "Additional case studies beyond the required minimum are welcome but will not affect the technical score.",
    "More case studies than the minimum may be sent, but do not change the technical score.",
  ],
  "019": [
    "Clause 4.1: The system shall support single sign-on via SAML 2.0 for all administrative users.",
    "Administrative users sign in through SAML 2.0 single sign-on.",
  ],
  "020": [
    "Clause 4.2: The platform must maintain 99.5% uptime measured monthly, excluding scheduled maintenance windows.",
    "Keep monthly uptime at 99.5% or better, not counting scheduled maintenance.",
  ],
  "021": [
    "Clause 4.3: The solution is required to provide a sandbox environment for user acceptance testing prior to go-live.",
    "Provide a sandbox for user acceptance testing before go-live.",
  ],
  "022": [
    "Clause 4.4: Data exports will be available in both CSV and JSON formats.",
    "Export data as CSV and as JSON.",
  ],
  "023": [
    "Clause 4.5: The vendor may support a phased migration of legacy records over no more than three release cycles.",
    "Legacy records may be migrated in phases over at most three release cycles.",
  ],
  "024": [
    "Clause 4.6: The platform is encouraged to offer a dark-mode display option for the end-user interface.",
    "Offer a dark-mode option in the end-user interface.",
  ],
  "025": [
    "Clause 5.1: The bidder is required to assign a dedicated project manager who remains in place for the contract's first twelve months.",
    "Keep a dedicated project manager in place for the first twelve months of the contract.",
  ],
  "026": [
    "Clause 5.2: Each key personnel substitution will be accompanied by a CV of equivalent or greater experience.",
    "Send a CV of equal or greater experience with every substitution of key personnel.",
  ],
  "027": [
    "Clause 5.3: The bidder shall maintain a minimum of two certified database administrators on the account team throughout delivery.",
    "Keep at least two certified database administrators on the account team during delivery.",
  ],
  "028": [
    "Clause 5.4: Subcontracted staff must undergo the same background-check process as direct employees.",
    "Subcontractors' staff go through the same background checks as employees.",
  ],
  "029": [
    "Clause 5.5: The bidder may offer an optional on-site training day for the Authority's staff during handover.",
    "An on-site training day during handover may be offered to the Authority's staff.",
  ],
  "030": [
    "Clause 5.6: A staffing contingency plan for key-role absence longer than two weeks is encouraged to be included.",
    "Include a contingency plan for key roles absent for more than two weeks.",
  ],
  "031": [
    "Clause 6.1: The bidder's pricing schedule shall disclose any assumptions underlying the quoted unit rates.",
    "State the assumptions behind the unit rates in the pricing schedule.",
  ],
  "032": [
    "Clause 6.2: Any price escalation after year one must be capped at the published consumer price index.",
    "Cap any price increase after the first year at the consumer price index.",
  ],
  "033": [
    "Clause 6.3: The bidder is required to itemize implementation costs separately from ongoing subscription costs.",
    "List implementation costs apart from the ongoing subscription costs.",
  ],
  "034": [
    "Clause 6.4: Late payment beyond forty-five days will accrue interest at the statutory rate.",
    "Payment later than forty-five days bears interest at the statutory rate.",
  ],
  "035": [
    "Clause 6.5: A volume discount schedule for additional user licenses may be proposed.",
    "Volume discounts on additional user licences may be proposed.",
  ],
  "036": [
    "Clause 6.6: A multi-year prepayment discount option is encouraged to be offered.",
    "Offer a discount for prepaying several years.",
  ],
  "037": [
    "Clause 7.1: The commercial proposal is required to be submitted as a separate sealed file from the technical proposal.",
    "Submit the commercial proposal in its own sealed file, separate from the technical one.",
  ],
  "038": [
    "Clause 7.2: All submission files will be named according to the naming convention specified in Appendix B.",
    "Name every submission file by the naming convention in Appendix B.",
  ],
  "039": [
    "Clause 7.3: The bidder's authorized signatory shall sign and date the cover letter.",
    "The cover letter is signed and dated by the authorised signatory.",
  ],
  "040": [
    "Clause 7.4: The bidder must provide proposal copies in both electronic and one physical hard-copy format.",
    "Provide copies of the proposal electronically and as one physical hard copy.",
  ],
  "041": [
    "Clause 7.5: A video walkthrough of the proposed solution may be submitted alongside the written proposal.",
    "A video walkthrough of the solution may go with the written proposal.",
  ],
  "042": [
    "Clause 7.6: A one-page summary of team qualifications is encouraged to be attached as an appendix.",
    "Attach a one-page summary of the team's qualifications as an appendix.",
  ],
  "043": [
    "Clause 8.1: The successful bidder shall execute a data processing agreement prior to contract commencement.",
    "Sign a data processing agreement before the contract commences.",
  ],
  "044": [
    "Clause 8.2: Intellectual property developed under this contract must vest in the Authority upon final payment.",
    "Intellectual property developed under the contract passes to the Authority on final payment.",
  ],
  "045": [
    "Clause 8.3: The bidder is required to disclose any pending litigation relevant to the services described in this RFP.",
    "Disclose pending litigation that is relevant to the services.",
  ],
  "046": [
    "Clause 8.4: Force majeure provisions will follow the standard clause published in Appendix C.",
    "Follow the standard force majeure clause in Appendix C.",
  ],
  "047": [
    "Clause 8.5: An indemnification clause exceeding the standard template may be flagged for legal review before signature.",
    "Indemnification beyond the standard template may be flagged for legal review.",
  ],
  "048": [
    "Clause 8.6: A voluntary sustainability declaration is encouraged to be included with the legal submission.",
    "Include a voluntary declaration on sustainability in the legal submission.",
  ],
  "049": [
    "Clause 9.1: The bidder is required to hold a current ISO 27001 certification or provide a remediation timeline to obtain one.",
    "Hold a current ISO 27001 certificate or give a timeline for obtaining one.",
  ],
  "050": [
    "Clause 9.2: All data at rest will be encrypted using AES-256 or an equivalent approved standard.",
    "Encrypt data at rest with AES-256 or an equivalent standard.",
  ],
  "051": [
    "Clause 9.3: The bidder shall conduct an annual third-party penetration test and share summary findings with the Authority.",
    "Have a third party do a penetration test every year and share the summary findings.",
  ],
  "052": [
    "Clause 9.4: Administrative access to production databases must be logged and retained for a minimum of one year.",
    "Log administrative access to production databases and keep the logs for at least one year.",
  ],
  "053": [
    "Clause 9.5: A dedicated security operations contact may be available outside standard business hours.",
    "A security operations contact may be available outside business hours.",
  ],
  "054": [
    "Clause 9.6: A voluntary bug-bounty program covering the delivered solution is encouraged to be described if one exists.",
    "Describe any voluntary bug-bounty program that covers the solution.",
  ],
  "055": [
    "Clause 10.1: The bidder shall identify the specific team members who will remain assigned across all phases of a multi-phase engagement.",
    "Name the team members who stay assigned through all phases of the engagement.",
  ],
  "056": [
    "Clause 10.2: The proposed delivery lead must have personally managed at least one project of similar size and sector.",
    "The delivery lead has personally managed one or more projects of similar size and sector.",
  ],
  "057": [
    "Clause 10.3: The bidder is required to disclose any contract terminated for cause within the past five years.",
    "Disclose contracts terminated for cause in the past five years.",
  ],
  "058": [
    "Clause 10.4: Evidence of experience integrating with legacy mainframe systems will be provided where claimed.",
    "Give evidence of experience with integrating legacy mainframe systems where it is claimed.",
  ],
  "059": [
    "Clause 10.5: Awards or industry recognitions relevant to similar engagements may be listed if available.",
    "Relevant awards and industry recognitions may be listed.",
  ],
  "060": [
    "Clause 10.6: A short video testimonial from a past client is encouraged to be included where consent has been obtained.",
    "Include a short video testimonial from a past client who has consented.",
  ],
  "061": [
    "Clause 11.1: The bidder is required to be currently registered as an active, legally operating entity in its jurisdiction of incorporation.",
    "Be registered as an active legal entity where the bidder is incorporated.",
  ],
  "062": [
    "Clause 11.2: The bidder will hold the minimum annual turnover threshold specified in the eligibility criteria.",
    "Meet the minimum annual turnover threshold in the eligibility criteria.",
  ],
  "063": [
    "Clause 11.3: A parent-company guarantee shall be provided where the bidding entity is a subsidiary.",
    "A subsidiary provides a guarantee from its parent company.",
  ],
  "064": [
    "Clause 11.4: The bidder must confirm there is no undisclosed common ownership with a competing bidder on this tender.",
    "Confirm there is no undisclosed common ownership with a competing bidder.",
  ],
  "065": [
    "Clause 11.5: Bidders operating as a consortium may identify a single point of contact for all correspondence.",
    "A consortium may name a single point of contact for correspondence.",
  ],
  "066": [
    "Clause 12.1: The bidder will acknowledge and accept the Authority's standard code of conduct for suppliers.",
    "Accept the Authority's code of conduct for suppliers.",
  ],
  "067": [
    "Clause 12.2: Any assumptions made in preparing the proposal shall be listed explicitly in a dedicated appendix.",
    "List the assumptions made in the proposal in a dedicated appendix.",
  ],
  "068": [
    "Clause 12.3: The bidder must confirm the proposal remains valid for at least ninety days from the submission deadline.",
    "Keep the proposal valid for ninety days or more after the submission deadline.",
  ],
  "069": [
    "Clause 12.4: A short statement of the bidder's approach to environmental sustainability is encouraged to be included.",
    "Include a short statement on environmental sustainability.",
  ],
  "070": [
    "Clause 12.5: A proposed glossary of acronyms used throughout the response should be provided for the evaluators' convenience.",
    "Provide a glossary of the acronyms used in the response.",
  ],
  "071": [
    "Amendment 1: the concurrent-user requirement in Section 4.2 is revised - the solution shall now support concurrent access for seven hundred fifty named users, superseding the original figure of five hundred.",
    "Support 750 named users at the same time, in place of the earlier five hundred.",
  ],
  "072": [
    "Amendment 1: the submission deadline in Section 3.1 is extended - proposals must now be submitted no later than 14 April 2026 at 17:00 local time.",
    "Submit by 14 April 2026, 17:00 local time, which is the extended deadline.",
  ],
  "073": [
    "Audit logs shall be retained for a minimum of one year.",
    "Keep audit logs for one year or longer.",
  ],
  "074": [
    "Audit logs shall be retained for a minimum of three years.",
    "Keep audit logs for three years or longer.",
  ],
};

// The pieces the chunker made: each a list of its lines, a requirement by its key.
// Two pieces can share a line, because the chunker lets them overlap.
const PIECES: readonly (readonly string[])[] = [
  ["RFP-2026-014 - Page 1", "001", "002", "003", "004"],
  ["RFP-2026-014 - Page 2", "005", "006", "007", "008"],
  [
    "008",
    "009",
    "Submission Checklist:",
    "[SUB-01] Signed cover letter",
    "[SUB-02] Tax clearance certificate",
    "[SUB-03] Three signed reference letters",
    "[SUB-04] Proof of professional indemnity insurance",
    "[SUB-05] Company organizational chart",
  ],
  [
    "[SUB-03] Three signed reference letters",
    "[SUB-04] Proof of professional indemnity insurance",
    "[SUB-05] Company organizational chart",
    "[SUB-06] Certificate of incorporation",
  ],
  ["RFP-2026-014 - Page 3", "010", "011", "012"],
  ["012", "013"],
  ["RFP-2026-014 - Page 4", "014", "016", "073"],
  ["RFP-2026-014 - Page 5", "030", "036", "041", "050"],
  ["050", "054", "056", "057"],
  ["057", "068", "070"],
  ["RFP-2026-014 - Page 6", "025", "032", "035", "039"],
  ["039", "048", "052", "053"],
  ["053", "062", "066"],
  ["RFP-2026-014 - Page 7", "019", "029", "033", "042"],
  ["042", "043", "046", "049"],
  ["049", "063", "064"],
  ["RFP-2026-014 - Page 8", "021", "022", "024", "027"],
  ["027", "028", "040", "059"],
  ["059", "060", "065"],
  [
    "RFP-2026-014 - Page 9",
    "Other Terms",
    "Bidders must comply with the requirements set out in Annex F, which is not enclosed with this document and is not otherwise available to bidders prior to submission.",
    "Section 5.2 references 'the standard warranty period' without stating its duration anywhere in this document or its annexures.",
  ],
  [
    "This annexure supplements the main RFP with additional technical, commercial, legal, and security requirements.",
    "015",
    "017",
    "018",
  ],
  ["018", "020", "023", "026"],
  ["026", "031", "034", "037"],
  ["037", "038", "044"],
  ["044", "045", "047"],
  ["047", "051", "055"],
  ["055", "058", "061"],
  ["061", "067", "069", "074"],
  ["AMENDMENT No. 1 TO RFP-2026-014", "071", "072"],
];

const pieces = (): { keys: ReadonlySet<string>; text: string }[] =>
  PIECES.map((lines) => ({
    keys: new Set(lines.filter((line) => line in SENTENCES)),
    text: lines.map((line) => SENTENCES[line]?.[0] ?? line).join("\n"),
  }));

// The same text with its lines broken at 80 characters, as most PDFs have it.
const wrapped = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/(?=.{81})(.{1,80}) /g, "$1\n"))
    .join("\n");

// One number of the requirement changed: "three" for "two", 31 for 64. Null when
// it has none. The clause's own number stays.
const SWAPPED: Readonly<Record<string, string>> = {
  one: "two",
  two: "three",
  three: "two",
  five: "seven",
  seven: "nine",
  twelve: "six",
  fifty: "forty",
  "forty-five": "thirty",
  ninety: "sixty",
  hundred: "thousand",
};
function withAnotherNumber(words: string): string | null {
  const own = words.replace(/^(Clause [\d.]+|Amendment 1): /, "");
  const changed = own.replace(
    /\b(forty-five|\d[\d,.:]*\d|\d|one|two|three|five|seven|twelve|fifty|ninety|hundred)\b/gi,
    (number) =>
      SWAPPED[number.toLowerCase()] ??
      number.replace(/\d/g, (digit) => String((Number(digit) + 3) % 10)),
  );
  return changed === own ? null : changed;
}

// ---------------------------------------------------------------- the made-up texts

const TEXTS = {
  experience: `4.2 Similar works
The bidder should have completed at least two similar works of value not less than
Rs. 38.40 crore each during the last seven years ending 30.11.2026. Similar work means
design, supply and commissioning of signalling for a metro or railway. The bidder shall
enclose completion certificates issued by an officer not below the rank of Executive Engineer.`,
  turnover: `4.3 Financial standing
(a) The average annual turnover of the bidder during the last three financial years shall not be less than Rs. 60 crore.
(b) The bidder shall have a positive net worth as on 31.03.2026.
(c) The solvency certificate shall not be older than six months and shall be for at least Rs. 25 crore.`,
  twins: `7.1 Response times
Critical faults shall be attended within 4 hours of being reported.
Major faults shall be attended within 24 hours of being reported.
Minor faults shall be attended within 72 hours of being reported.`,
  retention: `9.4 Logs
Audit logs shall be retained for a minimum of one year.
Audit logs shall be retained for a minimum of three years.`,
  table: `Sl. No. | Particulars | Requirement
1 | Earnest money deposit | Rs. 42,00,000 by bank guarantee
2 | Performance security | 5 per cent of the contract value
3 | Validity of bid | 120 days from the date of opening`,
  running: `any consortium partner. 5.6 The Contractor shall deploy a full time Project
Manager with a degree in engineering and 15 years of experience, a Safety Officer and at
least four signalling engineers at site at all times. 5.7 Replacement of any of these
persons shall need the prior written approval of the Engineer, and the replacement shall
have equal or better qualifi`,
  legal: `12.1 Disputes
All disputes shall be referred to a sole arbitrator appointed by the Employer. The seat
of arbitration shall be New Delhi and the language shall be English. 12.2 The
Contractor shall indemnify the Employer against all claims arising from infringement of
patents, trademarks or copyright.`,
  hindi: `३.१ निविदा की शर्तें
निविदाकर्ता के पास पिछले पाँच वर्षों में कम से कम दो समान कार्यों का अनुभव होना चाहिए।
निविदा के साथ 5 लाख रुपये की बयाना राशि बैंक गारंटी के रूप में जमा करनी होगी।
निविदा की वैधता खुलने की तिथि से 120 दिन होगी।`,
  heading: `Annexure B
Form 2
Declaration
I/We hereby declare that our firm has not been blacklisted or debarred by any Government
department or public sector undertaking as on the date of submission of this bid.
Signature of the bidder with seal`,
  site: `2.4 Site visit
Bidders are advised to visit the site before they submit the bid. The cost of the visit
shall be borne by the bidder. No claim on account of ignorance of site conditions shall
be entertained later.`,
};

// The text, the requirement, and how its line begins. Null: no line may be marked.
const CASES: readonly (readonly [keyof typeof TEXTS, string, string | null])[] = [
  [
    "experience",
    "Three similar works of at least Rs. 38.40 crore each in the last seven years",
    "The bidder should have completed",
  ],
  [
    "experience",
    "Complete two similar signalling works, each worth Rs. 38.40 crore or more, in the last seven years",
    "The bidder should have completed",
  ],
  [
    "experience",
    "Completion certificates signed by an Executive Engineer or higher must be enclosed",
    "The bidder shall enclose",
  ],
  ["experience", "Pay an earnest money deposit of Rs. 42 lakh", null],
  ["experience", "The bidder must hold ISO 9001 certification", null],
  [
    "turnover",
    "Average annual turnover of Rs. 80 crore over the last three financial years",
    "(a) The average",
  ],
  ["turnover", "Have a positive net worth on 31.03.2026", "(b) The bidder"],
  [
    "turnover",
    "Submit a solvency certificate for Rs. 25 crore, not more than six months old",
    "(c) The solvency",
  ],
  ["turnover", "Audited balance sheets of the last three years shall be enclosed", null],
  ["twins", "Attend critical faults within 4 hours", "Critical faults"],
  ["twins", "Attend critical faults within 8 hours of being reported", "Critical faults"],
  ["twins", "Attend minor faults within 24 hours", null],
  ["twins", "Attend faults within the stated hours of being reported", null],
  [
    "retention",
    "Audit logs shall be retained for a minimum of one year",
    "Audit logs shall be retained for a minimum of one year.",
  ],
  [
    "retention",
    "Keep audit logs for at least three years",
    "Audit logs shall be retained for a minimum of three years.",
  ],
  ["retention", "Audit logs shall be retained for a minimum of two years", null],
  [
    "table",
    "Give an earnest money deposit of Rs. 42,00,000 as a bank guarantee",
    "1 | Earnest money",
  ],
  [
    "table",
    "Performance security of 10 per cent of the contract value",
    "2 | Performance security",
  ],
  ["table", "The bid stays valid for 120 days from opening", "3 | Validity of bid"],
  [
    "running",
    "Deploy a full-time Project Manager who has an engineering degree and 15 years of experience",
    "5.6 The Contractor",
  ],
  ["running", "At least five signalling engineers on site at all times", "5.6 The Contractor"],
  [
    "running",
    "The Engineer approves in writing before any of these persons is replaced",
    "5.7 Replacement",
  ],
  ["legal", "Arbitration is held in New Delhi, in English", "The seat of arbitration"],
  [
    "legal",
    "Indemnify the Employer against patent, trademark and copyright claims",
    "12.2 The Contractor",
  ],
  ["legal", "Take out third-party liability insurance", null],
  ["hindi", "पिछले पाँच वर्षों में कम से कम तीन समान कार्यों का अनुभव", "निविदाकर्ता के पास"],
  ["hindi", "5 लाख रुपये की बयाना राशि बैंक गारंटी के रूप में जमा करें", "निविदा के साथ"],
  ["hindi", "निविदा 90 दिन तक वैध रहनी चाहिए", null],
  ["hindi", "Submit a bank guarantee of Rs. 5 lakh as earnest money", null],
  [
    "heading",
    "Declare that the firm has not been blacklisted or debarred by any Government department",
    "I/We hereby declare",
  ],
  ["site", "Visit the site before submitting the bid", "Bidders are advised"],
  ["site", "The bidder pays the cost of the site visit", "The cost of the visit"],
];

const madeUp = CASES.map(([text, words, line]) => ({ text: TEXTS[text], words, line }));

// ---------------------------------------------------------------- written by somebody else

// A text, and what was asked of it: a requirement, and words of the line it
// came from. Null: no line may be marked.
type Asked = readonly (readonly [words: string, line: string | null])[];

const SOMEBODY_ELSES: readonly (readonly [text: string, asked: Asked])[] = [
  [
    "1.4 Eligibility Criteria. 1.4.1 The bidder should have an average annual financial turnover of at least Rs. 30.00 Lakh during the last three years ending 31st March 2026. 1.4.2 The bidder should have satisfactorily completed three similar works each costing not less than Rs. 40.00 Lakh, or two similar works each costing not less than Rs. 60.00 Lakh, or one similar work costing not less than Rs. 80.00 Lakh.",
    [
      [
        "Average annual turnover of not less than INR 30 lakh over the past three financial years.",
        "average annual financial turnover",
      ],
      [
        "The bidder must have completed three similar works of Rs. 40 lakh each, two of Rs. 60 lakh each, or one of Rs. 80 lakh.",
        "three similar works each costing",
      ],
      ["Bidder must hold a solvency certificate of Rs. 40 lakh.", null],
    ],
  ],
  [
    "The Earnest Money Deposit (EMD) of ₹ 2,50,000/- (Rupees Two Lakh Fifty Thousand only) shall be paid online through NEFT/RTGS or as an unconditional Bank Guarantee.\nBids received without EMD shall be rejected.\nMSEs registered with NSIC are exempted from payment of EMD on production of a valid certificate.\nThe EMD of unsuccessful bidders shall be returned within 30 days of award.",
    [
      [
        "Submit an earnest money deposit of INR 250,000 by NEFT/RTGS or bank guarantee.",
        "The Earnest Money Deposit",
      ],
      [
        "Pay EMD of Rs 2,50,000 online or furnish an unconditional bank guarantee.",
        "The Earnest Money Deposit",
      ],
      [
        "MSEs claiming EMD exemption must provide a valid NSIC registration certificate.",
        "MSEs registered",
      ],
      ["A bid that does not include the EMD will be rejected.", "Bids received without"],
      ["The bidder must pay a tender fee of Rs. 5,000 online.", null],
    ],
  ],
  [
    "Service levels\nSeverity 1 incidents shall be acknowledged within 15 minutes and resolved within 4 hours.\nSeverity 2 incidents shall be acknowledged within 30 minutes and resolved within 8 hours.\nSeverity 3 incidents shall be acknowledged within 2 hours and resolved within 3 working days.\nThe Service Provider shall submit a monthly SLA report by the 5th of each month.",
    [
      ["Severity 1 incidents must be resolved within 4 hours of being raised.", "Severity 1"],
      [
        "Critical (severity 2) incidents: acknowledge in 30 minutes, resolve in 8 hours.",
        "Severity 2",
      ],
      ["Severity 3 incidents must be resolved within 5 working days.", "Severity 3"],
      ["Provide SLA reports monthly, by the 5th.", "monthly SLA report"],
      ["Incidents must be acknowledged and resolved within the stated service levels.", null],
    ],
  ],
  [
    "The solution shall be hosted in a MeitY empanelled data centre located in India. Data at rest shall be encrypted using AES-256 or\nhigher, and data in transit shall be protected with TLS 1.2 or above. Backups shall be taken daily and\nretained for 90 days. The Recovery Time Objective (RTO) shall not exceed 4 hours and the Recovery Point\nObjective (RPO) shall not exceed 15 minutes.",
    [
      ["Host the solution in a MeitY-empanelled data center within India.", "MeitY empanelled"],
      ["All stored data must be encrypted with AES-256 or stronger.", "AES-256"],
      ["Use TLS 1.2 or later for data in transit.", "AES-256"],
      ["Daily backups with a 90-day retention period.", "Backups shall"],
      ["RTO must be 4 hours or less and RPO 15 minutes or less.", "Recovery Time Objective"],
      ["The bidder must hold ISO 27001 certification for its data centre.", null],
    ],
  ],
  [
    "Position | Qualification | Minimum experience | Number\nProject Manager | B.E./B.Tech with PMP or PRINCE2 | 12 years | 1\nSolution Architect | B.E./B.Tech/MCA | 10 years | 1\nSenior Developer | B.E./B.Tech/MCA | 6 years | 4\nSupport Engineer | Graduate in any discipline | 3 years | 6",
    [
      [
        "Provide one Project Manager with B.E./B.Tech, PMP or PRINCE2 certification, and at least 12 years of experience.",
        "Project Manager |",
      ],
      [
        "Four Senior Developers with B.E./B.Tech or MCA and a minimum of 6 years of experience are required.",
        "Senior Developer |",
      ],
      [
        "Deploy six support engineers, each a graduate with at least 3 years' experience.",
        "Support Engineer |",
      ],
      [
        "The Solution Architect must have a minimum of 10 years of experience.",
        "Solution Architect |",
      ],
      ["The bidder must deploy a dedicated security analyst with CISSP.", null],
    ],
  ],
  [
    "9.2 Liquidated Damages: If the Contractor fails to deliver any or all of the Goods within the period specified, the Purchaser shall deduct 0.5% of the contract price per week of delay, subject to a maximum of 10%. 9.3 Termination: Once the maximum is reached, the Purchaser may terminate the contract by giving 30 days' written notice. 9.4 Warranty: The Goods shall carry a comprehensive on-site warranty of 36 months from acceptance.",
    [
      [
        "Liquidated damages for late delivery are 0.5% of contract value per week, capped at 10%.",
        "Liquidated Damages",
      ],
      [
        "Provide a 3-year comprehensive on-site warranty from the date of acceptance.",
        "comprehensive on-site warranty",
      ],
      [
        "Comprehensive onsite warranty of 36 months from acceptance must be provided for the goods.",
        "comprehensive on-site warranty",
      ],
      [
        "The purchaser may terminate with 30 days' written notice once maximum LD is reached.",
        "Once the maximum",
      ],
      [
        "The contractor must provide a performance bank guarantee of 5% of the contract value.",
        null,
      ],
    ],
  ],
  [
    "बोलीदाता का पिछले तीन वित्तीय वर्षों का औसत वार्षिक कारोबार कम से कम ₹50 लाख होना चाहिए। बोलीदाता के पास वैध जीएसटी पंजीकरण प्रमाणपत्र होना चाहिए। निविदा की वैधता अवधि 120 दिन होगी।",
    [
      ["बोलीदाता के पास वैध जीएसटी पंजीकरण होना अनिवार्य है।", "जीएसटी"],
      ["तीन वर्षों का औसत वार्षिक कारोबार ₹50 लाख से कम न हो।", "कारोबार"],
      ["Valid GST registration certificate is required.", null],
    ],
  ],
  [
    "Bids shall be submitted online in two covers. Cover 1 (Technical) shall contain scanned copies of the EMD receipt, PAN, GST registration and experience certificates. Cover 2 (Financial) shall contain only the BoQ in the prescribed .xls format. Any indication of price in Cover 1 shall lead to summary rejection of the bid. The bidder shall digitally sign all documents with a Class 3 DSC.",
    [
      [
        "The technical cover must include the EMD receipt, PAN, GST registration and experience certificates.",
        "Cover 1 (Technical)",
      ],
      ["The financial cover must contain only the BoQ in .xls format.", "Cover 2 (Financial)"],
      [
        "Prices must not be disclosed in the technical cover, or the bid is rejected.",
        "Any indication of price",
      ],
      [
        "All bid documents must be digitally signed using a Class 3 digital signature certificate.",
        "digitally sign",
      ],
      ["Submit the bid online as two separate covers.", "two covers"],
      ["A hard copy of the bid must be sent by registered post.", null],
    ],
  ],
  [
    "(a) The tunnel ventilation fans shall withstand 250 degrees Celsius for 2 hours.\n(b) The platform supply fans shall withstand 60 degrees Celsius for 2 hours.\n(c) The smoke dampers shall withstand 250 degrees Celsius for 2 hours.\n(d) The fan motors shall have Class H insulation.",
    [
      ["Tunnel ventilation fans must operate at 250°C for 2 hours.", "tunnel ventilation"],
      ["Smoke dampers must be rated for 250 °C for two hours.", "smoke dampers"],
      ["Platform supply fans must withstand 60 degrees Celsius for 2 hours.", "platform supply"],
      ["Fan motors must have class H insulation.", "Class H"],
      ["Equipment must withstand 250 degrees Celsius for 2 hours.", null],
    ],
  ],
  [
    "Joint ventures of up to three members are allowed. The lead member shall hold at least 51% of the equity and shall meet not less than 60% of the turnover criterion. Each other member shall meet at least 20% of the turnover criterion. All members shall be jointly and severally liable. The JV agreement shall be registered before signing of the contract.",
    [
      ["JV may have no more than three members.", "up to three members"],
      [
        "The lead JV partner must have a minimum 51% equity share and satisfy 60% of the turnover requirement.",
        "lead member",
      ],
      [
        "Every other JV member must satisfy at least 20% of the turnover criterion.",
        "Each other member",
      ],
      ["JV members are jointly and severally liable for the contract.", "jointly and severally"],
      [
        "The joint venture agreement must be registered before contract signing.",
        "agreement shall be registered",
      ],
    ],
  ],
  [
    "Payment terms\n30% on delivery\n50% on installation and commissioning\n20% after successful completion of acceptance testing\nGST shall be paid at actuals",
    [
      ["50% payment is released on installation and commissioning.", "50% on installation"],
      ["20% of payment after acceptance testing is successfully completed.", "20% after"],
      ["30% payment on delivery.", "30% on delivery"],
      ["Payment is linked to milestones.", null],
    ],
  ],
  [
    "than five years in the maintenance of electronic interlocking. The Engineer may interview the persons proposed. The Contractor shall replace any person whom the Engineer finds unsuitable within 14 days, at no cost. No person shall be replaced without the Engineer's written consent. Attendance shall be recorded biometrically and submitted with each monthly bi",
    [
      [
        "Unsuitable personnel must be replaced within 14 days at the contractor's cost.",
        "finds unsuitable",
      ],
      ["Personnel may not be replaced without written consent of the Engineer.", "written consent"],
      [
        "Attendance must be captured biometrically and submitted with the monthly bill.",
        "biometrically",
      ],
      [
        "Key staff must have at least five years' experience maintaining electronic interlocking.",
        "than five years",
      ],
    ],
  ],
  [
    "The Contractor shall appoint a full-time safety officer when more than 50 workers are deployed at site. Workers at height shall wear a full body harness. The Contractor shall hold a safety meeting every week and send the minutes to the Engineer within two days. Any fatal accident shall attract a penalty of Rs. 25 lakh.",
    [
      [
        "A full-time safety officer is mandatory where over 50 workers are on site.",
        "safety officer",
      ],
      [
        "Weekly safety meetings must be held, with minutes sent to the Engineer within 2 days.",
        "safety meeting",
      ],
      ["Provide full-body harnesses to workers working at height.", "full body harness"],
      ["A penalty of Rs. 25 lakh applies for each fatal accident.", "fatal accident"],
      ["The contractor must hold ISO 45001 safety certification.", null],
    ],
  ],
  [
    "6.1 The offer shall remain valid for 90 days from the date of opening of technical bids. 6.2 The Bidder may be asked to extend the validity by a further 60 days without change in price. 6.3 A Bidder refusing the extension shall not forfeit the bid security.",
    [
      [
        "The bid must stay valid for 120 days from opening of the technical bid.",
        "remain valid for 90",
      ],
      [
        "Bidder must extend validity by 60 days if asked, at the same price.",
        "extend the validity",
      ],
      ["Bid validity: 90 days.", "remain valid for 90"],
    ],
  ],
  [
    "The bidder shall furnish a self-declaration on its letterhead that it has not been blacklisted or debarred by any Central/State Government department or PSU as on the date of bid submission. A false declaration shall lead to forfeiture of EMD and debarment for two years. The declaration shall be signed by the authorised signatory holding a valid power of attorney.",
    [
      [
        "Provide a self-declaration that the company is not blacklisted or debarred by any government department or PSU.",
        "self-declaration on its letterhead",
      ],
      [
        "The bidder must not be blacklisted by any government body.",
        "self-declaration on its letterhead",
      ],
      ["The authorised signatory must hold a valid power of attorney.", "power of attorney"],
      ["The bidder must have an office in Bengaluru.", null],
    ],
  ],
  [
    "5. Annual Maintenance Contract. The Vendor shall provide comprehensive AMC for five years after the warranty period. Preventive maintenance shall be carried out once every quarter. Spare parts replaced during AMC shall be of the same make or better. AMC charges shall be paid quarterly at the end of each quarter against satisfactory service reports.",
    [
      [
        "Provide a 5-year comprehensive AMC following warranty expiry.",
        "comprehensive AMC for five",
      ],
      ["Quarterly preventive maintenance is required.", "Preventive maintenance"],
      ["Replacement spares must be of equal or better make.", "Spare parts replaced"],
      [
        "AMC payments are made each quarter on submission of satisfactory service reports.",
        "AMC charges",
      ],
      ["The vendor must keep a service centre within 50 km.", null],
    ],
  ],
  [
    "The dome camera shall have a minimum resolution of 5 MP with 30 fps. The bullet camera shall have a minimum resolution of 8 MP with 25 fps. Video shall be stored for not less than 60 days on NVRs with RAID 5. All cameras shall be ONVIF Profile S compliant and STQC certified.",
    [
      ["Dome cameras must offer at least 5 MP resolution at 30 frames per second.", "dome camera"],
      [
        "Bullet cameras must offer at least 8 MP resolution at 25 frames per second.",
        "bullet camera",
      ],
      ["Retain CCTV footage for a minimum of 60 days.", "Video shall be stored"],
      ["Cameras must be ONVIF Profile S compliant with STQC certification.", "ONVIF Profile S"],
      ["Cameras must have a minimum resolution of 5 MP.", "dome camera"],
      ["PTZ cameras must have 30x optical zoom.", null],
    ],
  ],
  [
    "Agency shall pay minimum wages as notified by the Central Government from time to time.\nAgency shall deposit EPF and ESI contributions by the 15th of the following month.\nCopies of challans shall be enclosed with the bill of the next month.\nIn case of default, the amount shall be recovered from the pending bills of the Agency.",
    [
      [
        "Pay workers at least the minimum wages notified by the Central Government.",
        "minimum wages",
      ],
      ["EPF and ESI contributions must be deposited by the 15th of the next month.", "deposit EPF"],
      ["Attach EPF/ESI challan copies to the following month's bill.", "Copies of challans"],
      ["The agency must provide uniforms and ID cards to its staff.", null],
    ],
  ],
  [
    "Bidder shall be an Original Equipment Manufacturer (OEM) or an authorised dealer of the OEM. In case of an authorised dealer, a Manufacturer's Authorisation Form (MAF) specific to this tender shall be submitted in the format at Annexure VII. The OEM shall have been in the business of manufacturing UPS systems for at least 10 years. The offered model shall not be declared end of life within the next 7 years.",
    [
      ["The bidder must be the OEM or an authorised dealer.", "Original Equipment Manufacturer"],
      [
        "Authorised dealers must submit a tender-specific Manufacturer's Authorisation Form in the Annexure VII format.",
        "Authorisation Form",
      ],
      [
        "The OEM must have 10 or more years' experience manufacturing UPS systems.",
        "business of manufacturing",
      ],
      ["Quoted models must not reach end-of-life within seven years.", "end of life"],
      ["The bidder must have an office in Delhi NCR.", null],
    ],
  ],
  [
    "7.3.1 Pipes: Ductile iron pipes of class K9 conforming to IS 8329 shall be used. 7.3.2 Hydrostatic test: Each section shall be tested at 1.5 times the working pressure for 24 hours, and the loss shall not exceed 0.02 litres per mm of diameter per km. 7.3.3 Joints: Rubber gaskets shall conform to IS 5382.",
    [
      ["Use class K9 ductile iron pipes to IS 8329.", "Ductile iron pipes"],
      [
        "Each pipe section must pass a 24-hour hydrostatic test at 1.5 times working pressure.",
        "Hydrostatic test",
      ],
      ["Rubber gaskets must conform to IS 5382.", "Rubber gaskets"],
      ["Pipes must conform to IS 1239.", null],
    ],
  ],
  [
    "Sl | Document | To be uploaded in\n1 | Audited balance sheets for FY 2023-24, 2024-25 and 2025-26 | Technical cover\n2 | CA certificate with UDIN for turnover | Technical cover\n3 | Solvency certificate issued by a scheduled bank not older than six months | Technical cover\n4 | Price bid | Financial cover",
    [
      [
        "Upload audited balance sheets for the last three financial years (2023-24 to 2025-26).",
        "1 | Audited",
      ],
      ["Turnover must be certified by a Chartered Accountant with a UDIN.", "2 | CA"],
      [
        "A solvency certificate from a scheduled bank, issued within the last six months, is required.",
        "3 | Solvency",
      ],
      ["Upload the price bid in the financial cover only.", "4 | Price"],
      ["Upload the EMD receipt in the technical cover.", null],
    ],
  ],
  [
    "The application shall support at least 500 concurrent users with a page response time of less than 3 seconds. It shall be accessible as per GIGW 3.0 and WCAG 2.1 Level AA. The user interface shall be available in English and Hindi. Source code and documentation shall be handed over to the Department at the end of the contract, and the intellectual property shall vest with the Department.",
    [
      ["Support a minimum of 500 concurrent users.", "500 concurrent"],
      ["Page load times must be under 3 seconds.", "500 concurrent"],
      ["Comply with GIGW 3.0 and WCAG 2.1 AA accessibility guidelines.", "GIGW 3.0"],
      ["The UI must be bilingual (English and Hindi).", "English and Hindi"],
      [
        "Hand over source code and documentation at contract end; IP belongs to the Department.",
        "Source code",
      ],
      ["The application must provide a mobile app for Android and iOS.", null],
    ],
  ],
  [
    "All disputes shall first be settled amicably within 30 days. Failing that, the dispute shall be referred to a sole arbitrator appointed by mutual consent under the Arbitration and Conciliation Act, 1996. The venue of arbitration shall be Lucknow. The courts at Lucknow alone shall have jurisdiction.",
    [
      ["Parties must first try to settle disputes amicably within 30 days.", "settled amicably"],
      [
        "Unresolved disputes go to a sole arbitrator under the Arbitration and Conciliation Act 1996.",
        "sole arbitrator",
      ],
      ["Courts in Lucknow have exclusive jurisdiction.", "courts at Lucknow"],
      ["The contract is governed by the laws of Singapore.", null],
    ],
  ],
  [
    "The goods shall be delivered within 45 days from the date of issue of purchase order. Installation shall be completed within 15 days of delivery. Training shall be given to at least 20 officials for three days at the Purchaser's premises at no extra cost. Partial deliveries are not permitted.",
    [
      ["Deliver goods within 45 days of the purchase order.", "goods shall be delivered"],
      ["Complete installation within 15 days from delivery.", "Installation shall"],
      [
        "Train a minimum of 20 officials over three days at the purchaser's site, free of charge.",
        "Training shall",
      ],
      ["Partial delivery is not allowed.", "Partial deliveries"],
      ["Goods must be delivered within 60 days of the purchase order.", "goods shall be delivered"],
      ["Goods must be insured during transit.", null],
    ],
  ],
  [
    "ठेकेदार को कार्यादेश जारी होने के 15 दिन के भीतर कार्य प्रारंभ करना होगा। कार्य 6 माह में पूर्ण किया जाएगा। विलंब होने पर प्रति सप्ताह 0.5% की दर से अर्थदंड लगाया जाएगा, जो अधिकतम 10% होगा।",
    [
      ["कार्यादेश के 15 दिन के भीतर कार्य प्रारंभ करें।", "15 दिन"],
      ["विलंब पर प्रति सप्ताह 0.5% अर्थदंड, अधिकतम 10%।", "अर्थदंड"],
      ["कार्य छह माह में पूर्ण होना चाहिए।", "6 माह"],
    ],
  ],
  [
    "8.1 The Contractor shall maintain a Quality Assurance Plan approved by the Engineer. 8.2 Cement, steel and aggregates shall be tested in an NABL accredited laboratory at the frequency given in Table 8. 8.3 Test results shall be entered in the site register on the same day. 8.4 Material that fails shall be removed from site within 48 hours.",
    [
      ["Maintain an Engineer-approved Quality Assurance Plan.", "Quality Assurance Plan"],
      [
        "Construction materials (cement, steel, aggregates) must be tested at an NABL-accredited lab.",
        "NABL accredited",
      ],
      ["Record test results in the site register the same day.", "Test results"],
      ["Failed material must be removed from the site within 48 hours.", "Material that fails"],
      ["The contractor must hold ISO 9001 certification.", null],
    ],
  ],
  [
    "Rates quoted shall be inclusive of all taxes, duties, freight and insurance but exclusive of GST. GST shall be shown separately. No price variation or escalation shall be allowed during the contract period. If there is a discrepancy between figures and words, the rate in words shall prevail. Conditional discounts shall not be considered for evaluation.",
    [
      [
        "Quote rates inclusive of taxes, duties, freight and insurance, excluding GST.",
        "Rates quoted",
      ],
      ["Show GST separately in the price bid.", "GST shall be shown"],
      ["Prices are firm; no escalation during the contract.", "No price variation"],
      ["Rates in words prevail over figures if they differ.", "discrepancy"],
      ["Prices must be quoted in US dollars.", null],
    ],
  ],
];

// ---------------------------------------------------------------- the checks

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

function marked(words: string, text: string): string | null {
  const line = citedLine(words, text);
  return line === null ? null : flat(text.slice(line.start, line.end));
}

type Wordings = [name: string, words: (key: string) => string | null, found: number];

// What is asked of it, and how many of the lines it has to find.
const WORDINGS: Wordings[] = [
  ["as the page has it", (key) => SENTENCES[key][0], 1],
  ["in other words", (key) => SENTENCES[key][1], 0.97],
  ["with a number changed", (key) => withAnotherNumber(SENTENCES[key][0]), 1],
  ["in other words, with a number changed", (key) => withAnotherNumber(SENTENCES[key][1]), 0.87],
];

describe.each([
  ["as the parser gives it", (text: string) => text],
  ["with its lines broken at 80 characters", wrapped],
])("the synthetic tender, %s", (_name, drawn) => {
  const all = pieces().map(({ keys, text }) => ({ keys, text: drawn(text) }));

  it.each(WORDINGS)("%s: the right line or none", (_wording, wordsOf, share) => {
    let tried = 0;
    let found = 0;
    for (const { keys, text } of all) {
      for (const key of keys) {
        const words = wordsOf(key);
        if (words === null) continue;
        tried += 1;
        const line = marked(words, text);
        // The line itself, so that a wrong one is read in the failure.
        if (line !== null) expect(line).toBe(flat(SENTENCES[key][0]));
        if (line !== null) found += 1;
      }
    }
    expect(tried).toBeGreaterThan(25);
    expect(found / tried).toBeGreaterThanOrEqual(share);
  });

  it("seldom marks a line of a piece that does not hold the requirement", () => {
    let tried = 0;
    let marks = 0;
    for (const { keys, text } of all) {
      for (const key of Object.keys(SENTENCES)) {
        if (keys.has(key)) continue;
        tried += 1;
        if (citedLine(SENTENCES[key][0], text) !== null) marks += 1;
      }
    }
    expect(tried).toBeGreaterThan(2000);
    expect(marks / tried).toBeLessThan(0.005);
  });
});

describe("made-up texts with traps in them", () => {
  // Nothing marked, where a line was there. Better than a wrong one, and known.
  const NOT_FOUND = [
    "The Engineer approves in writing before any of these persons is replaced",
    "The bidder pays the cost of the site visit",
  ];

  it.each(madeUp)("$words", ({ text, words, line }) => {
    const got = marked(words, text);
    if (line === null || NOT_FOUND.includes(words)) expect(got).toBeNull();
    else expect(got).toMatch(new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  });
});

describe("texts and wordings that somebody else wrote", () => {
  it.each([
    ["as they are", (text: string) => text],
    ["with their lines broken at 80 characters", wrapped],
  ])("%s: the right line or none", (_name, drawn) => {
    let tried = 0;
    let found = 0;
    for (const [text, asked] of SOMEBODY_ELSES) {
      for (const [words, line] of asked) {
        const got = marked(words, drawn(text));
        if (line === null) {
          expect(got, words).toBeNull();
          continue;
        }
        tried += 1;
        if (got === null) continue;
        expect(got, words).toContain(line);
        found += 1;
      }
    }
    expect(tried).toBe(103);
    // 89 and 88 of them.
    expect(found).toBeGreaterThanOrEqual(88);
  });
});

describe("words that say the same", () => {
  // The third word that the two have in common is the one that is tried.
  it.each([
    ["a number in digits, and in words on the page", "Pump for 2 hours", "Pumps run two hours."],
    ["and the other way round", "Pump for two hours", "Pumps run 2 hours."],
    ["a short word and its plural", "Open the lock each day", "Locks open on seven days."],
  ])("%s", (_name, words, line) => {
    expect(marked(words, `4.1 The work starts in May.\n${line}`)).toBe(line);
  });

  it("but a short word that ends in two s keeps both", () => {
    const text = "The loss of oil per litre is one mark.\nThe less oil the more sound.";
    expect(citedLine("Los oil litre", text)).toBeNull();
  });
});

describe("what it gives", () => {
  it("is a slice of the text itself, over the page's own line breaks", () => {
    const text =
      "4.3 Works\nThe Bidder shall have completed at least two similar works during the last\nseven years. Similar work means signalling.";
    const line = citedLine("Complete three similar works in the last seven years", text)!;
    expect(text.slice(line.start, line.end)).toBe(
      "The Bidder shall have completed at least two similar works during the last\nseven years.",
    );
  });

  it("is nothing for an empty text, an empty requirement, or one of common words only", () => {
    expect(citedLine("Hold a valid certificate", "")).toBeNull();
    expect(citedLine("", "Hold a valid certificate.")).toBeNull();
    expect(citedLine("The bidder shall", "The bidder shall hold a certificate.")).toBeNull();
  });

  it("finds a requirement of 900 characters, and none when the text stops halfway", () => {
    const clause = `The contractor shall ${[
      "supply, install and commission axle counters at forty stations of the northern corridor",
      "train eighty maintenance staff of the employer in two batches before handing over",
      "keep a stock of critical spares at the depot for the whole warranty period",
      "submit monthly progress reports with photographs and a list of open defects",
      "replace any failed module within six hours, at night and on public holidays too",
      "provide drawings, test records and manuals in three printed copies and one digital copy",
      "carry insurance for the equipment in transit, in storage and during erection",
      "remove all debris, temporary fencing and site offices when the work is complete",
      "obtain every permit that the municipal corporation and the fire service ask for, in good time",
      "protect existing cables, ducts and water mains, and repair at its own cost whatever is damaged",
    ].join("; ")}.`;
    expect(clause.length).toBeGreaterThan(850);
    const text = `8.1 The work shall start within thirty days of the award.\n8.2 ${clause}\n8.3 Payment is made within sixty days.`;
    const asked = clause.replace("forty", "sixty").replace("eighty", "ninety");
    expect(marked(asked, text)).toBe(`8.2 ${clause}`);
    expect(marked(asked, text.slice(0, 450))).toBeNull();
  });
});
