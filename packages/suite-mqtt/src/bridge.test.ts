// The WebSocket bridge in front of a TCP broker. The broker of these tests is a TCP server that records its bytes.
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { BROKER_LOST, TEXT_REFUSED, brokerOf, startBridge, type Bridge } from "./bridge.ts";

/** A TCP server with the bytes and the connections that it got. */
interface Broker {
  readonly port: number;
  readonly server: Server;
  readonly sockets: Socket[];
  readonly bytes: Buffer[];
  closed: number;
}

const undo: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

async function startBroker(): Promise<Broker> {
  const server = createServer();
  const broker: Broker = { port: 0, server, sockets: [], bytes: [], closed: 0 };
  server.on("connection", (socket) => {
    broker.sockets.push(socket);
    socket.on("data", (chunk: Buffer) => broker.bytes.push(chunk));
    socket.on("close", () => (broker.closed += 1));
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  undo.push(() => {
    for (const socket of broker.sockets) socket.destroy();
    server.close();
  });
  return Object.assign(broker, { port: (server.address() as { port: number }).port });
}

async function startFor(port: number): Promise<Bridge> {
  const bridge = await startBridge({ broker: { host: "127.0.0.1", port } });
  undo.push(() => bridge.close());
  return bridge;
}

/** This function opens a WebSocket connection, and gives it with its messages and its close code. */
async function openClient(url: string): Promise<{ socket: WebSocket; messages: Buffer[]; closed: Promise<number> }> {
  const socket = new WebSocket(url, ["mqtt"]);
  const messages: Buffer[] = [];
  socket.on("message", (data) => messages.push(data as Buffer));
  const closed = new Promise<number>((resolve) => socket.once("close", resolve));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, messages, closed };
}

describe("the WebSocket bridge", () => {
  it("moves the bytes of the two directions with no change, and it selects the subprotocol mqtt", async () => {
    const broker = await startBroker();
    const bridge = await startFor(broker.port);
    const client = await openClient(bridge.url);
    expect(client.socket.protocol).toBe("mqtt");
    // The two parts of one MQTT packet can be in two WebSocket messages.
    client.socket.send(new Uint8Array([0x10, 0x02]));
    client.socket.send(new Uint8Array([0x00, 0xff]));
    await expect.poll(() => [...Buffer.concat(broker.bytes)]).toEqual([0x10, 0x02, 0x00, 0xff]);
    broker.sockets[0]?.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
    await expect.poll(() => [...Buffer.concat(client.messages)]).toEqual([0x20, 0x02, 0x00, 0x00]);
  });

  it("gives each WebSocket connection its own TCP connection, and closes it with the WebSocket", async () => {
    const broker = await startBroker();
    const bridge = await startFor(broker.port);
    const first = await openClient(bridge.url);
    await openClient(bridge.url);
    await expect.poll(() => broker.sockets.length).toBe(2);
    first.socket.terminate();
    await expect.poll(() => broker.closed).toBe(1);
  });

  it("gives the last bytes of the broker before the close", async () => {
    const broker = await startBroker();
    const bridge = await startFor(broker.port);
    const client = await openClient(bridge.url);
    await expect.poll(() => broker.sockets.length).toBe(1);
    broker.sockets[0]?.end(Buffer.from([0xe0, 0x00]));
    expect(await client.closed).toBe(1000);
    expect([...Buffer.concat(client.messages)]).toEqual([0xe0, 0x00]);
  });

  it("refuses a text message with the code 1003", async () => {
    const broker = await startBroker();
    const bridge = await startFor(broker.port);
    const client = await openClient(bridge.url);
    client.socket.send("text");
    expect(await client.closed).toBe(TEXT_REFUSED);
    expect(broker.bytes).toEqual([]);
  });

  it("closes with the code 1011 when no broker listens", async () => {
    const broker = await startBroker();
    await new Promise((resolve) => broker.server.close(resolve));
    const bridge = await startFor(broker.port);
    const client = await openClient(bridge.url);
    expect(await client.closed).toBe(BROKER_LOST);
  });
});

describe("brokerOf", () => {
  it("reads the host and the port, with the default port of MQTT", () => {
    expect(brokerOf("mqtt://127.0.0.1:1884")).toEqual({ host: "127.0.0.1", port: 1884 });
    expect(brokerOf("mqtt://broker.test")).toEqual({ host: "broker.test", port: 1883 });
    expect(() => brokerOf("ws://127.0.0.1:1")).toThrow(RangeError);
  });
});
