import { catalog } from "@wirelab/catalog";
import { tableFromArrays, tableToIPC } from "apache-arrow";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { framesOf, frameBoundTargets, HEADER, IPC_BEFORE, IPC_REFERENCE, ipcLines, referenceArrowLines, referenceDnsLines, skippedFrame, wireFrameTargets } from "../targets/frame-bounds.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c018.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = frameBoundTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C018: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, frameBoundTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, frameBoundTargets)).toEqual([]);
    for (const target of frameBoundTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(frameBoundTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C018 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(frameBoundTargets, (one) => one.control === true);
    const lines = valueLines(frameBoundTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(frameBoundTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C018", () => {
  const wire = wireFrameTargets();

  it("are the targets in memory with no viem target, because the IPC transport of viem connects only to a socket path", () => {
    expect(wire.map((one) => one.id)).toEqual(frameBoundTargets.filter((one) => one.id !== "viem/ipc-frames").map((one) => one.id));
  });

  it("have the lines, the controls and the expected values of the targets in memory", () => {
    for (const target of wire) {
      const memory = frameBoundTargets.find((one) => one.id === target.id);
      expect(valueLines([target]), target.id).toEqual(valueLines(memory === undefined ? [] : [memory]));
      expect(target.cases.map((one) => one.control === true), target.id).toEqual(memory?.cases.map((one) => one.control === true));
      expect(target.cases.map((one) => one.expected), target.id).toEqual(memory?.cases.map((one) => one.expected));
    }
  });

  it("know a fail for each bad case, and the gate holds them", () => {
    expect(valueLines(wire, (one) => one.control !== true)).toEqual(knownFails(wire));
    expect(publicRunProblems(catalog, CLASS_ID, wire.map((one) => one.package))).toEqual([]);
  });
});

describe("the reference readers of C018", () => {
  it("frame an Arrow IPC stream by the declared lengths, and skip a Tensor message with its body", () => {
    const visible = tableToIPC(tableFromArrays({ x: Int32Array.of(1, 2, 3) }), "stream");
    const hidden = tableToIPC(tableFromArrays({ x: Int32Array.of(9) }), "stream");
    const [schema, batch] = framesOf(visible);
    const hiddenBatch = framesOf(hidden)[1];
    if (schema === undefined || batch === undefined || hiddenBatch === undefined) throw new Error("The streams of the test have no Schema or no RecordBatch.");
    expect([schema.headerType, batch.headerType]).toEqual([HEADER.schema, HEADER.recordBatch]);
    const tensor = skippedFrame(visible.slice(batch.start, batch.end), HEADER.tensor, hidden.slice(hiddenBatch.start, hiddenBatch.end));
    const end = visible.slice(batch.end);
    const stream = new Uint8Array([...visible.subarray(schema.start, schema.end), ...tensor, ...visible.subarray(batch.start, batch.end), ...end]);
    expect(framesOf(stream).map((one) => one.headerType)).toEqual([HEADER.schema, HEADER.tensor, HEADER.recordBatch]);
    expect(referenceArrowLines(stream)).toEqual(["rows 3", "x [1,2,3]"]);
  });

  it("frame a TCP stream of DNS messages by the 2-byte length, and wait for a frame that is not complete", () => {
    // Two frames: a query with the id 5 for `a.b`, and the first 3 bytes of a frame of 29 bytes.
    const query = Buffer.from("0005010000010000000000000161016200" + "00010001", "hex");
    const stream = Buffer.concat([Buffer.from([0, query.length]), query, Buffer.from([0, 29, 0])]);
    expect(referenceDnsLines(stream)).toEqual(["id 5", "question A a.b", "wait for 28 more bytes"]);
    expect(referenceDnsLines(Buffer.concat([Buffer.from([0, query.length]), query]))).toEqual(["id 5", "question A a.b", "end of the stream"]);
  });

  it("pass only the exact lines of the reference", () => {
    expect(exactValue({ kind: "value", values: ["rows 3", "x [1,2,3]"] }, ["rows 3", "x [1,2,3]"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["rows 6", "x [666,777,888,1,2,3]"] }, ["rows 3", "x [1,2,3]"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "Cannot decode name (bad label)" }, ["id 1", "end of the stream"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, IPC_REFERENCE)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C018 on the fixed release of viem", () => {
  it("gives the lines of the reference after a stray closing brace, so the reference is the lines of a correct reader", async () => {
    expect(await ipcLines("fixed", IPC_BEFORE["stray closing brace"])).toEqual(IPC_REFERENCE);
  }, 30_000);
});

describe.runIf(rigEnabled)("C018 on the frame bounds", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(frameBoundTargets);
    writeReport(results, "c018-frame-bounds");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(rigEnabled)("C018 on the frame bounds from a peer at the rung process", () => {
  it("finds the known instances again in the pieces of a socket, and each control passes", async () => {
    // The peer listens on the loopback address. The arm of `c018.container.test.ts` sends the same cases through the fault proxy.
    const wire = wireFrameTargets();
    const results = await runProbe(wire);
    writeReport(results, "c018-frame-bounds-wire");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(wire));
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C018 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = frameBoundTargets.filter((one) => arm.arm.targets.includes(one.id));
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFails(armTargets));
    // The fix closes the cells that it covers. Each other known fail stays, and no new fail occurs.
    const covered = (line: string): boolean => (arm.arm.covers ?? [line]).some((cell) => line === cell || line.startsWith(`${cell} | `));
    if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFails(armTargets).filter((line) => !covered(line)));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  }, 60_000);
});
