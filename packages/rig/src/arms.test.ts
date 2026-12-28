import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { ARMS, armProblems, armRunProblems } from "./arms.ts";
import { apacheArrowLoopTarget, apacheArrowRegionTarget } from "./targets/apache-arrow-ipc.ts";
import { apacheArrowTarget } from "./targets/apache-arrow.ts";
import { apacheArrowStateTarget } from "./targets/state-apache-arrow.ts";
import { awsSdkS3Target } from "./targets/aws-sdk-s3.ts";
import { callbackThrowTargets } from "./targets/callback-throws.ts";
import { causeTargets } from "./targets/cause-targets.ts";
import { inputWriteTargets } from "./targets/input-writes.ts";
import { dnsPacketCodecTarget } from "./targets/codec-dns-packet.ts";
import { connectWebTargets } from "./targets/connect-web.ts";
import { drainTargets } from "./targets/drain-targets.ts";
import { escapeTargets } from "./targets/escape-targets.ts";
import { graphqlWsTargets } from "./targets/graphql-ws.ts";
import { headerMergeTargets } from "./targets/header-merges.ts";
import { keyTargets } from "./targets/key-targets.ts";
import { lifecycleTargets } from "./targets/lifecycle-targets.ts";
import { optionFormTargets } from "./targets/option-forms.ts";
import { rangeTargets } from "./targets/range-targets.ts";
import { replyTargets } from "./targets/reply-targets.ts";
import { roundTripTargets } from "./targets/round-trip.ts";
import { protoKeyTargets } from "./targets/proto-keys.ts";
import { reservedFieldTargets } from "./targets/reserved-fields.ts";
import { bsonEjsonTarget } from "./targets/scalar-bson.ts";
import { settleTargets } from "./targets/settle-targets.ts";
import { signalrTarget } from "./targets/signalr.ts";
import { sockjsClientTargets } from "./targets/sockjs-client.ts";
import { stompSessionTarget } from "./targets/stompjs-session.ts";
import { terminalEventTargets } from "./targets/terminal-events.ts";
import { transportPathTargets } from "./targets/transport-paths.ts";
import { typeTargets } from "./targets/type-targets.ts";
import { valueFormTargets } from "./targets/value-forms.ts";
import { utf8DecoderTargets } from "./targets/utf8-decoders.ts";
import { websocketNodeTarget } from "./targets/websocket-node.ts";
import { wireTargets } from "./targets/wire-targets.ts";
import { falsyValueTargets } from "./targets/falsy-values.ts";
import { apacheArrowEndiannessTarget } from "./targets/flag-apache-arrow.ts";
import { fieldRangeTargets } from "./targets/codec-sweeps.ts";
import { grpcWebFormTargets } from "./targets/form-sweeps.ts";
import { headerCaseTargets, refusedCauseTargets } from "./targets/http-sweeps.ts";
import { falsyMessageTargets } from "./targets/socket-sweeps.ts";

/** Each target of the rig, from each list of targets. An arm of each class can name a target of these lists. */
const ids = [
  ...connectWebTargets,
  apacheArrowTarget,
  apacheArrowRegionTarget,
  apacheArrowLoopTarget,
  apacheArrowStateTarget,
  awsSdkS3Target,
  ...replyTargets,
  ...sockjsClientTargets,
  stompSessionTarget,
  signalrTarget,
  ...graphqlWsTargets,
  ...keyTargets,
  ...causeTargets,
  ...wireTargets,
  ...lifecycleTargets,
  ...transportPathTargets,
  ...typeTargets,
  ...escapeTargets,
  ...drainTargets,
  ...settleTargets,
  websocketNodeTarget,
  ...rangeTargets,
  dnsPacketCodecTarget,
  bsonEjsonTarget,
  ...roundTripTargets,
  ...optionFormTargets,
  ...inputWriteTargets,
  ...headerMergeTargets,
  ...protoKeyTargets("memory"),
  ...reservedFieldTargets,
  ...terminalEventTargets,
  ...utf8DecoderTargets,
  ...falsyValueTargets,
  ...falsyMessageTargets,
  ...refusedCauseTargets,
  ...headerCaseTargets,
  ...valueFormTargets,
  ...grpcWebFormTargets,
  ...fieldRangeTargets,
  ...callbackThrowTargets,
  apacheArrowEndiannessTarget,
].map((one) => one.id);

describe("the arms", () => {
  it("name only targets of the rig, with full commits", () => {
    const patchExists = (path: string): boolean => existsSync(fileURLToPath(new URL(`../${path}`, import.meta.url)));
    expect(armProblems(ARMS, ids, patchExists)).toEqual([]);
  });

  // The arm shows one known fault of the class on the two versions. A finding with no published fix has no arm.
  it("give each proven class at least one known fault with a run on its base version and a run on its fixed version", () => {
    const withArm = new Set(ARMS.map((arm) => arm.class));
    const proven = catalog.probes.filter((probe) => probe.state === "proven").map((probe) => probe.class);
    expect(proven.length).toBeGreaterThan(0);
    expect(proven.filter((id) => !withArm.has(id))).toEqual([]);
  });

  it("find each problem of a bad arm", () => {
    const good = ARMS[0];
    if (good === undefined) throw new Error("The rig has no arm.");
    const bad = { ...good, targets: ["none"], base: "abc", patch: "none.patch", copy: [], folder: "packages/a", sparse: ["packages/ab"] };
    expect(armProblems([good, good, bad], ["aws-sdk/s3-select-object-content"], (path) => path !== "none.patch")).toEqual([
      `${good.id}: the id is not unique.`,
      `${good.id}: the id is not unique.`,
      `${good.id}: the rig has no target "none".`,
      `${good.id}: the arm has a fix commit or a patch, and not the two.`,
      `${good.id}: each commit is a full SHA of 40 hex digits.`,
      `${good.id}: the patch "none.patch" does not exist.`,
      `${good.id}: the arm copies no folder.`,
      `${good.id}: the sparse checkout does not hold the folder "packages/a".`,
    ]);
  });

  it("judge a run of an arm by the cells that its fix covers", () => {
    const good = ARMS[0];
    if (good === undefined) throw new Error("The rig has no arm.");
    // The first arm has no field `covers`.
    const all = good;
    expect(all.covers).toBeUndefined();
    const part = { ...good, covers: ["t | a"] };
    expect(armRunProblems(all, "base", [])).toEqual(["The base commit gives no fail."]);
    expect(armRunProblems(all, "base", ["t | b | v"])).toEqual([]);
    expect(armRunProblems(all, "fixed", ["t | b | v"])).toEqual(["The fix does not close: t | b | v"]);
    expect(armRunProblems(part, "base", ["t | b | v"])).toEqual(["The base commit does not fail: t | a"]);
    expect(armRunProblems(part, "base", ["t | a | v"])).toEqual([]);
    expect(armRunProblems(part, "fixed", ["t | b | v"])).toEqual([]);
    expect(armRunProblems(part, "fixed", ["t | a | v", "t | ab | v"])).toEqual(["The fix does not close: t | a | v"]);
  });
});
