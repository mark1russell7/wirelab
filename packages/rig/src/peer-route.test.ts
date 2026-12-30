import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startPeerControl, startRemotePeer } from "@mark1russell7/rigor-testkit/http-peer";
import { captureChecks } from "./check-capture.ts";
import { LEASES_FILE } from "./container/leases.ts";
import { containerRouteOf, peerAddress, peerAddressOf, peerListen, scriptRouteOf, startPeer, startScriptPeer, wireRungOf, withBytesPeer } from "./peer-route.ts";

/** This function gets the body of `url` on a new connection, with no pool of connections. */
function bodyOf(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    get(url, { agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => resolve(body));
    }).on("error", reject);
  });
}

/** This function gives a port that is free at this time. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  // test-ports: the route reads its ports from a list of numbers, so the test needs a number before the server starts.
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  return address.port;
}

const folders: string[] = [];

/** This function gives a new folder of records, with no lease. The test removes it at its end. */
function recordsFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "wirelab-route-"));
  folders.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the route of the scripted peer", () => {
  it("is the rung process when RIG_PROXY_PORTS has no value", () => {
    expect(containerRouteOf({})).toBeUndefined();
    expect(containerRouteOf({ RIG_PROXY_PORTS: "" })).toBeUndefined();
  });

  it("reads the route of the rung container as pairs of ports", () => {
    expect(containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9600-9601", RIG_PROXY_RECORDS: "/tmp/records" })).toEqual({
      proxyHost: "127.0.0.1",
      pairs: [
        { proxy: 9200, peer: 9600 },
        { proxy: 9201, peer: 9601 },
      ],
      records: "/tmp/records",
    });
    expect(containerRouteOf({ RIG_PROXY_PORTS: "9200-9200", RIG_PEER_PORTS: "9600-9600", RIG_PROXY_RECORDS: "r", RIG_PROXY_HOST: "proxy.test" })?.proxyHost).toBe(
      "proxy.test",
    );
  });

  it("refuses a route with no ports of the peers, with no folder of records, or with ranges that make no pairs", () => {
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PROXY_RECORDS: "r" })).toThrow(/RIG_PEER_PORTS needs a value/);
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "", RIG_PROXY_RECORDS: "r" })).toThrow(/RIG_PEER_PORTS needs a value/);
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9600-9601" })).toThrow(/RIG_PROXY_RECORDS needs a value/);
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9600-9602", RIG_PROXY_RECORDS: "r" })).toThrow(/same count of ports/);
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9201-9202", RIG_PROXY_RECORDS: "r" })).toThrow(/No port is in the two ranges/);
    // The one port of the peers of the earlier route is not a range.
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9101", RIG_PROXY_RECORDS: "r" })).toThrow(/range of ports/);
  });

  it("gives the URL of the scripted server at the rung process", async () => {
    const server = await startPeer({ routes: [] }, {});
    try {
      expect(server.url).toBe(`http://127.0.0.1:${String(server.port)}`);
    } finally {
      await server.close();
    }
  });

  it("starts a scripted server on the port of the peer of its pair, with the URLs of the port of the proxy of that pair", async () => {
    const peerPort = await freePort();
    const env = { RIG_PROXY_PORTS: "9200-9200", RIG_PEER_PORTS: `${String(peerPort)}-${String(peerPort)}`, RIG_PROXY_RECORDS: recordsFolder() };
    const server = await startPeer({ routes: [{ path: "/", replies: [{ body: "ok" }] }] }, env);
    try {
      expect(server.port).toBe(peerPort);
      expect(server.url).toBe("http://127.0.0.1:9200");
      expect(server.webSocketUrl).toBe("ws://127.0.0.1:9200");
      // The test process reaches the server directly on the port of the peer, as the proxy does.
      expect(await bodyOf(`http://127.0.0.1:${String(peerPort)}/`)).toBe("ok");
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
    // The process took the one pair of the route, so a second server gets no pair.
    await expect(startPeer({ routes: [] }, env)).rejects.toThrow(/no pair is free/);
  });

  it("gives the listen address and the URL address of a peer with its own server at the rung process", async () => {
    expect(peerListen({})).toEqual({ host: "127.0.0.1", port: 0 });
    expect(peerAddress(4321, {})).toEqual({ host: "127.0.0.1", port: 4321, authority: "127.0.0.1:4321" });
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const own = peerAddressOf(server, {});
      expect(own.authority).toBe(`127.0.0.1:${String(own.port)}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("gives each peer a pair of its own at the rung container, so two peers have no port of the proxy and no port of a peer in common", () => {
    const env = { RIG_PROXY_PORTS: "9200-9202", RIG_PEER_PORTS: "9600-9602", RIG_PROXY_HOST: "proxy.test", RIG_PROXY_RECORDS: recordsFolder() };
    const listens = [peerListen(env), peerListen(env), peerListen(env)];
    expect(listens).toEqual([
      { host: "0.0.0.0", port: 9600 },
      { host: "0.0.0.0", port: 9601 },
      { host: "0.0.0.0", port: 9602 },
    ]);
    // The address of a peer is a function of its port. It takes no pair, and it gives the same address again.
    const addresses = listens.map((listen) => peerAddress(listen.port, env));
    expect(addresses.map((one) => one.authority)).toEqual(["proxy.test:9200", "proxy.test:9201", "proxy.test:9202"]);
    expect(peerAddress(9601, env)).toEqual({ host: "proxy.test", port: 9201, authority: "proxy.test:9201" });
    // The pairs do not turn in one process: a client of an earlier peer can be alive.
    expect(() => peerListen(env)).toThrow(/no pair is free/);
  });

  it("refuses the address of a port that is the port of a peer of no pair", () => {
    const env = { RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORTS: "9600-9601", RIG_PROXY_RECORDS: recordsFolder() };
    expect(() => peerAddress(9101, env)).toThrow(/9101 is the port of a peer of no pair/);
    expect(() => peerAddress(9200, env)).toThrow(/9200 is the port of a peer of no pair/);
  });

  it("gives the address of a listening server on the route of the rung container", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      // The system chooses the port of the peer, so the route comes after the start of the server
      const { port } = server.address() as AddressInfo;
      const env = { RIG_PROXY_PORTS: "9200-9200", RIG_PEER_PORTS: `${String(port)}-${String(port)}`, RIG_PROXY_RECORDS: recordsFolder() };
      expect(peerListen(env)).toEqual({ host: "0.0.0.0", port });
      expect(peerAddressOf(server, env).authority).toBe("127.0.0.1:9200");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("the route of a peer with a script", () => {
  const base = { RIG_PROXY_PORTS: "9200-9200", RIG_PEER_PORTS: "9600-9600", RIG_PROXY_HOST: "proxy.test" };

  it("is undefined with no control server, and reads its own pairs and its own leases", () => {
    expect(scriptRouteOf({ ...base, RIG_PROXY_RECORDS: "/tmp/records" })).toBeUndefined();
    expect(scriptRouteOf({ RIG_SCRIPT_CONTROL: "" })).toBeUndefined();
    expect(scriptRouteOf({ ...base, RIG_PROXY_RECORDS: "/tmp/records", RIG_SCRIPT_CONTROL: "http://c", RIG_SCRIPT_PROXY_PORTS: "10200-10200", RIG_SCRIPT_PEER_PORTS: "10600-10600" })).toEqual({
      control: "http://c",
      proxyHost: "proxy.test",
      pairs: [{ proxy: 10_200, peer: 10_600 }],
      leases: join("/tmp/records", "scripts"),
    });
  });

  it("refuses a control server with no proxy or with no pairs", () => {
    expect(() => scriptRouteOf({ RIG_SCRIPT_CONTROL: "http://c" })).toThrow(/RIG_PROXY_PORTS needs a value too/);
    expect(() => scriptRouteOf({ ...base, RIG_PROXY_RECORDS: "r", RIG_SCRIPT_CONTROL: "http://c" })).toThrow(/RIG_SCRIPT_PROXY_PORTS/);
  });

  it("starts the peer at the control server, on the port of its pair, and reads its records from there", async () => {
    const control = await startPeerControl();
    const peerPort = await freePort();
    const env = {
      ...base,
      RIG_PROXY_RECORDS: recordsFolder(),
      RIG_SCRIPT_CONTROL: control.url,
      RIG_SCRIPT_PROXY_PORTS: "10200-10200",
      RIG_SCRIPT_PEER_PORTS: `${String(peerPort)}-${String(peerPort)}`,
    };
    try {
      const peer = await startScriptPeer({ routes: [{ path: "/", replies: [{ body: new Uint8Array([111, 107]) }] }] }, env);
      expect(control.peers()).toBe(1);
      expect([peer.port, peer.url, peer.webSocketUrl]).toEqual([peerPort, "http://proxy.test:10200", "ws://proxy.test:10200"]);
      expect(await bodyOf(`http://127.0.0.1:${String(peerPort)}/`)).toBe("ok");
      expect((await peer.records()).requests.map((one) => one.target)).toEqual(["/"]);
      // The records of the end stay after the end of the peer.
      expect((await peer.close()).requests).toHaveLength(1);
      expect(control.peers()).toBe(0);
      await expect(startScriptPeer({ routes: [] }, env)).rejects.toThrow(/no pair is free/);
    } finally {
      await control.close();
    }
  });

  it("takes the next pair when a peer of an ended process keeps the port, and gives each call to the control server a span", async () => {
    const control = await startPeerControl();
    // The peer of an earlier process that did not close it.
    const left = await startRemotePeer(control.url, { routes: [] });
    const free = await freePort();
    const [first, last] = [Math.min(left.port, free), Math.max(left.port, free)];
    const count = last - first;
    const env = {
      ...base,
      RIG_PROXY_RECORDS: recordsFolder(),
      RIG_SCRIPT_CONTROL: control.url,
      RIG_SCRIPT_PROXY_PORTS: `1000-${String(1000 + count)}`,
      RIG_SCRIPT_PEER_PORTS: `${String(first)}-${String(last)}`,
    };
    // The leases before the pair of the peer that stays, from a process that ended.
    const place = left.port - first;
    mkdirSync(join(env.RIG_PROXY_RECORDS, "scripts"));
    writeFileSync(join(env.RIG_PROXY_RECORDS, "scripts", LEASES_FILE), Array.from({ length: place }, (_, at) => `{"lease":"old-${String(at)}","pid":999999999,"thread":0}\n`).join(""));
    const capture = captureChecks();
    try {
      const peer = await startScriptPeer({ routes: [] }, env);
      expect(peer.port).not.toBe(left.port);
      await peer.records();
      await peer.close();
      const spans = (await capture.telemetry.spans()).map((span) => [span.name, span.attributes["server.port"], span.attributes["rig.check.outcome"]]);
      expect(spans[0]).toEqual(["rig.check peer-start", left.port, "error"]);
      expect(spans.slice(-3)).toEqual(["peer-start", "peer-records", "peer-close"].map((name) => [`rig.check ${name}`, peer.port, "ok"]));
    } finally {
      await capture.end();
      await control.close();
    }
  });

  it("starts the peer in the test process with no control server, with the same records", async () => {
    const seen = await withBytesPeer(new Uint8Array([1, 2]), async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], {});
    expect(seen).toEqual([1, 2]);
    const peer = await startScriptPeer({ routes: [{ path: "/", replies: [{ body: "ok" }] }] }, {});
    expect(await bodyOf(`${peer.url}/`)).toBe("ok");
    expect((await peer.close()).requests.map((one) => one.target)).toEqual(["/"]);
  });

  it("gives the start of a peer a span, a duration and, on a fault, an error record", async () => {
    const control = await startPeerControl();
    await control.close();
    const env = { ...base, RIG_PROXY_RECORDS: recordsFolder(), RIG_SCRIPT_CONTROL: control.url, RIG_SCRIPT_PROXY_PORTS: "10200-10200", RIG_SCRIPT_PEER_PORTS: "10600-10600" };
    const capture = captureChecks();
    try {
      await expect(startScriptPeer({ routes: [] }, env)).rejects.toThrow();
      const [span] = await capture.telemetry.spans();
      expect(span?.name).toBe("rig.check peer-start");
      expect(span?.attributes).toMatchObject({ "rig.check.name": "peer-start", "rig.check.outcome": "error", "server.port": 10_600 });
      expect(await capture.telemetry.metricPoints()).toMatchObject([{ name: "rig.check.duration", attributes: { "rig.check.name": "peer-start", "rig.check.outcome": "error" } }]);
      const logs = await capture.telemetry.logRecords();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.spanContext?.traceId).toBe(span?.spanContext().traceId);
    } finally {
      await capture.end();
    }
  });
});

describe("the rung of the fault proxy", () => {
  it("is kind only with the value kind of RIG_RUNG", () => {
    expect([wireRungOf({}), wireRungOf({ RIG_RUNG: "kind" }), wireRungOf({ RIG_RUNG: "container" })]).toEqual(["container", "kind", "container"]);
  });
});
