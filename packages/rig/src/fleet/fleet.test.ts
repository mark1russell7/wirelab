import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROXY_IMPORTS } from "../kind/context.ts";
import { fleetChecks, type Fleet } from "./checks.test-kit.ts";
import { FLEET_PORT, FLEET_SERVICES, FLEET_SIZE, fleetObjects } from "./objects.ts";

const SERVER = fileURLToPath(new URL("./fleet-server.ts", import.meta.url));

/** One server process of the local fleet. */
interface Local {
  readonly name: string;
  readonly port: number;
  readonly process: ChildProcess;
}

/** This function starts one server process, and waits for its port. */
async function startServer(name: string): Promise<Local> {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, FLEET_NAME: name, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  const [line] = (await once(createInterface({ input: child.stdout }), "line")) as [string];
  return { name, port: (JSON.parse(line) as { port: number }).port, process: child };
}

/** This function starts a TCP balancer. `choose` gives the server of each new connection from the live servers. */
async function startBalancer(live: readonly Local[], choose: (connection: number) => number): Promise<{ readonly url: string; readonly server: Server }> {
  let connections = 0;
  const server = createServer((client: Socket) => {
    const target = live[choose(connections) % Math.max(1, live.length)];
    connections += 1;
    if (target === undefined) return void client.destroy();
    const upstream = connect(target.port, "127.0.0.1");
    client.pipe(upstream).pipe(client);
    for (const [socket, peer] of [[client, upstream], [upstream, client]] as const) socket.on("error", () => peer.destroy()).on("close", () => peer.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, server };
}

describe("the fleet as processes behind a TCP balancer", () => {
  const live: Local[] = [];
  const started: Local[] = [];
  const servers: Server[] = [];
  let fleet: Fleet | undefined;

  const add = async (): Promise<void> => {
    const one = await startServer(`server-${String(started.length)}`);
    started.push(one);
    live.push(one);
  };

  beforeAll(async () => {
    for (let count = 0; count < FLEET_SIZE; count += 1) await add();
    const sticky = await startBalancer(live, () => 0);
    const spread = await startBalancer(live, (connection) => connection);
    servers.push(sticky.server, spread.server);
    fleet = {
      sticky: sticky.url,
      spread: spread.url,
      // As a ReplicaSet: the balancer drops the server first, and a new server starts for it.
      stop: async (name) => {
        const [one] = live.splice(live.findIndex((item) => item.name === name), 1);
        one?.process.kill("SIGTERM");
        await add();
      },
    };
  });

  afterAll(() => {
    for (const one of started) one.process.kill("SIGKILL");
    for (const one of servers) one.close();
  });

  fleetChecks(() => {
    if (fleet === undefined) throw new Error("The fleet did not start.");
    return fleet;
  });
});

describe("the objects of the fleet", () => {
  /** The parts of the objects that the tests read. */
  interface Service {
    readonly metadata: { readonly name: string };
    readonly spec: { readonly sessionAffinity: string; readonly ports: readonly { readonly nodePort: number; readonly targetPort: number }[] };
  }
  const source = readFileSync(SERVER, "utf8");
  const [config, deployment, sticky, spread] = fleetObjects({ image: "rig:1", source, nodePorts: { sticky: 30240, spread: 30241 } }) as [
    { readonly data: Readonly<Record<string, string>> },
    { readonly spec: { readonly replicas: number; readonly template: { readonly spec: { readonly containers: readonly { readonly imagePullPolicy: string; readonly image: string }[] } } } },
    Service,
    Service,
  ];

  it("have one Service with affinity and one with none, on two node ports of the same pods", () => {
    expect([sticky, spread].map((one) => [one.metadata.name, one.spec.sessionAffinity, one.spec.ports])).toEqual([
      [FLEET_SERVICES.sticky, "ClientIP", [{ protocol: "TCP", port: FLEET_PORT, targetPort: FLEET_PORT, nodePort: 30240 }]],
      [FLEET_SERVICES.spread, "None", [{ protocol: "TCP", port: FLEET_PORT, targetPort: FLEET_PORT, nodePort: 30241 }]],
    ]);
  });

  it("start some copies of the file on the loaded image", () => {
    expect(config.data).toEqual({ "fleet-server.ts": source });
    expect(deployment.spec.replicas).toBe(FLEET_SIZE);
    expect(deployment.spec.template.spec.containers[0]).toMatchObject({ image: "rig:1", imagePullPolicy: "Never" });
  });

  it("give the pods a file that imports only Node.js and the packages of the image", () => {
    const imports = [...source.matchAll(/ from "([^"]+)"/g)].map((match) => match[1] ?? "");
    const outside = imports.filter((name) => !name.startsWith("node:"));
    expect(outside).toEqual(["@mark1russell7/rigor-proxy/applier"]);
    for (const name of outside) expect(PROXY_IMPORTS.some((one) => name.startsWith(`${one}/`))).toBe(true);
  });
});
