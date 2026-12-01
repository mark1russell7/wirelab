import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { cellText, cellsOf, decodeFailLines } from "../decode-probe.ts";
import { publicRunProblems } from "../security-gate.ts";
import { apacheArrowRegionTarget } from "../targets/apache-arrow-ipc.ts";
import { CLASS_ID, DIMENSIONS, runProbe } from "./c020.ts";
import { writeReport } from "./report.ts";

/** The runs of the probe start only when the environment variable `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each target of C020. */
const targets = [apacheArrowRegionTarget];

/** The cells that the Arrow IPC format does not have: an ABI head, a value of size 0 and a start of a row count. */
const ARROW_EMPTY_CELLS = [
  "head of a static parameter | end past the body",
  "head of a static parameter | start past the data",
  "head of a static parameter | size below the minimum",
  "head of a static parameter | size 0",
  "nested field | size 0",
  "nested container size | start past the data",
];

describe("C020: the targets and the gate", () => {
  it("runs in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("gives crafted inputs for each cell of the Arrow format, and none for the cells that it does not have", () => {
    const empty = cellsOf(CLASS_ID, DIMENSIONS)
      .filter((cell) => apacheArrowRegionTarget.crafted(cell).length === 0)
      .map((cell) => cellText(cell, DIMENSIONS));
    expect(empty.sort()).toEqual([...ARROW_EMPTY_CELLS].sort());
  });
});

describe.runIf(rigEnabled)("C020 on apache-arrow", () => {
  it("finds the known instances again: regions past the body, bad value offsets and short columns read with no error", async () => {
    const run = await runProbe([apacheArrowRegionTarget]);
    writeReport([...run.results], "c020-apache-arrow");
    expect(run.results.filter((one) => !one.control.startsWith("value"))).toEqual([]);
    // The known instances: F0199 (apache/arrow-js#548), F0239 (#556: the value offsets of a Utf8 column) and F0240
    // (#557: a column shorter than its batch). 21.2.0 reads each crafted region with no error.
    expect(decodeFailLines(run)).toEqual(expect.arrayContaining([
      "apache-arrow/ipc-regions | buffer of a column | end past the body | the data of x ends 8 bytes after the body",
      "apache-arrow/ipc-regions | nested container size | end past the body | the batch and each column declare 6 rows, and the buffers hold 4",
      "apache-arrow/ipc-regions | nested field | end past the body | the last value offset of s ends 8 bytes after its data",
      "apache-arrow/ipc-regions | nested field | start past the data | the value 3 of s starts 8 bytes after its data",
      "apache-arrow/ipc-regions | nested field | size below the minimum | the value 2 of s has size -1",
      "apache-arrow/ipc-regions | nested container size | size below the minimum | the column x declares 2 rows in a batch of 4",
      "apache-arrow/ipc-regions | nested container size | size 0 | the column x declares 0 rows in a batch of 4",
    ]));
    expect(decodeFailLines(run)).toHaveLength(run.results.length);
    expect(run.results).toHaveLength(10);
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C020 on an arm", () => {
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
  }, 120_000);
});
