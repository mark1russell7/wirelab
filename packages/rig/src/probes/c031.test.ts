import { catalog } from "@wirelab/catalog";
import { DefaultMessageIdProvider } from "mqtt";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { shuffledReplyTargets } from "../targets/echo-sweeps.ts";
import { channelReplyTargets } from "../targets/form-sweeps.ts";
import {
  FIXED_RELEASE_TARGETS,
  NULL_REPLY,
  PACKET_IDS,
  addressOf,
  balanceLines,
  balanceReply,
  operationLine,
  publishIdLine,
  replyMatchingTargets,
} from "../targets/reply-matching.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, exactValue, knownFailLines, runProbe } from "./c031.ts";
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
const knownFails = (of: readonly ValueTarget[] = replyMatchingTargets): string[] => knownFailLines(of);

/** The targets of the releases with a fault. */
const faultyTargets = replyMatchingTargets.filter((one) => !FIXED_RELEASE_TARGETS.includes(one.id));

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C031: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, replyMatchingTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, replyMatchingTargets)).toEqual([]);
    for (const target of replyMatchingTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a fault to each case, and the same fault to the control of each target", () => {
    for (const target of replyMatchingTargets) {
      const faults = new Set(target.cases.map((one) => one.dims["fault"]));
      expect(faults.size, target.id).toBe(1);
      expect([...faults][0], target.id).toBeDefined();
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(replyMatchingTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C031 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(replyMatchingTargets, (one) => one.control === true);
    const lines = valueLines(replyMatchingTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case of a release with a fault, and no fail of a release with the fix", () => {
    expect(valueLines(faultyTargets, (one) => one.control !== true).filter((line) => !isFixedFail(line))).toEqual(knownFails());
    const fixed = replyMatchingTargets.filter((one) => FIXED_RELEASE_TARGETS.includes(one.id));
    expect(fixed.map((one) => one.id)).toEqual(["viem@2.58.1/http-batch"]);
    expect(knownFails(fixed)).toEqual([]);
  });

  it("use the version of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = replyMatchingTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
      expect(target?.version, line).toBe(finding?.version);
    }
  });
});

describe("the reference checkers of C031", () => {
  it("find a PUBLISH whose Packet Identifier is in use", () => {
    expect(publishIdLine("c031/new", 7, new Set([3]))).toBe("publish c031/new");
    expect(publishIdLine("c031/new", 3, new Set([3]))).toBe("publish c031/new breaks MQTT-2.2.1-3");
  });

  it("show that the default id provider of mqtt gives the id of a held PUBLISH again after 65534 ids (F0087)", () => {
    // The provider counts up from a random start and wraps after 65535. It does not know which ids are in use.
    // The client of 5.17.0 skips an id that is in use. The provider itself has no change.
    const provider = new DefaultMessageIdProvider();
    const held = provider.allocate();
    let repeats = 0;
    for (let index = 0; index < PACKET_IDS - 2; index += 1) if (provider.allocate() === held) repeats += 1;
    expect(repeats).toBe(0);
    // The control of the target takes 65533 ids, so its new PUBLISH gets the id before the held id.
    expect(provider.allocate()).not.toBe(held);
    expect(provider.allocate()).toBe(held);
  });

  it("give each address its own balance, from the number of the address", () => {
    expect(addressOf(3)).toBe(`0x${"0".repeat(39)}3`);
    expect(balanceReply({ id: 9, params: [addressOf(10), "latest"] })).toEqual({ jsonrpc: "2.0", id: 9, result: "0xa" });
    expect(NULL_REPLY.id).toBeNull();
    expect(balanceLines(3)).toEqual(["address 1: 1", "address 2: 2", "address 3: 3"]);
    expect(balanceLines(3, 2)).toEqual(["address 1: 1", "address 2: error", "address 3: 3"]);
  });

  it("show the order of viem 2.58.0: a sort by id puts the reply with the id null first (F0150)", () => {
    // The batch of viem 2.58.0 sorts the replies with `a.id - b.id`. The id null counts as 0 in a subtraction.
    const replies = [{ id: 1 }, { id: 2 }, { id: null }];
    const sorted = [...replies].sort((a, b) => Number(a.id) - Number(b.id));
    expect(sorted.map((one) => one.id)).toEqual([null, 1, 2]);
  });

  it("give the line of a message of graphql-transport-ws", () => {
    expect(operationLine({ id: "1", type: "next", payload: { data: { slow: 600 } } })).toBe('next {"slow":600}');
    expect(operationLine({ id: "1", type: "complete" })).toBe("complete");
    expect(operationLine({ id: "1", type: "error" })).toBe("error");
  });
});

describe("the oracle of C031", () => {
  it("passes the exact replies of a correct side", () => {
    expect(exactValue({ kind: "value", values: balanceLines(3, 3) }, balanceLines(3, 3))).toBe("pass");
    expect(exactValue({ kind: "value", values: ["app got first", "app got second"] }, ["app got first", "app got second"])).toBe("pass");
  });

  it("fails a reply for the wrong request, a message 2 times, and an error", () => {
    const moved = ["address 1: error", "address 2: 1", "address 3: 2"];
    expect(exactValue({ kind: "value", values: moved }, balanceLines(3, 3))).toBe("fail");
    expect(exactValue({ kind: "value", values: ["app got first", "app got second", "app got second"] }, ["app got first", "app got second"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "lost" }, ["complete"])).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C031 on the reply matching", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(replyMatchingTargets);
    writeReport(results, "c031-reply-matching");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C031 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = replyMatchingTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "shuffled-reply", shuffledReplyTargets);
describeSweep(CLASS_ID, "channel-reply", channelReplyTargets);
