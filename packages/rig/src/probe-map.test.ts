import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { checkRigBaseline, compareCoverage, rigBaseline, rigCoverage, rigProblems, type RigBaseline } from "@mark1russell7/rigor-testkit/rigs";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { ARMS } from "./arms.ts";
import { wireClasses } from "./fabric/arms.ts";
import { absenceProblems, absentPairs, type ProbeMap } from "./map-gaps.ts";

// The probe map (docs/probe-map.json) records each bug class at each rung, in the format rigor-rigs/1 of
// @mark1russell7/rigor-testkit. The baseline (docs/probe-baseline.json) holds the state of each pair of a class and a rung.
// To keep a gain, start this file with PROBE_BASELINE=update. Then commit the new baseline with the change.
const mapUrl = new URL("../../../docs/probe-map.json", import.meta.url);
const baselineUrl = new URL("../../../docs/probe-baseline.json", import.meta.url);
const map = JSON.parse(await readFile(mapUrl, "utf8")) as ProbeMap;

/** The formats that examine code, not the bytes on a wire. A class with only these formats is a code class. */
const CODE_FORMATS = new Set(["api-surface", "package-files", "text-document"]);

/** This function gives the classes of the one cell set of a rig of the map, at the rung `env`. */
function classesOf(id: string, env = "process"): string[] {
  const rig = map.rigs.find((each) => each.id === id);
  expect(rig?.cells).toHaveLength(1);
  const cells = rig!.cells[0]!;
  expect(cells["env"]).toEqual([env]);
  return [...(cells["class"] ?? [])].sort();
}

/** This function gives the classes of the map that need the trait `trait`. */
function classesNeeding(trait: string): string[] {
  return Object.entries(map.traits?.["class"] ?? {})
    .filter(([, traits]) => traits.needs?.includes(trait) === true)
    .map(([id]) => id)
    .sort();
}

/** The container arm of the probe of a class is the file `src/probes/<class>.container.test.ts`. */
const CONTAINER_ARM = /^(c\d{3})\.container\.test\.ts$/;

