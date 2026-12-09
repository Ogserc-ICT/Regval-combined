import { describe, expect, it } from "vitest";
import { ALL_LGAS, principalLgaChoices } from "./lga";

describe("principalLgaChoices", () => {
  it("puts the all-LGAs choice first, then the list", () => {
    expect(principalLgaChoices(["Abeokuta North", "Sagamu"])).toEqual([ALL_LGAS, "Abeokuta North", "Sagamu"]);
  });

  it("does not repeat it if an admin also added it to the list", () => {
    expect(principalLgaChoices(["Ifo", ALL_LGAS])).toEqual([ALL_LGAS, "Ifo"]);
  });
});
