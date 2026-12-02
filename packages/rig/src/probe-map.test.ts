import { readFile, writeFile } from "node:fs/promises";
import { checkRigBaseline, compareCoverage, rigBaseline, rigCoverage, rigProblems, type RigBaseline, type RigMap } from "@mark1russell7/rigor-testkit/rigs";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";

// The probe map (docs/probe-map.json) records each bug class at each rung, in the format rigor-rigs/1 of
// @mark1russell7/rigor-testkit. The baseline (docs/probe-baseline.json) holds the state of each pair of a class and a rung.
// To keep a gain, start this file with PROBE_BASELINE=update. Then commit the new baseline with the change.
const mapUrl = new URL("../../../docs/probe-map.json", import.meta.url);
const baselineUrl = new URL("../../../docs/probe-baseline.json", import.meta.url);
const map = JSON.parse(await readFile(mapUrl, "utf8")) as RigMap;

/** The formats that examine code, not the bytes on a wire. A class with only these formats is a code class. */
const CODE_FORMATS = new Set(["api-surface", "package-files", "text-document"]);

/** This function gives the classes of the one cell set of a rig of the map, at the rung `process`. */
function classesOf(id: string): string[] {
  const rig = map.rigs.find((each) => each.id === id);
  expect(rig?.cells).toHaveLength(1);
  const cells = rig!.cells[0]!;
  expect(cells["env"]).toEqual(["process"]);
  return [...(cells["class"] ?? [])].sort();
}

describe("the probe map", () => {
  it("has no problem", () => {
    expect(rigProblems(map)).toEqual([]);
  });

  it("has the class ids of the catalog as its class words", () => {
    expect(map.dimensions["class"]).toEqual(catalog.classes.map((row) => row.id));
  });

  it("puts each written or proven probe in the built rig, and each planned probe in the planned rig", () => {
    const of = (states: readonly string[]): string[] =>
      catalog.probes
        .filter((row) => states.includes(row.state))
        .map((row) => row.class)
        .sort();
    expect(classesOf("wirelab.probes")).toEqual(of(["written", "proven"]));
    expect(classesOf("wirelab.probes-planned")).toEqual(of(["planned"]));
  });

  it("makes each class with no wire format a code class, which exists only at the rung process", () => {
    const wire = new Set(catalog.classFormats.filter((row) => !CODE_FORMATS.has(row.format)).map((row) => row.class));
    const code = catalog.classes.map((row) => row.id).filter((id) => !wire.has(id));
    const needs = Object.entries(map.traits?.["class"] ?? {})
      .filter(([, traits]) => traits.needs?.includes("code") === true)
      .map(([id]) => id)
      .sort();
    expect(needs).toEqual(code);
    expect(map.traits?.["env"]).toEqual({ process: { gives: ["code"] } });
  });

  it("holds the coverage of the baseline", async () => {
    const coverage = rigCoverage(map);
    expect(coverage.problems).toEqual([]);
    if (process.env["PROBE_BASELINE"] === "update") await writeFile(baselineUrl, `${JSON.stringify(rigBaseline(coverage), null, 2)}\n`);
    const baseline = JSON.parse(await readFile(baselineUrl, "utf8")) as unknown;
    expect(checkRigBaseline(baseline)).toEqual([]);
    const change = compareCoverage(baseline as RigBaseline, coverage);
    expect(change.problems).toEqual([]);
    expect({ worse: change.worse, removed: change.removed, gaps: change.added.filter((cell) => cell.to === "gap") }).toEqual({ worse: [], removed: [], gaps: [] });
    expect(change.holds).toBe(true);
  });
});
