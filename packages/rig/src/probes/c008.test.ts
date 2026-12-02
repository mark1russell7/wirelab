import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { escapeTargets } from "../targets/escape-targets.ts";
import {
  KNOWN_ESCAPES,
  PENDING_ESCAPES,
  escapeCaseProblems,
  escapeLine,
  escapeVerdict,
  knownEscapeFails,
  reportText,
  runEscapeProbe,
  type EscapeResult,
} from "./c008.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the escape probe: its class is C008, and each of its targets is an escape target. */
const escapeArm = arm !== undefined && arm.arm.class === "C008" && arm.arm.targets.every((id) => escapeTargets.some((one) => one.id === id));

/** The finding of each case that fails on the version of the rig, and the tracker item of each new instance. */
const KNOWN = KNOWN_ESCAPES;
const PENDING = PENDING_ESCAPES;

/** This function gives one line for a case or a result: the target and the detail. */
const line = escapeLine;

/** This function gives the line of each known fail of the targets with an id in `ids`, in the order of the cases. */
const knownFails = (ids: readonly string[]): string[] => knownEscapeFails(escapeTargets.filter((target) => ids.includes(target.id)));

/** This function checks each result of a run against the known fails of `ids`. */
function expectKnown(results: readonly EscapeResult[], ids: readonly string[], fails: readonly string[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.verdict === "fail").map(line)).toEqual(fails);
  expect(ids.length).toBeGreaterThan(0);
}

describe("the cases of C008", () => {
  it("use only values of the catalog, and each target has a control", () => {
    expect(escapeCaseProblems(escapeTargets)).toEqual([]);
    for (const target of escapeTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("name a finding of C008 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C008").map((one) => one.finding);
    const cases = escapeTargets.flatMap((target) => target.cases.map((one) => ({ line: line({ target: target.id, detail: one.detail }), one })));
    for (const [key, finding] of Object.entries(KNOWN)) {
      expect(ofClass).toContain(finding);
      expect(cases.find((each) => each.line === key)?.one.control, key).toBe(undefined);
    }
    for (const key of Object.keys(PENDING)) expect(cases.find((each) => each.line === key)?.one, key).toEqual(expect.not.objectContaining({ control: true }));
  });
});

describe("the oracle of C008", () => {
  const settled = { settled: true, outcome: "error event" };
  it("passes only a settled scenario with no escape", () => {
    expect(escapeVerdict({ escapes: [], outcome: settled, fault: undefined })).toBe("pass");
    expect(escapeVerdict({ escapes: ["uncaughtException TypeError: x"], outcome: settled, fault: undefined })).toBe("fail");
    expect(escapeVerdict({ escapes: [], outcome: { settled: false, outcome: "no outcome in 3000 ms" }, fault: undefined })).toBe("fail");
  });

  it("gives no verdict for a fault of the rig", () => {
    const report = { escapes: [], outcome: undefined, fault: "The scenario failed: Error: port" };
    expect(escapeVerdict(report)).toBe("inconclusive");
    expect(reportText(report)).toBe("The scenario failed: Error: port");
  });
});

describe.runIf(rigEnabled)("the escape probe of C008 on each escape target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runEscapeProbe(escapeTargets);
    writeReport(results, "c008-escapes");
    const ids = escapeTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && escapeArm)("the escape probe of C008 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = escapeTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runEscapeProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    const ids = targets.map((one) => one.id);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expectKnown(results, ids, arm.kind === "base" ? knownFails(ids) : []);
  }, 300_000);
});
