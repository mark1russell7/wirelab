import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { cellsOf, decodeFailLines } from "../decode-probe.ts";
import { publicRunProblems } from "../security-gate.ts";
import { apacheArrowLoopTarget } from "../targets/apache-arrow-ipc.ts";
import { CLASS_ID, DIMENSIONS, runProbe } from "./c021.ts";
import { writeReport } from "./report.ts";

/** The runs of the probe start only when the environment variable `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each target of C021. */
const targets = [apacheArrowLoopTarget];

describe("C021: the targets and the gate", () => {
  it("runs in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("gives crafted inputs for each cell of the matrix", () => {
    const cells = cellsOf(CLASS_ID, DIMENSIONS);
    expect(cells).toHaveLength(6);
    expect(cells.filter((cell) => apacheArrowLoopTarget.crafted(cell).length === 0)).toEqual([]);
  });
});

describe.runIf(rigEnabled)("C021 on apache-arrow", () => {
  it("finds the known instance again: a record batch block that points at the dictionary batch loops with no end", async () => {
    const run = await runProbe([apacheArrowLoopTarget]);
    writeReport([...run.results], "c021-apache-arrow");
    expect(run.results.filter((one) => !one.control.startsWith("value"))).toEqual([]);
    // The known instance: F0198, apache/arrow-js#547, in the two sizes. A block that points at the schema also loops
    // (W26-R40). A dictionary block that points at a record batch gives an error, and each count case ends.
    expect(decodeFailLines(run).sort()).toEqual(
      ["1 MiB", "small file"].flatMap((size) =>
        ["the record batch block points at the dictionary batch", "the record batch block points at the schema"].map(
          (variant) => `apache-arrow/ipc-loop | pointer to a block of another type | ${size} | ${variant}`,
        ),
      ),
    );
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C021 on an arm", () => {
  it("finds the fault again on the base commit, and no fault of the covered cells on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = arm.arm.targets.map((id) => {
      const target = targets.find((one) => one.id === id);
      if (target === undefined) throw new Error(`The rig has no target "${id}".`);
      return target;
    });
    const run = await runProbe(armTargets);
    writeReport([...run.results], `arm-${arm.arm.id}-${arm.kind}`);
    expect(armRunProblems(arm.arm, arm.kind, decodeFailLines(run))).toEqual([]);
  }, 300_000);
});
