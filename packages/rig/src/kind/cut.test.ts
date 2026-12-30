import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureChecks } from "../check-capture.ts";
import { peerListen } from "../peer-route.ts";
import { startTestRoute, type TestRoute } from "../route.test-kit.ts";
import { cutProxyPod, kindRouteOf, takeRouteWaits, untilRouteServes, untilServed } from "./route.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** This function gives the kind route of the test route `route`. */
function kindOf(route: TestRoute) {
  const kind = kindRouteOf(route.env);
  if (kind === undefined) throw new Error("The test route has no kind route.");
  return kind;
}

/** This function starts a peer that accepts and sends nothing, and gives its sockets and its end. */
async function startSilentPeer(route: TestRoute) {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => undefined);
  });
  const { host, port } = peerListen(route.env);
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  return {
    server,
    sockets,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** This function opens a connection to the proxy of `route`, and waits until the peer accepts it. */
async function openThrough(route: TestRoute, peer: { readonly server: ReturnType<typeof createServer> }): Promise<Socket> {
  const accepted = once(peer.server, "connection");
  const socket = connect({ host: "127.0.0.1", port: route.proxyPort });
  socket.on("error", () => undefined);
  await accepted;
  return socket;
}

describe.skipIf(process.platform === "win32")("a cut whose pod is gone before the close of its connections arrives", () => {
  it("still gives the backoff cell of partysocket its close event, so the cell ends with the known fail F0048", async () => {
    const route = await startTestRoute();
    for (const [name, value] of Object.entries(route.env)) vi.stubEnv(name, value);
    // The target reads the kind route when its module loads.
    vi.resetModules();
    const { partysocketLifecycleTarget } = await import("../targets/partysocket.ts");
    const { lifecycleFailLines, lifecycleRigProblems, runLifecycleProbe } = await import("../probes/c013.ts");
    try {
      const results = await runLifecycleProbe([{ ...partysocketLifecycleTarget, cells: partysocketLifecycleTarget.cells.filter((one) => one.phase === "backoff") }]);
      expect(lifecycleRigProblems(results)).toEqual([]);
      expect(lifecycleFailLines(results)).toEqual(["partysocket/ws | reconnect() during a backoff wait of 10 s: state closed, 0 sessions on the peer"]);
    } finally {
      await route.close();
    }
    // The limit of the cell (75 s) ends first, so a cell that waits for ever gives its own error.
  }, 90_000);

  it("still gives the retry case of pusher-js its close event, also when the pod ends late", async () => {
    const route = await startTestRoute({ pod: "ends late" });
    for (const [name, value] of Object.entries(route.env)) vi.stubEnv(name, value);
    vi.resetModules();
    const { pusherRetryTargetOf } = await import("../targets/late-events.ts");
    try {
      const control = pusherRetryTargetOf("wire").cases.find((one) => one.control === true);
      expect(await control?.run()).toEqual({ kind: "value", values: ["sockets 2", "socket 2 open"] });
    } finally {
      await route.close();
    }
  }, 90_000);

  it("resets the client and the peer of each old connection, and keeps a connection from after the cut", async () => {
    const route = await startTestRoute();
    const peer = await startSilentPeer(route);
    const capture = captureChecks();
    try {
      const old = await openThrough(route, peer);
      const closed = Promise.all([old, peer.sockets[0]].map((socket) => new Promise<void>((resolve) => socket?.once("close", () => resolve()))));
      const cut = cutProxyPod(kindOf(route));
      const young = await openThrough(route, peer);
      expect(cut.pod).toBe("pod/old");
      expect(await cut.reset).toBe(2);
      await closed;
      expect([young.destroyed, peer.sockets[1]?.destroyed]).toEqual([false, false]);
      const [span] = await capture.telemetry.spans();
      expect(span?.name).toBe("rig.check pod-cut");
      expect(span?.attributes).toMatchObject({ "k8s.pod.name": "old", "rig.cut.reset": 2, "rig.check.outcome": "ok" });
      young.destroy();
    } finally {
      await capture.end();
      await peer.close();
      await route.close();
    }
  });

  it("resets nothing when the pod did not end, and gives an error record", async () => {
    const route = await startTestRoute({ pod: "stays" });
    const peer = await startSilentPeer(route);
    const capture = captureChecks();
    try {
      const old = await openThrough(route, peer);
      expect(await cutProxyPod(kindOf(route)).reset).toBeUndefined();
      expect(old.destroyed).toBe(false);
      const logs = await capture.telemetry.logRecords();
      expect(logs).toHaveLength(1);
      old.destroy();
    } finally {
      await capture.end();
      await peer.close();
      await route.close();
    }
  });
});

describe.skipIf(process.platform === "win32")("a cut whose old pod still accepts connections while the new pod starts", () => {
  it("does not end the wait for the route before the new pod serves", async () => {
    const route = await startTestRoute({ newPodAfterS: 1.5 });
    const peer = await startSilentPeer(route);
    const capture = captureChecks();
    try {
      const kind = kindOf(route);
      await untilRouteServes(kind, "127.0.0.1", route.proxyPort, 10_000);
      takeRouteWaits();
      cutProxyPod(kind);
      // This wait alone ends at once: the old pod accepts the connection.
      await untilServed("127.0.0.1", route.proxyPort, 10_000);
      expect(peer.sockets).toHaveLength(1);
      await untilRouteServes(kind, "127.0.0.1", route.proxyPort, 10_000);
      const [wait] = takeRouteWaits();
      expect(wait?.port).toBe(route.proxyPort);
      expect(wait?.ms).toBeGreaterThan(1_000);
      await (await openThrough(route, peer)).destroy();
      const spans = (await capture.telemetry.spans()).filter((one) => one.name === "rig.check route-wait");
      expect(spans.map((one) => one.attributes["rig.route.wait_ms"])).toEqual([expect.any(Number), wait?.ms]);
    } finally {
      await capture.end();
      await peer.close();
      await route.close();
    }
  });

  it("reads the state again after a read that failed, and tells the failure at the limit", async () => {
    const route = await startTestRoute({});
    const folder = mkdtempSync(join(tmpdir(), "rig-flaky-"));
    try {
      const kind = kindOf(route);
      const flaky = join(folder, "kubectl");
      writeFileSync(flaky, `#!/bin/sh\nif [ -f '${folder}/second' ]; then exec '${kind.kubectl}' "$@"; fi\ntouch '${folder}/second'; echo 'the server is busy' >&2; exit 1\n`, { mode: 0o755 });
      await untilRouteServes({ ...kind, kubectl: flaky }, "127.0.0.1", route.proxyPort, 10_000);
      writeFileSync(flaky, "#!/bin/sh\necho 'the server is busy' >&2; exit 1\n", { mode: 0o755 });
      await expect(untilRouteServes({ ...kind, kubectl: flaky }, "127.0.0.1", route.proxyPort, 300)).rejects.toThrow("in 300 ms. kubectl get pods,endpointslices failed: the server is busy");
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await route.close();
    }
  });

  it("gives an error with the state of each pod when no new pod serves", async () => {
    const route = await startTestRoute({ newPodAfterS: 5 });
    try {
      const kind = kindOf(route);
      cutProxyPod(kind);
      await expect(untilRouteServes(kind, "127.0.0.1", route.proxyPort, 300)).rejects.toThrow(
        /in 300 ms\. 0 pods of rig-proxy serve\. old: Kubernetes deletes it, .*; new: not ready, phase Pending, no address/,
      );
    } finally {
      await route.close();
    }
  });

  it("gives a result for the cell after the backoff cell of partysocket, as in the arm of C013", async () => {
    const route = await startTestRoute({ newPodAfterS: 1.5, pairs: 2 });
    for (const [name, value] of Object.entries(route.env)) vi.stubEnv(name, value);
    vi.resetModules();
    const { partysocketLifecycleTarget } = await import("../targets/partysocket.ts");
    const { socketIoNamespaceTarget } = await import("../targets/socket-io.ts");
    const { lifecycleRigProblems, runLifecycleProbe } = await import("../probes/c013.ts");
    try {
      const results = await runLifecycleProbe([
        { ...partysocketLifecycleTarget, cells: partysocketLifecycleTarget.cells.filter((one) => one.phase === "backoff") },
        { ...socketIoNamespaceTarget, cells: socketIoNamespaceTarget.cells.filter((one) => one.control === true) },
      ]);
      expect(lifecycleRigProblems(results)).toEqual([]);
      expect(results.map((one) => one.verdict)).toEqual(["fail", "pass"]);
    } finally {
      await route.close();
    }
  }, 90_000);
});

describe("a namespace of socket.io-client whose connection fails", () => {
  it("ends its cell with the error of the connection, and does not wait for ever", async () => {
    // The port of the proxy refuses each connection, because no program listens on it.
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
    const refused = String((free.address() as AddressInfo).port);
    await new Promise<void>((resolve) => free.close(() => resolve()));
    const route = await startTestRoute();
    for (const [name, value] of Object.entries({ ...route.env, RIG_RUNG: "container", RIG_PROXY_PORTS: `${refused}-${refused}` })) vi.stubEnv(name, value);
    vi.resetModules();
    const { socketIoNamespaceTarget } = await import("../targets/socket-io.ts");
    const [cell] = socketIoNamespaceTarget.cells;
    if (cell === undefined) throw new Error("The target has cells.");
    try {
      await expect(socketIoNamespaceTarget.run(cell)).rejects.toThrow("websocket error");
    } finally {
      await route.close();
    }
  });
});
