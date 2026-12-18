// The trace of a client. The replay gate (replay-gate.test-setup.ts) replays the trace of each client of each test file.
import { createServer, type AddressInfo } from "node:net";
import { replay } from "@mark1russell7/algebra/replay";
import { MQTTJS_CLIENT } from "@mark1russell7/machines";
import mqtt from "mqtt";
import mqttPacket from "mqtt-packet";
import { afterEach, describe, expect, it } from "vitest";
import { brokerUrl, closeAll, marksView, open, replayGateArmed, traceOf, uniqueName } from "./harness.ts";

const MARKS = ["ending", "closing", "stream", "connected", "timer"];

/** This function gives each subset of `MARKS`, with its marks in the order of `MARKS`. */
const subsets = (): string[] =>
  Array.from({ length: 2 ** MARKS.length }, (_, bits) => MARKS.filter((_, index) => (bits >> index) & 1).join(" "));

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });

  it("maps each set of marks of a client to a state of the document", () => {
    const states = Object.keys(MQTTJS_CLIENT.states);
    expect(Object.keys(marksView).sort()).toEqual(subsets().sort());
    for (const state of Object.values(marksView)) expect(states).toContain(state);
  });
});

describe.runIf(brokerUrl !== undefined)("the trace of a client", () => {
  afterEach(closeAll);

  it("gives the transitions of the document for a connect, a CONNACK and an end", async () => {
    const peer = await open({ clientId: uniqueName("replay"), protocolVersion: 5 });
    await new Promise<void>((resolve) => peer.client.end(false, {}, () => resolve()));
    const steps = peer.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps.slice(0, 2)).toEqual(["DISCONNECTED connect CONNECTING", "CONNECTING rx.connack CONNECTED"]);
    expect(steps).toContain("CONNECTED close DISCONNECTING");
    expect(steps.at(-1)).toBe("DISCONNECTING end DISCONNECTED");
  });
});

describe("the trace of a client with a CONNACK and a PUBLISH in one network chunk", () => {
  // MQTT.js reads the second packet of a chunk at the next tick, before the microtasks. The trace must give the
  // change of the CONNACK to the CONNACK, not to the PUBLISH that follows it.
  it("gives the change to CONNECTED to the CONNACK", async () => {
    const protocolVersion = 5;
    const chunk = Buffer.concat([
      mqttPacket.generate({ cmd: "connack", reasonCode: 0, sessionPresent: false }, { protocolVersion }),
      mqttPacket.generate({ cmd: "publish", topic: "kept", payload: Buffer.from("m"), qos: 0, dup: false, retain: false }, { protocolVersion }),
    ]);
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () => socket.write(chunk));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const client = mqtt.connect(`mqtt://127.0.0.1:${String(port)}`, { protocolVersion, reconnectPeriod: 0, manualConnect: true });
    const start = performance.now();
    const trace = traceOf(client, "one-chunk client", () => performance.now() - start);
    try {
      const message = new Promise<void>((resolve) => client.once("message", () => resolve()));
      client.connect();
      await message;
      await new Promise<void>((resolve) => client.end(true, {}, () => resolve()));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const steps = trace.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps.slice(0, 3)).toEqual([
      "DISCONNECTED connect CONNECTING",
      "CONNECTING rx.connack CONNECTED",
      "CONNECTED rx.publish CONNECTED",
    ]);
    expect(replay(MQTTJS_CLIENT, trace.transitions())).toEqual([]);
  });
});
