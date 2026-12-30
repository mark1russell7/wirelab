/**
 * The kind arm of a probe whose fault is in the bytes of its peer. The kind file of a class imports the container file
 * of that class. Thus the probe, its healthy controls and its known fails are the ones of the container arm.
 *
 * At this rung the client connects to a node port. The rules of kube-proxy send the connection to the pod of the proxy.
 * The proxy connects to the peer through a Service, or through the gateway of the cluster.
 *
 * The outcome pins of the rung `container` hold at this rung too (`pinsAtRung`). So a fail that changes on the route of
 * the cluster fails the gate. The classes whose fault needs a lost connection have their own kind files, with cuts.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { containerRouteOf, scriptRouteOf } from "../peer-route.ts";
import { kindCuts, kindRouteOf, servingPod, untilOnePodServes, untilServed } from "./route.ts";

/** The limit in ms of the wait for a pod that serves. An earlier file can cut the pod at its end. */
const SERVE_LIMIT_MS = 60_000;

/**
 * This function adds the parts of the rung `kind` to the test file of the class `id`. Before the first test it waits for
 * a pod that serves. After the tests of the probe it checks that the same pod served each of them. Out of the rung
 * `kind` the function adds no test that operates.
 */
export function holdKindArm(id: string): void {
  const kind = kindRouteOf(process.env);
  const route = containerRouteOf(process.env);
  let pod = "";

  beforeAll(async () => {
    if (kind === undefined || route === undefined) return;
    await untilOnePodServes(kind, SERVE_LIMIT_MS);
    // A ready pod is not a served node port. The last pair of the peers with a script gets the try, far from the next lease.
    const last = scriptRouteOf(process.env)?.pairs.at(-1);
    if (last === undefined) throw new Error("The rung kind needs the route to the peers with a script: RIG_SCRIPT_CONTROL has no value.");
    await untilServed(route.proxyHost, last.proxy, SERVE_LIMIT_MS);
    pod = servingPod(kind);
  }, 2 * SERVE_LIMIT_MS + 10_000);

  describe.runIf(kind !== undefined && route !== undefined && currentArm(process.env) === undefined)(`the route of ${id} at the rung kind`, () => {
    it("kept one pod of the proxy for the whole probe, and had the peers with a script in a pod of their own", () => {
      if (kind === undefined) throw new Error("The arm needs the kind route.");
      expect(kindCuts()).toEqual([]);
      expect(servingPod(kind)).toBe(pod);
      expect(scriptRouteOf(process.env)).toBeDefined();
    });
  });
}
