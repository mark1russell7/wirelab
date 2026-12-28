// The traces of the connections of @grpc/grpc-js. The replay gate (replay-gate.test-setup.ts) replays the trace of each connection of each test file.
import { createServer, type Http2Server, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo, Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import grpc from "@grpc/grpc-js";
import { replay } from "@mark1russell7/algebra/replay";
import { GRPC_JS } from "@mark1russell7/machines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replayGateArmed, tracedTransitions } from "./trace.ts";

let server: Http2Server;
let port: number;
let sessions: ServerHttp2Session[];
let sockets: Socket[];
let clients: grpc.Client[];
/** The number of transitions of the traces before a test. */
let before: number;

const bytes = (value: Buffer): Buffer => value;

/** The path `/echo` gives an empty message with OK, and the path `/silent` gives no reply. */
beforeEach(async () => {
  before = tracedTransitions().length;
  sessions = [];
  sockets = [];
  clients = [];
  server = createServer();
  server.on("session", (session) => sessions.push(session));
  server.on("connection", (socket: Socket) => sockets.push(socket));
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => undefined);
    if (headers[":path"] !== "/echo") return;
    stream.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
    stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
    stream.end(Buffer.alloc(5));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  for (const client of clients) client.close();
  for (const session of sessions) session.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** This function gives a client with a subchannel pool of its own, so that no other test shares its connection. */
function open(target = port): grpc.Client {
  const client = new grpc.Client(`127.0.0.1:${String(target)}`, grpc.credentials.createInsecure(), { "grpc.use_local_subchannel_pool": 1 });
  clients.push(client);
  return client;
}

/** This function makes a unary call, and gives the call and the code of its status. */
function call(client: grpc.Client, path: string, options: grpc.CallOptions = {}): { live: grpc.ClientUnaryCall; code: Promise<number> } {
  let live: grpc.ClientUnaryCall | undefined;
  const code = new Promise<number>((resolve) => {
    live = client.makeUnaryRequest(path, bytes, bytes, Buffer.alloc(0), options, (error) => resolve(error?.code ?? grpc.status.OK));
  });
  return { live: live as unknown as grpc.ClientUnaryCall, code };
}

/** This function gives the steps of this test, after the events of the last turns of the event loop. */
async function steps(): Promise<string[]> {
  await sleep(30);
  return tracedTransitions()
    .slice(before)
    .map(({ from, on, to }) => `${from} ${on} ${to}`);
}

const CONNECT = ["[none] app.call connecting", "connecting socket.connect opening", "opening rx.settings waiting"];

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });
});

describe("the trace of a connection of grpc-js", () => {
  it("gives the connect, the first SETTINGS, the reply and the next call", async () => {
    const client = open();
    expect(await call(client, "/echo").code).toBe(grpc.status.OK);
    expect(await call(client, "/echo").code).toBe(grpc.status.OK);
    expect(await steps()).toEqual([...CONNECT, "waiting rx.reply idle", "idle app.call waiting", "waiting rx.reply idle"]);
  });

  it("gives one stay in waiting for calls at the same time", async () => {
    const client = open();
    await Promise.all([call(client, "/echo").code, call(client, "/echo").code, call(client, "/echo").code]);
    expect(await steps()).toEqual([...CONNECT, "waiting rx.reply idle"]);
  });

  it("gives the deadline of a call, and the transport stays", async () => {
    expect(await call(open(), "/silent", { deadline: Date.now() + 200 }).code).toBe(grpc.status.DEADLINE_EXCEEDED);
    expect(await steps()).toEqual([...CONNECT, "waiting timer.deadline idle"]);
  });

  it("gives a GOAWAY of the server with no call in flight", async () => {
    expect(await call(open(), "/echo").code).toBe(grpc.status.OK);
    sessions[0]?.goaway();
    expect(await steps()).toEqual([...CONNECT, "waiting rx.reply idle", "idle rx.goaway ended"]);
  });

  it("gives the end of the connection with a call in flight, and the call ends with UNAVAILABLE", async () => {
    const { code } = call(open(), "/silent");
    await sleep(100);
    sockets[0]?.destroy();
    expect(await code).toBe(grpc.status.UNAVAILABLE);
    expect(await steps()).toEqual([...CONNECT, "waiting peer.fin ended"]);
  });

  it("gives an error of the socket for a port with no server", async () => {
    const empty = createServer();
    await new Promise<void>((resolve) => empty.listen(0, "127.0.0.1", resolve));
    const { port: closed } = empty.address() as AddressInfo;
    await new Promise<void>((resolve) => empty.close(() => resolve()));
    expect(await call(open(closed), "/echo").code).toBe(grpc.status.UNAVAILABLE);
    expect(await steps()).toEqual(["[none] app.call connecting", "connecting socket.error ended"]);
  });

  it("gives a cancel of the application, and the transport stays", async () => {
    const { live, code } = call(open(), "/silent");
    await sleep(100);
    live.cancel();
    expect(await code).toBe(grpc.status.CANCELLED);
    expect(await steps()).toEqual([...CONNECT, "waiting app.cancel idle"]);
  });

  it("gives a close of the client", async () => {
    const client = open();
    await call(client, "/echo").code;
    client.close();
    expect(await steps()).toEqual([...CONNECT, "waiting rx.reply idle", "idle app.close ended"]);
  });

  it("gives a ready transport with no call for a call that ends before the first SETTINGS", async () => {
    const { live, code } = call(open(), "/silent");
    // The server gets the connection before the client reads its SETTINGS.
    server.once("connection", () => live.cancel());
    expect(await code).toBe(grpc.status.CANCELLED);
    expect(await steps()).toEqual(["[none] app.call connecting", "connecting socket.connect opening", "opening rx.settings idle"]);
  });
});

describe("the document of grpc-js", () => {
  const problems = (from: string, on: string, to: string): string[] => replay(GRPC_JS, [{ instance: "one", from, on, to }]);

  it.each([
    ["a cancel of the last call", "waiting", "app.cancel", "idle"],
    ["a close of the client", "idle", "app.close", "ended"],
    ["a ready transport with no call", "opening", "rx.settings", "idle"],
  ])("has the step of %s, which the replay found", (_name, from, on, to) => {
    expect(problems(from, on, to)).toEqual([]);
  });

  it("refuses a step that the client does not make", () => {
    expect(problems("waiting", "app.cancel", "ended")).toHaveLength(1);
  });
});
