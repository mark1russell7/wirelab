import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { fieldValues, DECODE_PATHS, protoKeyTargets } from "../targets/proto-keys.ts";
import { CLASS_ID, failOutcomeLines, KNOWN, knownFailLines, knownOutcomeLines, refusedOrExact, runProbe } from "./c002.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The targets of C002 that read their documents from memory. */
const targets = protoKeyTargets("memory");

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C002: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each path has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const pathOf = (detail: string): string => detail.replace(/ with the key .*$/, "");
    for (const target of targets) {
      const paths = new Set(target.cases.map((one) => pathOf(one.detail)));
      const controlled = new Set(target.cases.filter((one) => one.control === true).map((one) => pathOf(one.detail)));
      const bad = new Set(target.cases.filter((one) => one.control !== true).map((one) => pathOf(one.detail)));
      expect([...controlled].sort(), target.id).toEqual([...paths].sort());
      expect([...bad].sort(), target.id).toEqual([...paths].sort());
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(targets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C002 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(targets, (one) => one.control === true);
    const lines = valueLines(targets);
    for (const [line, known] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(known.finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("read the same cases from the wire as from memory", () => {
    const wire = protoKeyTargets("wire");
    expect(valueLines(wire)).toEqual(valueLines(targets));
    expect(wire.flatMap((one) => one.cases.map((each) => each.expected))).toEqual(targets.flatMap((one) => one.cases.map((each) => each.expected)));
    expect(publicRunProblems(catalog, CLASS_ID, wire.map((one) => one.package))).toEqual([]);
  });
});

describe("the input of C002", () => {
  it("has the key of the case in the bytes of the peer, for each path and each value", () => {
    for (const path of DECODE_PATHS) {
      for (const value of ["control", "object", "null"] as const) {
        const key = value === "control" ? "alice" : "__proto__";
        expect(Buffer.from(path.bytes(key, value)).includes(key), `${path.name} ${value}`).toBe(true);
      }
    }
  });
});

describe("the oracle of C002", () => {
  it("passes an error or the own key with the usual prototype, and fails a key that sets the prototype", () => {
    const expected = ["keys __proto__", "prototype Object.prototype"];
    expect(refusedOrExact({ kind: "value", values: expected }, expected)).toBe("pass");
    expect(refusedOrExact({ kind: "error", name: "BSONError", code: "", message: "refused" }, expected)).toBe("pass");
    expect(refusedOrExact({ kind: "value", values: ["keys", "prototype null"] }, expected)).toBe("fail");
    expect(refusedOrExact({ kind: "timeout", limitMs: 5 }, expected)).toBe("inconclusive");
  });

  it("reads the own keys and the prototype of the fields", () => {
    const own: Record<string, unknown> = {};
    Object.defineProperty(own, "__proto__", { value: { isAdmin: true }, enumerable: true, configurable: true, writable: true });
    expect(fieldValues(own)).toEqual(["keys __proto__", "prototype Object.prototype"]);
    expect(fieldValues(Object.create({ isAdmin: true }) as object)).toEqual(["keys", "prototype an object with the own keys isAdmin"]);
    expect(fieldValues(Object.create(null) as object)).toEqual(["keys", "prototype null"]);
  });
});

describe.runIf(rigEnabled)("C002 on each wire key `__proto__`", () => {
  it("finds the known instances again with their outcomes, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c002-proto-keys");
    expectSound(results);
    expect(failOutcomeLines(results)).toEqual(knownOutcomeLines(targets));
  });
});

describe.runIf(rigEnabled)("C002 on each wire key `__proto__` from a peer at the rung process", () => {
  it("finds the known instances again after a read from a socket, with their outcomes, and each control passes", async () => {
    const wire = protoKeyTargets("wire");
    const results = await runProbe(wire);
    writeReport(results, "c002-proto-keys-wire");
    expectSound(results);
    expect(failOutcomeLines(results)).toEqual(knownOutcomeLines(wire));
    expect(knownFailLines(wire)).toEqual(Object.keys(KNOWN));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C002 on an arm", () => {
  it("finds the fault again on the base commit, and no fault on the commit of the fix, from memory and from a peer", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    // C002 is a security class. The gate holds each arm too.
    expect(publicRunProblems(catalog, CLASS_ID, [arm.arm.package])).toEqual([]);
    for (const via of ["memory", "wire"] as const) {
      const armTargets = protoKeyTargets(via).filter((one) => arm.arm.targets.includes(one.id));
      expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
      const results = await runProbe(armTargets);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-${via}`);
      expectSound(results);
      expect(failOutcomeLines(results), via).toEqual(arm.kind === "base" ? knownOutcomeLines(armTargets) : []);
      expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results)), via).toEqual([]);
    }
  });
});
