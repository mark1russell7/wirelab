import { mkdtempSync, rmSync } from "node:fs";
import { get } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { containerRouteOf, peerAddress, peerAddressOf, peerListen, startPeer } from "./peer-route.ts";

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
