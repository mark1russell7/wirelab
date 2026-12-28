import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { fallbackTargets } from "../targets/fallback-sweeps.ts";
import { callPathTargets } from "../targets/path-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import {
  FALLBACK_KEY,
  broadcastLine,
  customDecode,
  customEncode,
  messageLine,
  postLine,
  pushFrameLine,
  transportPathTargets,
  type SocketMessage,
} from "../targets/transport-paths.ts";
import { CLASS_ID, KNOWN, exactValue, knownFailLines, runProbe } from "./c047.ts";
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
const knownFails = (of: readonly ValueTarget[] = transportPathTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function gives a user broadcast push frame of the serializer of `@supabase/realtime-js`. */
function pushFrame(event: string, encoding: 0 | 1, payload: Uint8Array): Uint8Array {
  const text = (value: string): Buffer => Buffer.from(value, "utf8");
  const [joinRef, ref, topic, name] = [text("1"), text("2"), text("realtime:room"), text(event)];
  const header = [3, joinRef.length, ref.length, topic.length, name.length, 0, encoding];
  return Buffer.concat([Buffer.from(header), joinRef, ref, topic, name, payload]);
}

describe("C047: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, transportPathTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, transportPathTargets)).toEqual([]);
    for (const target of transportPathTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give the cases of a target one data and one pair, so each bad case has a control on the same data", () => {
    for (const target of transportPathTargets) {
      expect(new Set(target.cases.map((one) => one.dims["data"])).size, target.id).toBe(1);
      expect(new Set(target.cases.map((one) => one.dims["pair"])).size, target.id).toBe(1);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(transportPathTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C047 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(transportPathTargets, (one) => one.control === true);
    const lines = valueLines(transportPathTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, or a release that fixed it", () => {
    expect(valueLines(transportPathTargets, (one) => one.control !== true).filter((line) => !isFixedFail(line))).toEqual(knownFails());
  });

  it("use the package of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = transportPathTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
    }
  });

  it("use the versions of the findings, or a release with the same code", () => {
    const versions = new Map(transportPathTargets.map((one) => [one.package, one.version]));
    expect(versions.get("mqtt")).toBe("5.17.0");
    expect(versions.get("phoenix")).toBe("1.8.17");
    expect(versions.get("@grpc/grpc-js")).toBe("1.14.7");
    // F0021 names 2.119.0. The built code of 2.119.0 and 2.119.2 is the same, byte for byte.
    expect(versions.get("@supabase/realtime-js")).toBe("2.119.2");
  });
});

describe("the reference readers of C047", () => {
  it("read a user broadcast push of the Realtime serializer, with a binary or a JSON payload", () => {
    expect(pushFrameLine(pushFrame("blob", 0, Uint8Array.from([1, 2, 3])))).toBe("broadcast blob: bytes 010203");
    expect(pushFrameLine(pushFrame("blob", 1, Buffer.from('{"a":1}')))).toBe('broadcast blob: json {"a":1}');
    expect(pushFrameLine(Uint8Array.from([0, 1, 1]))).toBe("frame of kind 0");
  });

  it("give the JSON lines of F0021: a view of an ArrayBuffer is not bytes in JSON", () => {
    // On the socket, the serializer sends `JSON.stringify` of each payload that is not an `ArrayBuffer`.
    const json = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value));
    expect(broadcastLine("blob", false, json(Uint8Array.from([1, 2, 3])))).toBe('broadcast blob: json {"0":1,"1":2,"2":3}');
    expect(broadcastLine("blob", false, json(Buffer.from([1, 2, 3])))).toBe('broadcast blob: json {"type":"Buffer","data":[1,2,3]}');
  });

  it("give the line of an MQTT message with its topic", () => {
    expect(messageLine("c047/alias", "first")).toBe('message "c047/alias" first');
    expect(messageLine("", "second")).toBe('message "" second');
  });

  it("tell the default form of a Phoenix message from the custom form", () => {
    expect(postLine(JSON.stringify(["1", "1", "room:c047", "phx_join", {}]))).toBe("post phx_join room:c047 in the default form");
    let custom = "";
    customEncode({ join_ref: "1", ref: "1", topic: "room:c047", event: "phx_join", payload: {} }, (encoded) => (custom = encoded));
    expect(postLine(custom)).toBe("post phx_join room:c047 in the custom form");
    expect(postLine("{")).toBe("post that is not JSON");
    expect(postLine("{}")).toBe("post in an unknown form");
  });

  it("decode each message of the custom encoder", () => {
    const message: SocketMessage = { join_ref: "1", ref: "2", topic: "room:c047", event: "phx_reply", payload: { status: "ok" } };
    let encoded = "";
    customEncode(message, (text) => (encoded = text));
    let decoded: SocketMessage | undefined;
    customDecode(encoded, (value) => (decoded = value));
    expect(decoded).toEqual(message);
    expect(FALLBACK_KEY).toBe("phx:fallback:LongPoll");
  });
});

describe("the oracle of C047", () => {
  it("passes the result of the reference path", () => {
    expect(exactValue({ kind: "value", values: ["broadcast blob: bytes 010203"] }, ["broadcast blob: bytes 010203"])).toBe("pass");
  });

  it("fails a different result on the other path, and an error", () => {
    const aliasOk = [messageLine("c047/alias", "first"), messageLine("c047/alias", "second")];
    expect(exactValue({ kind: "value", values: [messageLine("c047/alias", "first"), messageLine("", "second")] }, aliasOk)).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "lost" }, aliasOk)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C047 on the transport paths", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(transportPathTargets);
    writeReport(results, "c047-transport-paths");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C047 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = transportPathTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "call-path", callPathTargets);
describeSweep(CLASS_ID, "fallback", fallbackTargets);
