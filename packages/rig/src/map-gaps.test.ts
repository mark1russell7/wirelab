import { describe, expect, it } from "vitest";
import { absenceProblems, absentPairs, bugsByClass, orderedGaps, type AbsentEntry, type ProbeMap } from "./map-gaps.ts";
import { PRICE_BASES, RUNG_PRICES, type RungPrice } from "./rung-prices.ts";

/** A map with a wire class A with a probe at the first rung, a wire class B, and a class C that exists only at the first rung. */
function mapWith(absent: readonly AbsentEntry[]): ProbeMap {
  return {
    format: "rigor-rigs/1",
    dimensions: { class: ["A", "B", "C"], env: ["process", "fabric", "vm", "vendor"] },
    traits: { env: { process: { gives: ["in-process"] } }, class: { C: { needs: ["in-process"] } } },
    absent,
    rigs: [{ id: "one", title: "One", path: "src", runs: ["ci:one.yml"], state: "built", gated: true, cells: [{ class: ["A", "B", "C"], env: ["process"] }] }],
  };
}

const REASON: AbsentEntry = { needs: "in-process", env: ["fabric", "vm", "vendor"], reason: "No byte crosses a network." };

const price = (rung: string, seconds: number | null): RungPrice => ({ rung, seconds, basis: "none", text: "" });

describe("the order of the gaps", () => {
  it("puts the class with the most bugs first, then the rung with the lowest price, and a rung with no price last", () => {
    const bugs = bugsByClass([
      { finding: "F1", class: "B" },
      { finding: "F2", class: "B" },
      { finding: "F2", class: "B" },
      { finding: "F1", class: "A" },
    ]);
    const gaps = orderedGaps(mapWith([REASON]), bugs, [price("vendor", null), price("vm", 10), price("fabric", 90)]);
    expect(gaps.map((one) => `${one.class} ${one.rung} ${String(one.bugs)} ${String(one.seconds)}`)).toEqual([
      "B vm 2 10",
      "B fabric 2 90",
      "B vendor 2 null",
      "A vm 1 10",
      "A fabric 1 90",
      "A vendor 1 null",
    ]);
  });
});

describe("the prices of the rungs", () => {
  it("have a run as the source of each time, and no time without a run", () => {
    for (const one of RUNG_PRICES) {
      expect(PRICE_BASES).toContain(one.basis);
      expect([one.rung, one.seconds === null, one.source === undefined]).toEqual([one.rung, one.basis === "none", one.basis === "none"]);
      expect(one.text).not.toBe("");
    }
  });
});

describe("the reasons of the pairs that cannot exist", () => {
  const kinds = (absent: readonly AbsentEntry[]): string[] => absenceProblems(mapWith(absent)).map((one) => one.kind);

  it("give each pair its reason", () => {
    expect(kinds([REASON])).toEqual([]);
    expect(absentPairs(mapWith([REASON]))).toEqual(["fabric", "vm", "vendor"].map((rung) => ({ class: "C", rung, reason: REASON.reason })));
  });

  it("are refused when a reason is empty or only space", () => {
    expect(kinds([{ ...REASON, reason: "" }])).toEqual(["empty-reason"]);
    expect(kinds([{ ...REASON, reason: "  \n" }])).toEqual(["empty-reason"]);
  });

  it("are refused when a pair has no reason, or two reasons", () => {
    expect(kinds([])).toEqual(["no-reason", "no-reason", "no-reason"]);
    expect(kinds([{ ...REASON, env: ["fabric", "vm"] }])).toEqual(["no-reason"]);
    expect(kinds([REASON, { ...REASON, env: ["vm"] }])).toEqual(["two-reasons"]);
  });

  it("are refused for a pair that exists, and for a need that no class has", () => {
    expect(kinds([{ ...REASON, env: ["process", ...REASON.env] }])).toEqual(["pair-exists", "no-pair"]);
    expect(kinds([REASON, { needs: "moon", env: ["vm"], reason: "No class." }])).toEqual(["no-pair"]);
  });
});