/** The kind arm of the probe of a class is the file `src/probes/<class>.kind.test.ts`. */
const KIND_ARM = /^(c\d{3})\.kind\.test\.ts$/;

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
    // The map has the planned rig only while a probe is planned. A rig with no class is not valid.
    const planned = of(["planned"]);
    if (planned.length === 0) expect(map.rigs.map((rig) => rig.id)).not.toContain("wirelab.probes-planned");
    else expect(classesOf("wirelab.probes-planned")).toEqual(planned);
  });

  it("puts a class at the rung container only when its probe is written or proven and has a container arm", async () => {
    // The rule: the rig wirelab.probes-container holds exactly the classes with a file src/probes/<class>.container.test.ts.
    // Each of them has a written or proven probe, and the file runs that probe at the rung container in CI.
    const files = await readdir(new URL("./probes/", import.meta.url));
    const arms = files.flatMap((file) => CONTAINER_ARM.exec(file)?.[1]?.toUpperCase() ?? []).sort();
    expect(classesOf("wirelab.probes-container", "container")).toEqual(arms);
    const built = new Set(catalog.probes.filter((row) => row.state === "written" || row.state === "proven").map((row) => row.class));
    expect(arms.filter((id) => !built.has(id))).toEqual([]);
    // Each arm of rig-arms.yml with the rung container proves a class of that rig.
    expect(ARMS.filter((arm) => arm.rungs?.includes("container") === true && !arms.includes(arm.class)).map((arm) => arm.id)).toEqual([]);
  });

  it("puts a class at the rung kind only when it has a container arm and a kind arm", async () => {
    // The rule: the rig wirelab.probes-kind holds exactly the classes with a file src/probes/<class>.kind.test.ts.
    // Each of them is at the rung container too, and the file runs its probe at the rung kind in CI.
    const files = await readdir(new URL("./probes/", import.meta.url));
    const arms = files.flatMap((file) => KIND_ARM.exec(file)?.[1]?.toUpperCase() ?? []).sort();
    expect(arms.length).toBeGreaterThan(0);
    expect(classesOf("wirelab.probes-kind", "kind")).toEqual(arms);
    const container = new Set(classesOf("wirelab.probes-container", "container"));
    expect(arms.filter((id) => !container.has(id))).toEqual([]);
  });

  it("puts a class at the rung fabric only when the test run of the fabric starts its arm", () => {
    // The rule: the rig wirelab.probes-fabric holds exactly the classes that src/fabric/fabric.container.test.ts starts.
    expect(wireClasses().length).toBeGreaterThan(0);
    expect(classesOf("wirelab.probes-fabric", "fabric")).toEqual(wireClasses());
  });

  it("puts each class with a container arm at the rung vm, and gates it only when rig.yml starts the run in a guest", async () => {
    // The rule: the rig wirelab.probes-vm holds exactly the classes that the command rig vm run starts.
    expect(classesOf("wirelab.probes-vm", "vm")).toEqual(wireClasses());
    const rig = map.rigs.find((one) => one.id === "wirelab.probes-vm");
    const workflow = await readFile(new URL("../../../.github/workflows/rig.yml", import.meta.url), "utf8");
    const job = /^ {4}uses: metrograph-labs\/systems\/\.github\/workflows\/vm-run\.yml@[0-9a-f]{40}\b/m.test(workflow) && /^ {6}argv: .*"rig", "vm", "run"/m.test(workflow);
    // A run with no KVM ends green with no guest. Thus the job of the guest needs a second job that fails for such a run.
    const [, proof = ""] = workflow.split(/^ {4}needs: vm$/m);
    const proves = ["needs.vm.outputs.present", "needs.vm.outputs.status", '"$PRESENT" != true', "exit 1"].every((text) => proof.includes(text));
    expect(proves).toBe(job);
    expect([rig?.state, rig?.gated]).toEqual(job ? ["built", true] : ["planned", false]);
  });

  it("has a patch with the job of the rung vm that still applies, while the patch waits", () => {
    const root = fileURLToPath(new URL("../../..", import.meta.url));
    const patch = "notes/rig-vm-job.patch";
    // A person applies the patch and removes its file. Until then, a change that breaks the patch must write it again.
    if (!existsSync(new URL(`../../../${patch}`, import.meta.url))) return;
    expect(() => execFileSync("git", ["apply", "--check", patch], { cwd: root, stdio: "pipe" })).not.toThrow();
  });

  it("has one reason for each pair that cannot exist, and no reason for a pair that exists", () => {
    expect(absenceProblems(map)).toEqual([]);
    const absent = absentPairs(map);
    expect(absent.length).toBeGreaterThan(0);
    expect(absent.filter((one) => one.reason === "")).toEqual([]);
  });

  it("makes each class with no wire format a code class, which exists only at the rung process", () => {
    const wire = new Set(catalog.classFormats.filter((row) => !CODE_FORMATS.has(row.format)).map((row) => row.class));
    const code = catalog.classes.map((row) => row.id).filter((id) => !wire.has(id));
    expect(classesNeeding("code")).toEqual(code);
    expect(map.traits?.["env"]).toEqual({ process: { gives: ["code", "in-process"] } });
  });

  it("gives the trait in-process to each class with the layer in-process in the catalog, and only to such a class", () => {
    // The layer is a property of the class in the catalog. The map takes it as a need, and only the rung process gives it.
    const layer = catalog.classes
      .filter((row) => row.layer === "in-process")
      .map((row) => row.id)
      .sort();
    expect(layer.length).toBeGreaterThan(0);
    expect(classesNeeding("in-process")).toEqual(layer);
  });

  it("gives no gap to a class with no wire layer at the rung container or a higher rung", () => {
    // The rule: a class that needs code or in-process has cells only at the rung process. Thus its higher pairs are not gaps.
    const local = new Set([...classesNeeding("code"), ...classesNeeding("in-process")]);
    const higher = (map.dimensions["env"] ?? []).filter((env) => env !== "process");
    expect(higher).toContain("container");
    const cells = rigCoverage(map).cells.filter((cell) => local.has(cell.values["class"] ?? "") && cell.values["env"] !== "process");
    expect(cells.map((cell) => `${cell.values["class"] ?? ""}@${cell.values["env"] ?? ""}`)).toEqual([]);
    // Each other built class keeps a gap or a gate at each higher rung.
    const built = classesOf("wirelab.probes").filter((id) => !local.has(id));
    const pairs = new Set(rigCoverage(map).cells.map((cell) => `${cell.values["class"] ?? ""}@${cell.values["env"] ?? ""}`));
    expect(built.flatMap((id) => higher.map((env) => `${id}@${env}`)).filter((pair) => !pairs.has(pair))).toEqual([]);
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
