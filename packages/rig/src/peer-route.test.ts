import { get } from "node:http";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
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

describe("the route of the scripted peer", () => {
  it("is the rung process when RIG_PROXY_PORTS has no value", () => {
    expect(containerRouteOf({})).toBeUndefined();
    expect(containerRouteOf({ RIG_PROXY_PORTS: "" })).toBeUndefined();
  });

  it("reads the route of the rung container", () => {
    expect(containerRouteOf({ RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORT: "9101", RIG_PROXY_RECORDS: "/tmp/records" })).toEqual({
      peerPort: 9101,
      proxyHost: "127.0.0.1",
      proxyPorts: [9200, 9201],
      records: "/tmp/records",
    });
    expect(() => containerRouteOf({ RIG_PROXY_PORTS: "9200-9201" })).toThrow(/RIG_PEER_PORT/);
  });

  it("gives the URL of the scripted server at the rung process", async () => {
    const server = await startPeer({ routes: [] }, {});
    try {
      expect(server.url).toBe(`http://127.0.0.1:${String(server.port)}`);
    } finally {
      await server.close();
    }
  });

  it("gives the URL of the next port of the proxy at the rung container, and listens on the port of the peer", async () => {
    const peerPort = await freePort();
    const env = { RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORT: String(peerPort) };
    const urls: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      const server = await startPeer({ routes: [{ path: "/", replies: [{ body: "ok" }] }] }, env);
      try {
        expect(server.port).toBe(peerPort);
        urls.push(server.url);
        // The test process reaches the server directly on the port of the peer, as the proxy does.
        expect(await bodyOf(`http://127.0.0.1:${String(peerPort)}/`)).toBe("ok");
        expect(server.requests).toHaveLength(1);
      } finally {
        await server.close();
      }
    }
    // The ports turn, so two peers in a row never have the same URL.
    expect(urls[0]).not.toBe(urls[1]);
    expect(urls[0]).toBe(urls[2]);
    expect(urls.every((url) => /^http:\/\/127\.0\.0\.1:920[01]$/.test(url))).toBe(true);
  });

  it("gives the listen address and the URL address of a peer with its own server at the rung process", () => {
    expect(peerListen({})).toEqual({ host: "127.0.0.1", port: 0 });
    expect(peerAddress(4321, {})).toEqual({ host: "127.0.0.1", port: 4321, authority: "127.0.0.1:4321" });
  });

  it("gives the port of the peer to listen on, and the turning ports of the proxy to connect to, at the rung container", async () => {
    const env = { RIG_PROXY_PORTS: "9200-9201", RIG_PEER_PORT: "9101", RIG_PROXY_HOST: "proxy.test" };
    expect(peerListen(env)).toEqual({ host: "0.0.0.0", port: 9101 });
    const first = peerAddress(9101, env);
    const second = peerAddress(9101, env);
    expect(first.host).toBe("proxy.test");
    expect(first.authority).toBe(`proxy.test:${String(first.port)}`);
    expect([first.port, second.port].sort()).toEqual([9200, 9201]);
    // A server with its own listener gives its address through the same route.
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const own = peerAddressOf(server, {});
      expect(own.authority).toBe(`127.0.0.1:${String(own.port)}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
