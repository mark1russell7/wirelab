import { once } from "node:events";
import { spawn } from "node:child_process";
import { connect, createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { containerRouteOf, scriptRouteOf } from "../peer-route.ts";
import { devicesOf, FIRST_PORTS, LANE_COUNT, LANE_PORTS, laneOf, laneRoutes, LANES_VARIABLE, proxyEnvOf } from "./lanes.ts";

const lanes = laneRoutes({ proxyHost: "172.17.0.4", control: "http://172.17.0.5:9190", peerHost: "10.2.0.2", folder: "/records" });

describe("the lanes of the rung fabric", () => {
  it("are routes of the rung container, and no two lanes have a port or a folder in common", () => {
    const routes = lanes.map((lane) => ({ own: containerRouteOf({ ...lane }), scripts: scriptRouteOf({ ...lane }) }));
    const ports = routes.flatMap(({ own, scripts }) => [...(own?.pairs ?? []), ...(scripts?.pairs ?? [])].flatMap((pair) => [pair.proxy, pair.peer]));
    expect(ports).toHaveLength(LANE_COUNT * LANE_PORTS * 4);
    expect(new Set(ports).size).toBe(ports.length);
    expect(new Set(routes.map(({ own }) => own?.records)).size).toBe(LANE_COUNT);
    expect(new Set(routes.map(({ own }) => own?.proxyHost))).toEqual(new Set(["172.17.0.4"]));
  });

  it("stay below the ports that the kernel gives to a client", () => {
    // Linux gives the ports from 32768 to a client. A peer cannot listen on a port that a client has.
    expect(Math.max(...Object.values(FIRST_PORTS)) + LANE_COUNT * LANE_PORTS).toBeLessThan(32_768);
  });

  it("give the proxy of a lane only the far end of the fabric as the host of its peers", () => {
    const env = proxyEnvOf(lanes[1]!, "10.2.0.2", "/records");
    expect([env["PEER_HOST"], env["SCRIPT_PEER_HOST"]]).toEqual(["10.2.0.2", "10.2.0.2"]);
    expect([env["PROXY_PORTS"], env["SCRIPT_PROXY_PORTS"]]).toEqual(["11128-11255", "13128-13255"]);
  });

  it("give each process of vitest its own lane, and refuse a process with no lane", () => {
    const env = { [LANES_VARIABLE]: JSON.stringify(lanes) };
    expect(laneOf({ ...env, VITEST_POOL_ID: "2" })).toEqual(lanes[1]);
    expect(() => laneOf({ ...env, VITEST_POOL_ID: "5" })).toThrow("The test process 5 has no lane");
    expect(() => laneOf({ VITEST_POOL_ID: "1" })).toThrow("has 0 lanes");
  });
});

describe("the paths of a route", () => {
  it("gives each interface of the route, so two paths are not one path", () => {
    expect(devicesOf("10.2.0.2 via 10.1.0.1 dev eth1 src 10.1.0.2 uid 0 \\    cache")).toEqual(["eth1"]);
    expect(devicesOf("10.2.0.0/24 proto bgp metric 20 \\  nexthop via 10.0.1.1 dev eth1 weight 1 \\  nexthop via 10.0.2.1 dev eth2 weight 1")).toEqual(["eth1", "eth2"]);
    expect(devicesOf("")).toEqual([]);
  });
});

describe("the relay", () => {
  it("brings the bytes of a peer from the same port of a different host, with no change", async () => {
    // The peer listens on 127.0.0.2 and the relay on 127.0.0.1, so the two have the same port and two addresses.
    const server = createServer((socket) => socket.pipe(socket));
    server.listen(0, "127.0.0.2");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const relay = spawn(process.execPath, [fileURLToPath(new URL("./relay.ts", import.meta.url))], {
      env: { PATH: process.env["PATH"], RELAY_HOST: "127.0.0.2", RELAY_LISTEN: "127.0.0.1", RELAY_PORTS: `${String(port)}-${String(port)}` },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const [line] = (await once(relay.stdout, "data")) as [Buffer];
      expect(line.toString()).toBe("ready\n");
      const socket = connect(port, "127.0.0.1");
      const sent = Buffer.from(Array.from({ length: 4096 }, (_, at) => at % 256));
      socket.end(sent);
      const got: Buffer[] = [];
      for await (const part of socket) got.push(part as Buffer);
      expect(Buffer.concat(got).equals(sent)).toBe(true);
    } finally {
      relay.kill();
      server.close();
    }
  }, 30_000);
});
