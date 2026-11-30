import { catalog, type Catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { publicRunProblems } from "./security-gate.ts";

/** This function gives the catalog with each upstream row of `finding` in the state `reported-privately`. */
const privately = (finding: string): Catalog => ({
  ...catalog,
  upstream: catalog.upstream.map((row) => (row.finding === finding ? { ...row, state: "reported-privately" } : row)),
});

describe("the gate of the public runs of a security class", () => {
  it("lets a probe of a security class run on a package with a public finding of the class", () => {
    expect(publicRunProblems(catalog, "C021", ["apache-arrow"])).toEqual([]);
  });

  it("refuses a package whose finding of the class is private, and a package with no finding of the class", () => {
    expect(publicRunProblems(privately("F0198"), "C021", ["apache-arrow", "no-such-package"])).toEqual([
      "apache-arrow: C021 is a security class, and the package has no public finding of it. Its runs go to wirelab-held.",
      "no-such-package: C021 is a security class, and the package has no public finding of it. Its runs go to wirelab-held.",
    ]);
  });

  it("gives no problem for a class that is not a security class, and a problem for an unknown class", () => {
    expect(publicRunProblems(catalog, "C017", ["no-such-package"])).toEqual([]);
    expect(publicRunProblems(catalog, "C999", ["apache-arrow"])).toEqual(["The catalog has no class C999."]);
  });
});
