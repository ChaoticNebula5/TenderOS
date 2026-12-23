import { describe, expect, it } from "vitest";
import { sealInitials, sealRing } from "./sealRing";

const FORMS = ["Private Limited", "Pvt. Ltd.", "(P) Ltd.", "Limited", "Ltd.", "LLP"];

describe("sealRing", () => {
  it("repeats a short name, and writes a longer one once", () => {
    expect(sealRing("Rao Infra")).toBe("RAO INFRA • RAO INFRA • RAO INFRA • ");
    expect(sealRing("Coastal Infra Projects")).toBe("COASTAL INFRA PROJECTS • ");
  });

  it("is in capitals, as an office seal is, however the name was typed", () => {
    expect(sealRing(" rao infra and roadworks ")).toBe("RAO INFRA AND ROADWORKS • ");
  });

  it("cuts a name that does not fit at a whole word, with no comma before the ellipsis", () => {
    expect(sealRing("Southern Regional Construction, Engineering and Infrastructure")).toBe(
      "SOUTHERN REGIONAL CONSTRUCTION… • ",
    );
  });

  it("cuts one long word where the room ends", () => {
    expect([...sealRing("x".repeat(80))!]).toHaveLength(36);
  });

  it("holds as many capitals as the ring has room for, and no more", () => {
    const fits = "Konark Infra Systems and Roadways";
    expect(sealRing(fits)).toBe("KONARK INFRA SYSTEMS AND ROADWAYS • ");
    expect(sealRing(`${fits}s`)).toBe("KONARK INFRA SYSTEMS AND… • ");
  });

  it.each(FORMS)("leaves %j out of a name that does not fit with it", (form) => {
    expect(sealRing(`Konark Infra Systems and Roads ${form}`)).toBe(
      "KONARK INFRA SYSTEMS AND ROADS • ",
    );
  });

  it("leaves it out first, and then cuts what is still too long", () => {
    expect(
      sealRing("Southern Regional Construction, Engineering and Infrastructure Consortium, Ltd."),
    ).toBe("SOUTHERN REGIONAL CONSTRUCTION… • ");
  });

  it("keeps it in a name that fits whole", () => {
    expect(sealRing("Rao Infra Ltd.")).toBe("RAO INFRA LTD. • RAO INFRA LTD. • ");
    expect(sealRing("Coastal Infra Projects LLP")).toBe("COASTAL INFRA PROJECTS LLP • ");
  });

  it.each(["तटीय निर्माण परियोजना", "উপকূল নির্মাণ", "ਤੱਟੀ ਉਸਾਰੀ", "Rao निर्माण"])(
    "leaves the ring plain for letters that hang from one line: %s",
    (name) => {
      expect(sealRing(name)).toBeNull();
    },
  );

  it("writes Tamil, whose letters stand apart", () => {
    expect(sealRing("கடலோர கட்டுமான நிறுவனம்")).toContain("கடலோர");
  });
});

describe("sealInitials", () => {
  it("are the first and the last word's, two letters", () => {
    expect(sealInitials("Rao Infra")).toBe("RI");
    expect(sealInitials("Coastal Infra Projects")).toBe("CP");
  });

  it.each(FORMS)("never count %j at the end of a name", (form) => {
    expect(sealInitials(`Konark Infra Systems ${form}`)).toBe("KS");
    expect(sealInitials(`Rao Infra, ${form.toLowerCase()}`)).toBe("RI");
  });

  it("count such a word anywhere else, and one that only ends like it", () => {
    expect(sealInitials("Limited Edition Builders")).toBe("LB");
    expect(sealInitials("Sky Unlimited")).toBe("SU");
    expect(sealInitials("Limited")).toBe("L");
  });

  it("are one letter where two would read as a word", () => {
    expect(sealInitials("तटीय निर्माण Pvt. Ltd.")).toBe("त");
  });
});
