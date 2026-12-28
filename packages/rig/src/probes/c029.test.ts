import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { reservedValueTargets } from "../targets/frame-sweeps.ts";
import { NO_REQUEST } from "../targets/raw-fields.ts";
import { ALIAS_MAXIMUM, connectLines, offsetReference, publishBreaks, publishLine, reservedFieldTargets } from "../targets/reserved-fields.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, keepsFieldRules, knownFailLines, runProbe } from "./c029.ts";
import { isFixedFail } from "./fixed-fails.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = reservedFieldTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function gives a PUBLISH of the topic `t` with the QoS `qos` and the fields `fields`, for the spec checker. */
const publish = (qos: 0 | 1, fields: { readonly topic?: string; readonly dup?: boolean; readonly topicAlias?: number; readonly subscriptionIdentifier?: number } = {}) => ({
  topic: fields.topic ?? "t",
  qos,
  dup: fields.dup ?? false,
  properties: {
    ...(fields.topicAlias === undefined ? {} : { topicAlias: fields.topicAlias }),
    ...(fields.subscriptionIdentifier === undefined ? {} : { subscriptionIdentifier: fields.subscriptionIdentifier }),
  },
});

describe("C029: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, reservedFieldTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, reservedFieldTargets)).toEqual([]);
    for (const target of reservedFieldTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a field of the class only to a bad case, and a source to each case", () => {
    for (const one of reservedFieldTargets.flatMap((target) => target.cases)) {
      expect(one.dims["field"] === undefined, one.detail).toBe(one.control === true);
      expect(one.dims["source"], one.detail).toBeDefined();
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(reservedFieldTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C029 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(reservedFieldTargets, (one) => one.control === true);
    const lines = valueLines(reservedFieldTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, or a release that fixed it", () => {
    expect(valueLines(reservedFieldTargets, (one) => one.control !== true).filter((line) => !isFixedFail(line))).toEqual(knownFails());
  });

  it("use the versions of the findings", () => {
    const versions = new Map(reservedFieldTargets.map((one) => [one.package, one.version]));
    expect(versions.get("mqtt")).toBe("5.17.0");
    expect(versions.get("socket.io-client")).toBe("4.8.4");
    for (const finding of catalog.findings.filter((one) => Object.values(KNOWN).includes(one.id))) {
      expect(versions.get(finding.package), finding.id).toBe(finding.version);
    }
  });
});

describe("the reference checkers of C029", () => {
  it("find no broken rule in a valid PUBLISH", () => {
    expect(publishBreaks(publish(0), ALIAS_MAXIMUM)).toEqual([]);
    expect(publishBreaks(publish(1, { dup: true }), ALIAS_MAXIMUM)).toEqual([]);
    expect(publishBreaks(publish(1, { topicAlias: ALIAS_MAXIMUM }), ALIAS_MAXIMUM)).toEqual([]);
    expect(publishLine(publish(1, { topicAlias: 1 }))).toBe("publish t qos 1");
  });

  it("find each broken rule of a PUBLISH, in the order of the spec", () => {
    expect(publishBreaks(publish(0, { dup: true }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.1-2"]);
    expect(publishBreaks(publish(0, { topic: "a/+/b" }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.2-2"]);
    expect(publishBreaks(publish(1, { topic: "a/#" }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.2-2"]);
    expect(publishBreaks(publish(0, { topicAlias: 0 }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.2-8"]);
    expect(publishBreaks(publish(1, { topicAlias: ALIAS_MAXIMUM + 1 }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.2-9"]);
    expect(publishBreaks(publish(1, { subscriptionIdentifier: 5 }), ALIAS_MAXIMUM)).toEqual(["MQTT-3.3.4-6"]);
    expect(publishLine(publish(0, { dup: true, topicAlias: 0, subscriptionIdentifier: 5 }))).toBe("publish t qos 0 breaks MQTT-3.3.1-2 MQTT-3.3.2-8 MQTT-3.3.4-6");
  });

  it("read the pid and the offset of a CONNECT payload of Socket.IO", () => {
    expect(connectLines('{"pid":"pid-1","offset":"offset-1"}')).toEqual(offsetReference("offset-1"));
    expect(connectLines('{"pid":"pid-1","offset":"hello"}')).toEqual(offsetReference("hello"));
    expect(connectLines('{"pid":"pid-1"}')).toEqual(['pid "pid-1"', "offset none"]);
    expect(connectLines("")).toEqual(["pid none", "offset none"]);
    expect(connectLines("{")).toEqual(["not json {"]);
  });
});

describe("the oracle of C029", () => {
  it("passes a packet that keeps the rules, and a refusal with an error", () => {
    expect(keepsFieldRules({ kind: "value", values: ["publish c029/t qos 0"] }, ["publish c029/t qos 0"])).toBe("pass");
    expect(keepsFieldRules({ kind: "value", values: offsetReference("offset-1") }, offsetReference("offset-1"))).toBe("pass");
    expect(keepsFieldRules({ kind: "error", name: "Error", code: "", message: "Invalid Topic Alias" }, ["publish c029/t qos 0"])).toBe("pass");
  });

  it("fails a packet that breaks a rule, an offset from the app and no packet", () => {
    expect(keepsFieldRules({ kind: "value", values: ["publish c029/t qos 0 breaks MQTT-3.3.2-8"] }, ["publish c029/t qos 0"])).toBe("fail");
    expect(keepsFieldRules({ kind: "value", values: offsetReference("hello") }, offsetReference("offset-1"))).toBe("fail");
    expect(keepsFieldRules({ kind: "value", values: [NO_REQUEST] }, offsetReference("offset-1"))).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(keepsFieldRules({ kind: "timeout", limitMs: 5 }, ["publish c029/t qos 0"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C029 on the reserved fields", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(reservedFieldTargets);
    writeReport(results, "c029-reserved-fields");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C029 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = reservedFieldTargets.filter((one) => arm.arm.targets.includes(one.id));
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
  }, 180_000);
});

describeSweep(CLASS_ID, "reserved-value", reservedValueTargets);
