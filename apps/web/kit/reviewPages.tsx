import { EvidenceSlip } from "../src/components/ui/EvidenceSlip";
import { PaperFigure } from "../src/components/ui/PaperFigure";
import type { DocumentPlace } from "../src/documents/sourceWords";
import { useOpenDocument } from "../src/documents/useOpenDocument";
import type { DocumentOpener } from "../src/documents/useOpenDocument";
import { Sample } from "./Sample";

// The gallery's pages for the parts of a review. Everything on them is made up.

const READY: DocumentOpener = { opening: false, problem: null, open: () => {} };
const OPENING: DocumentOpener = { ...READY, opening: true };
const REFUSED: DocumentOpener = { ...READY, problem: "Only pricing roles can open this file." };

const RFP: DocumentPlace = {
  document_id: "rfp",
  document_filename: "RFP.pdf",
  page_num: 67,
  page_count: 240,
};
const CERTIFICATE: DocumentPlace = {
  document_id: "certificate",
  document_filename: "completion-certificate.pdf",
  page_num: 2,
  page_count: 3,
};
const PERSONNEL =
  "6.1 Key personnel. The signalling lead and two deputies shall each have at least five years of metro signalling experience.\nThe signalling lead shall hold an IRSE licence.";

// Opens for real, through the API. The gallery's browser test answers for it.
function LiveFigure({ place, text }: { place: DocumentPlace; text: string }) {
  return <PaperFigure place={place} text={text} size="rail" opener={useOpenDocument(place)} />;
}

export function PaperPage() {
  return (
    <>
      <Sample name="Figure: a page of the tender">
        <PaperFigure
          place={RFP}
          from="Kaveri Metro Rail Corporation · KMRC/S&T/2026/14"
          text={PERSONNEL}
          opener={READY}
        />
      </Sample>
      <Sample name="In a rail: a sheet of a replaced file, and a Word file">
        <PaperFigure
          place={{
            document_id: "rates",
            document_filename: "Schedule of rates.xlsx",
            sheet_name: "Rates",
            document_superseded: true,
          }}
          text="Supply of axle counters, per set"
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{
            document_id: "scope",
            document_filename: "Scope.docx",
            heading_path: ["6 Eligibility", "6.2 Turnover"],
            no_longer_in_file: true,
          }}
          text="Average annual turnover of at least ₹50 crore over the last three years."
          size="rail"
          opener={READY}
        />
      </Sample>
      <Sample name="Not for this role, contact details hidden, and no text">
        <PaperFigure
          place={{ document_id: "boq", document_filename: "BOQ.xlsx", sheet_name: "Summary" }}
          text={null}
          withheldTo="pricing"
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{ document_id: "cv", document_filename: "Asha Verma.pdf", page_num: 1 }}
          text="Asha Verma, signalling engineer. [contact hidden]"
          contactHidden
          size="rail"
          opener={READY}
        />
        <PaperFigure
          place={{ document_id: "annexure", document_filename: "Annexure 4.pdf" }}
          text={null}
          size="rail"
          opener={READY}
        />
      </Sample>
      <Sample name="Opening, and refused">
        <PaperFigure place={RFP} text="The bid closes at 3:00 PM." size="rail" opener={OPENING} />
        <PaperFigure
          place={{ document_id: "costs", document_filename: "Costs.pdf", page_num: 4 }}
          text="Rates are firm for 24 months."
          size="rail"
          opener={REFUSED}
        />
      </Sample>
      <Sample name="Evidence slips: valid, expired, not known">
        <EvidenceSlip
          title="Metro line 4, signalling"
          excerpt="Completed in March 2023 to the client's satisfaction, within the contract value."
          place={CERTIFICATE}
          project={{
            client_name: "Kaveri Metro Rail Corporation",
            start_date: "2021-04-01",
            end_date: "2023-03-31",
          }}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="ISO 27001 certificate"
          excerpt="Valid from 14 May 2022 to 13 May 2025."
          place={{ ...CERTIFICATE, document_filename: "iso-27001.pdf", document_superseded: true }}
          state={{ tone: "failed", label: "Expired" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Letter from the auditor"
          excerpt={null}
          place={{ document_id: "letter", document_filename: "auditor-letter.docx" }}
          state={{ tone: "neutral", label: "Unknown" }}
          opener={READY}
        />
      </Sample>
      <Sample name="Slips in Hindi and Tamil: upright, with no italic of their own">
        <EvidenceSlip
          title="मेट्रो लाइन 4, सिग्नलिंग"
          excerpt="कार्य मार्च 2023 में अनुबंध मूल्य के भीतर और ग्राहक की संतुष्टि के अनुसार पूरा किया गया।"
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="மெட்ரோ பாதை 4, சிக்னலிங்"
          excerpt="பணி மார்ச் 2023 இல் ஒப்பந்த மதிப்பிற்குள் முடிக்கப்பட்டது."
          place={CERTIFICATE}
          state={{ tone: "warning", label: "Unverified" }}
          opener={READY}
        />
      </Sample>
      <Sample name="Slips: not for this role, no document, opening, refused">
        <EvidenceSlip
          title="Price summary"
          excerpt={null}
          withheldTo="pricing"
          place={{ document_id: "boq", document_filename: "BOQ.xlsx", sheet_name: "Summary" }}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Asha Verma"
          excerpt="Eleven years in metro signalling. [contact hidden]"
          contactHidden
          place={null}
          state={{ tone: "ready", label: "Valid" }}
          opener={READY}
        />
        <EvidenceSlip
          title="Depot works, Jaipur"
          excerpt="Handed over on 2 June 2024."
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={OPENING}
        />
        <EvidenceSlip
          title="Rate contract"
          excerpt="Extended to March 2027."
          place={CERTIFICATE}
          state={{ tone: "ready", label: "Valid" }}
          opener={REFUSED}
        />
      </Sample>
      <Sample name="These open a file, as on a screen">
        <LiveFigure
          place={{ document_id: "live-pdf", document_filename: "Corrigendum 2.pdf", page_num: 3 }}
          text="The closing date is 12 January 2027."
        />
        <LiveFigure
          place={{ document_id: "live-sheet", document_filename: "Quantities.xlsx" }}
          text="Cable, 4 core, 1,200 m"
        />
      </Sample>
    </>
  );
}
