import { afterEach, describe, expect, it, vi } from "vitest";
import { membership, person } from "../auth/testPeople";
import {
  followAccount,
  forgetPerson,
  organisationShown,
  readRememberedPerson,
  rememberPerson,
} from "./rememberedPerson";

const KEY = "tenderos.last_person";
const ASHA = {
  email: "asha.rao@coastalinfra.in",
  name: "Asha Rao",
  organisation: "Coastal Infra Projects",
};
const account = (name: string, organisation = ASHA.organisation) =>
  person({ email: ASHA.email, display_name: name }, [
    membership({ organization_name: organisation }),
  ]);

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the remembered person", () => {
  it("is read as it was written, and forgotten", () => {
    expect(readRememberedPerson()).toBeNull();
    rememberPerson(ASHA);
    expect(readRememberedPerson()).toEqual(ASHA);
    forgetPerson();
    expect(readRememberedPerson()).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it("holds an email, a name and an organisation, and nothing else it is handed", () => {
    rememberPerson({ ...ASHA, token: "secret", price: 5 } as typeof ASHA);
    expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!))).toEqual([
      "email",
      "name",
      "organisation",
    ]);
  });

  it.each([
    "not json",
    "null",
    "5",
    "[]",
    "{}",
    '{"email":"","name":null,"organisation":null}',
    '{"email":"a@b.in","name":5,"organisation":null}',
    '{"email":"a@b.in","name":"","organisation":null}',
    '{"email":"a@b.in","name":null}',
  ])("is nobody when what is stored is %s", (stored) => {
    localStorage.setItem(KEY, stored);
    expect(readRememberedPerson()).toBeNull();
  });

  it.each([
    ["is missing", undefined],
    [
      "throws",
      {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("full");
        },
        removeItem: () => {
          throw new Error("blocked");
        },
      },
    ],
  ])("is nobody, and nothing breaks, when storage %s", (_what, storage) => {
    vi.stubGlobal("localStorage", storage);
    expect(() => rememberPerson(ASHA)).not.toThrow();
    expect(readRememberedPerson()).toBeNull();
    expect(() => forgetPerson()).not.toThrow();
    expect(() => followAccount(account("Asha Rao"), "org-1")).not.toThrow();
  });
});

describe("organisationShown", () => {
  const me = person({}, [
    membership({ organization_id: "o1", organization_name: "First" }),
    membership({ organization_id: "o2", organization_name: "Second" }),
    membership({ organization_id: "o3", organization_name: "  " }),
  ]);
  it.each([
    ["o2", "Second"],
    ["o3", null],
    ["gone", null],
    [null, null],
  ])("for %s is %s", (id, name) => {
    expect(organisationShown(me, id)).toBe(name);
  });
});

describe("followAccount", () => {
  it("follows a changed name and another organisation", () => {
    rememberPerson(ASHA);
    followAccount(account("Asha R. Rao", "Konark Infra Systems"), "org-1");
    expect(readRememberedPerson()).toEqual({
      ...ASHA,
      name: "Asha R. Rao",
      organisation: "Konark Infra Systems",
    });
  });

  it("follows a person out of their last organisation", () => {
    rememberPerson(ASHA);
    followAccount(person({ email: ASHA.email, display_name: "Asha Rao" }, []), null);
    expect(readRememberedPerson()).toEqual({ ...ASHA, organisation: null });
  });

  it("keeps a name that was given, whatever it is", () => {
    rememberPerson(ASHA);
    followAccount(account("asha.rao"), "org-1");
    expect(readRememberedPerson()?.name).toBe("asha.rao");
  });

  it("leaves a name nobody gave unknown until it changes", () => {
    rememberPerson({ ...ASHA, name: null });
    followAccount(account("asha.rao"), "org-1");
    expect(readRememberedPerson()?.name).toBeNull();
    followAccount(account("Asha Rao"), "org-1");
    expect(readRememberedPerson()?.name).toBe("Asha Rao");
  });

  it("makes no entry, and does not touch another person's", () => {
    followAccount(account("Asha Rao"), "org-1");
    expect(readRememberedPerson()).toBeNull();

    const meera = { email: "meera@iyerworks.in", name: "Meera Iyer", organisation: "Iyer Works" };
    rememberPerson(meera);
    followAccount(account("Asha Rao"), "org-1");
    expect(readRememberedPerson()).toEqual(meera);
  });
});
