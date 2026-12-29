import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter, type ProxyCounts } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { aws4fetchTarget, graphqlRequestTarget, partysocketTarget } from "../targets/option-forms.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c042.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C042 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a peer on the route, and the client sends its requests to it through the proxy.
 * `graphql-request` and `aws4fetch` send HTTP requests to a scripted peer. The peer records the method and the target
 * of each request. `partysocket` connects to a WebSocket peer, and the peer records the target of the upgrade request.
 *
 * The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Some cases end before a request: `fetch` refuses the init, `aws4fetch` throws, or the signal is aborted. Thus the
 * test compares the connections of the proxy with the connections that the peers accepted, not with the cases.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C042. Each one sends its requests to a peer on the route. */
const targets = [graphqlRequestTarget("wire"), aws4fetchTarget("wire"), partysocketTarget("wire")];

/** This function checks that each connection of a peer came through the proxy, and that the proxy applied faults. */
async function expectRouted(before: ProxyCounts, peersBefore: number): Promise<void> {
  const peers = peerConnections() - peersBefore;
  expect(peers).toBeGreaterThan(0);
  const added = await proxyCountsAfter(route, before, peers);
  expect(added.connections).toBeGreaterThanOrEqual(peers);
  expect(added.faults).toBeGreaterThan(0);
}

describe.runIf(route !== undefined && arm === undefined)(`C042 at the rung ${wireRungOf()}, on graphql-request, aws4fetch and partysocket`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c042-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    await expectRouted(before, peersBefore);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C042 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const peersBefore = peerConnections();
      const armTargets = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runProbe(armTargets);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base build gives the fails of the release. The fix closes the cells that it covers, and no new fail occurs.
      const covered = (line: string): boolean => (arm.arm.covers ?? [line]).some((cell) => line === cell || line.startsWith(`${cell} | `));
      if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFailLines(armTargets));
      if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFailLines(armTargets).filter((line) => !covered(line)));
      expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
      await expectRouted(before, peersBefore);
    }, 180_000);
  },
);
