import { catalog } from "@wirelab/catalog";
import mqttPacket from "mqtt-packet";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyLimitTargets } from "../targets/amplify-realtime.ts";
import {
  ATTACHMENT_LIMIT,
  BINARY_BYTES,
  PACKET_MAXIMUM,
  RECEIVE_MAXIMUM,
  announcedLimitTargets,
  batchBytes,
  inFlightLines,
  limitBreaks,
  limitLine,
  packetSize,
  payloadOfSize,
  payloadPacketLine,
  postLine,
  topicOfSize,
} from "../targets/announced-limits.ts";
import { peerLimitTargets } from "../targets/frame-sweeps.ts";
import { NO_REQUEST } from "../targets/raw-fields.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, keepsAnnouncedLimit, knownFailLines, runProbe } from "./c030.ts";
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
const knownFails = (of: readonly ValueTarget[] = announcedLimitTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

/** This function gives the bytes of `packet` as an MQTT 5.0 client writes them. */
const written = (packet: mqttPacket.Packet): Buffer => mqttPacket.generate(packet, { protocolVersion: 5 });

/** This function parses `buffer` as one packet of MQTT 5.0, as the peer does. */
function parsed(buffer: Buffer): mqttPacket.Packet | undefined {
  const packets: mqttPacket.Packet[] = [];
  const parser = mqttPacket.parser({ protocolVersion: 5 });
  parser.on("packet", (packet: mqttPacket.Packet) => packets.push(packet));
  parser.parse(buffer);
  return packets[0];
}

/** This function gives a PUBLISH at QoS 0 on the topic `t` with `payload`. */
const publishOf = (payload: string): mqttPacket.Packet => ({ cmd: "publish", topic: "c030/t", payload, qos: 0, dup: false, retain: false });

describe("C030: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, announcedLimitTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, announcedLimitTargets)).toEqual([]);
    for (const target of announcedLimitTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("go past the limit only in a bad case, and give a limit and a value to each case", () => {
    for (const one of announcedLimitTargets.flatMap((target) => target.cases)) {
      const past = one.dims["value"] === "limit + 1" || (one.dims["limit"] === "retain available" && one.dims["value"] === "1");
      expect(past, one.detail).toBe(one.control !== true);
      expect(one.dims["limit"], one.detail).toBeDefined();
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(announcedLimitTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C030 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(announcedLimitTargets, (one) => one.control === true);
    const lines = valueLines(announcedLimitTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, or a release that fixed it", () => {
    expect(valueLines(announcedLimitTargets, (one) => one.control !== true).filter((line) => !isFixedFail(line))).toEqual(knownFails());
  });

  it("use the versions of the findings", () => {
    const versions = new Map(announcedLimitTargets.map((one) => [one.package, one.version]));
    expect(versions.get("mqtt")).toBe("5.17.0");
    expect(versions.get("engine.io-client")).toBe("6.6.8");
    expect(versions.get("socket.io-client")).toBe("4.8.4");
    for (const finding of catalog.findings.filter((one) => Object.values(KNOWN).includes(one.id))) {
      // F0082 and F0083 name 5.16.1. The release 5.17.0 of the rig has the same faults.
      expect(finding.package === "mqtt" ? "5.16.1" : versions.get(finding.package), finding.id).toBe(finding.version);
    }
  });
});

describe("the reference checkers of C030", () => {
  it("give the size of an MQTT packet from its remaining length", () => {
    expect(packetSize(0)).toBe(2);
    expect(packetSize(127)).toBe(129);
    expect(packetSize(128)).toBe(131);
    expect(packetSize(16_384)).toBe(16_388);
  });

  it("make a PUBLISH and a SUBSCRIBE of the size of each case, and the peer measures the same size", () => {
    for (const size of [PACKET_MAXIMUM, PACKET_MAXIMUM + 1]) {
      const publish = written(publishOf(payloadOfSize(size)));
      const subscribe = written({ cmd: "subscribe", messageId: 7, subscriptions: [{ topic: topicOfSize(size), qos: 0 }] });
      expect(publish.length).toBe(size);
      expect(subscribe.length).toBe(size);
      expect(packetSize(parsed(publish)?.length ?? 0)).toBe(size);
      expect(packetSize(parsed(subscribe)?.length ?? 0)).toBe(size);
    }
  });

  it("find no broken rule in a packet that keeps the limits", () => {
    expect(limitBreaks({ cmd: "publish", qos: 1, retain: false, length: 62 }, { maximumQoS: 1 })).toEqual([]);
    expect(limitBreaks({ cmd: "publish", qos: 0, retain: false, length: 62 }, { retainAvailable: false })).toEqual([]);
    expect(limitBreaks({ cmd: "publish", qos: 0, retain: true, length: 62 }, { maximumPacketSize: PACKET_MAXIMUM })).toEqual([]);
    expect(limitBreaks({ cmd: "subscribe", length: 62 }, { maximumPacketSize: PACKET_MAXIMUM })).toEqual([]);
    expect(limitLine({ cmd: "publish", topic: "c030/t", qos: 1, retain: false, length: 62 }, { maximumQoS: 1 })).toBe("publish c030/t qos 1");
    expect(limitLine({ cmd: "subscribe", length: 62 }, { maximumPacketSize: PACKET_MAXIMUM })).toBe("subscribe");
  });

  it("find each broken rule of a packet, in the order of the spec", () => {
    expect(limitBreaks({ cmd: "publish", qos: 2, retain: false, length: 10 }, { maximumQoS: 1 })).toEqual(["MQTT-3.2.2-11"]);
    expect(limitBreaks({ cmd: "publish", qos: 0, retain: true, length: 10 }, { retainAvailable: false })).toEqual(["MQTT-3.2.2-14"]);
    expect(limitBreaks({ cmd: "subscribe", length: 63 }, { maximumPacketSize: PACKET_MAXIMUM })).toEqual(["MQTT-3.2.2-15"]);
    const all = { maximumQoS: 1, retainAvailable: false, maximumPacketSize: PACKET_MAXIMUM };
    expect(limitLine({ cmd: "publish", topic: "c030/t", qos: 2, retain: true, length: 63 }, all)).toBe("publish c030/t qos 2 breaks MQTT-3.2.2-11 MQTT-3.2.2-14 MQTT-3.2.2-15");
  });

  it("count the QoS 1 publishes in flight against the Receive Maximum", () => {
    expect(inFlightLines(3, RECEIVE_MAXIMUM, RECEIVE_MAXIMUM)).toEqual(["publish 3 qos 1", "in flight 2"]);
    expect(inFlightLines(3, 3, RECEIVE_MAXIMUM)).toEqual(["publish 3 qos 1", "in flight 3 breaks MQTT-3.3.4-7"]);
  });

  it("measure a polling payload of Engine.IO with base64", () => {
    // Base64 gives 4 bytes for each 3 bytes. A binary packet has the prefix b, and a separator joins 2 packets.
    expect(batchBytes(BINARY_BYTES)).toBe(803);
    const packet = `b${Buffer.alloc(BINARY_BYTES, 1).toString("base64")}`;
    expect(packet.length).toBe(401);
    expect(payloadPacketLine(packet)).toBe("binary 300 bytes");
    expect(payloadPacketLine("4hello")).toBe("message hello");
    expect(payloadPacketLine("1")).toBeUndefined();
    expect(postLine([401, 401, 1], 802)).toBe("each post within maxPayload");
    expect(postLine([803], 803)).toBe("each post within maxPayload");
    expect(postLine([803], 802)).toBe("post of 803 bytes breaks maxPayload 802");
  });

  it("show the count of engine.io-client 6.6.8 below the size of the batch (F0024)", () => {
    // The client starts at 1, adds 1.33 for each binary byte, rounded up, and 2 for each next packet.
    const estimate = 1 + Math.ceil(BINARY_BYTES * 1.33) + 2 + Math.ceil(BINARY_BYTES * 1.33);
    expect(estimate).toBe(801);
    expect(estimate).toBeLessThan(batchBytes(BINARY_BYTES) - 1);
  });

  it("use the default limit of the decoder of socket.io-parser", () => {
    expect(ATTACHMENT_LIMIT).toBe(10);
  });
});

describe("the oracle of C030", () => {
  it("passes the packets of a correct client, and a refusal with an error", () => {
    expect(keepsAnnouncedLimit({ kind: "value", values: ["publish c030/t qos 0"] }, ["publish c030/t qos 0"])).toBe("pass");
    expect(keepsAnnouncedLimit({ kind: "value", values: ["publish 3 qos 1", "in flight 2"] }, ["publish 3 qos 1", "in flight 2"])).toBe("pass");
    expect(keepsAnnouncedLimit({ kind: "error", name: "Error", code: "", message: "Publish refused" }, [])).toBe("pass");
  });

  it("fails a packet past a limit, a packet with no error, and no packet", () => {
    expect(keepsAnnouncedLimit({ kind: "value", values: ["publish c030/t qos 2 breaks MQTT-3.2.2-11"] }, [])).toBe("fail");
    expect(keepsAnnouncedLimit({ kind: "value", values: ["publish 3 qos 1", "in flight 3 breaks MQTT-3.3.4-7"] }, ["publish 3 qos 1", "in flight 2"])).toBe("fail");
    expect(keepsAnnouncedLimit({ kind: "value", values: ["close parse error"] }, ["event files buffers 11"])).toBe("fail");
    expect(keepsAnnouncedLimit({ kind: "value", values: [NO_REQUEST] }, [])).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(keepsAnnouncedLimit({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C030 on the announced limits", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(announcedLimitTargets);
    writeReport(results, "c030-announced-limits");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C030 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = announcedLimitTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "amplify-limit", amplifyLimitTargets);
describeSweep(CLASS_ID, "peer-limit", peerLimitTargets);
