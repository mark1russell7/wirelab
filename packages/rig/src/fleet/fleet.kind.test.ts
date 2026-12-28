import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe } from "vitest";
import { kindRouteOf, kubectl, untilServed } from "../kind/route.ts";
import { PROXY_APP } from "../kind/objects.ts";
import { fleetChecks } from "./checks.test-kit.ts";
import { FLEET_APP, FLEET_SERVICES, fleetObjects } from "./objects.ts";

/**
 * The checks of the fleet at the rung `kind`. Three pods hold the servers. kube-proxy is the balancer, with and with no
 * session affinity, and a deletion of a pod stops a server. The client connects to the node ports of the worker.
 *
 * The fault proxy of the rung is not in the route. The fleet uses only its image, because each node has that image.
 */
const kind = kindRouteOf(process.env);
const host = process.env["RIG_PROXY_HOST"] ?? "";

/** The node ports of the two Services. The fault proxy has the node ports 30200 to 30231. */
const nodePorts = { sticky: 30_240, spread: 30_241 };

describe.runIf(kind !== undefined)("the fleet as pods behind Services", () => {
  const cluster = (args: readonly string[], input?: string): string => {
    if (kind === undefined) throw new Error("The rung is not kind.");
    return kubectl(kind, args, input);
  };

  beforeAll(async () => {
    if (host === "") throw new Error("The rung kind needs the environment variable RIG_PROXY_HOST.");
    const image = cluster(["get", `deployment/${PROXY_APP}`, "--output", "jsonpath={.spec.template.spec.containers[0].image}"]);
    const source = readFileSync(new URL("./fleet-server.ts", import.meta.url), "utf8");
    cluster(["apply", "--filename", "-"], JSON.stringify({ apiVersion: "v1", kind: "List", items: fleetObjects({ image, source, nodePorts }) }));
    try {
      cluster(["rollout", "status", `deployment/${FLEET_APP}`, "--timeout=25s"]);
    } catch (error) {
      console.info(cluster(["describe", "pods", "--selector", `app=${FLEET_APP}`]));
      throw error;
    }
    // kube-proxy adds the rules of a Service some time after its pods are ready.
    for (const port of Object.values(nodePorts)) await untilServed(host, port, 60_000);
  }, 120_000);

  afterAll(() => {
    if (kind !== undefined) cluster(["delete", `deployment/${FLEET_APP}`, `configmap/${FLEET_APP}`, ...Object.values(FLEET_SERVICES).map((name) => `service/${name}`), "--wait=false", "--ignore-not-found"]);
  });

  fleetChecks(() => ({
    sticky: `http://${host}:${String(nodePorts.sticky)}`,
    spread: `http://${host}:${String(nodePorts.spread)}`,
    stop: (name) => void cluster(["delete", `pod/${name}`, "--wait=false"]),
  }));
});
