// The states of the HTTP/2 session manager of @connectrpc/connect-node. The replay gate (replay-gate.test-setup.ts) replays the trace of each manager of each test file.
import { createServer, type Http2Server, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import { createServer as createTcpServer, type AddressInfo, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { replay, type Transition } from "@mark1russell7/algebra/replay";
import { CONNECT_NODE_SESSION } from "@mark1russell7/machines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionProblems, sessionTransitions } from "./trace-session.ts";

/** The options of the keepalive of a manager. */
type PingOptions = ConstructorParameters<typeof Http2SessionManager>[1];

let server: Http2Server;
let sessions: ServerHttp2Session[];
let managers: Http2SessionManager[];
let closers: (() => void)[];
/** The number of transitions of the traces before a test. */
let before: number;

/** The path `/echo` gives an empty reply, and the path `/silent` gives no reply. */
beforeEach(async () => {
  before = sessionTransitions().length;
  sessions = [];
  managers = [];
  closers = [];
  server = createServer();
  server.on("session", (session) => {
    session.on("error", () => undefined);
    sessions.push(session);
  });
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => undefined);
    if (headers[":path"] === "/echo") stream.respond({ ":status": 200 }, { endStream: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  for (const manager of managers) manager.abort();
  for (const session of sessions) session.destroy();
  for (const close of closers) close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const portOf = (of: { address(): AddressInfo | string | null }): number => (of.address() as AddressInfo).port;

function open(options?: PingOptions, port = portOf(server)): Http2SessionManager {
  const manager = new Http2SessionManager(`http://127.0.0.1:${String(port)}`, options);
  managers.push(manager);
  return manager;
}

/** This function sends a request, and gives `stream` when the manager opened it, `error` or `no end`. */
function request(manager: Http2SessionManager, path: string, limitMs = 1_000): Promise<string> {
  const opened = manager.request("GET", path, {}, {}).then(
    (stream) => {
      stream.on("error", () => undefined);
      stream.resume();
      return "stream";
    },
    () => "error",
  );
  return Promise.race([opened, sleep(limitMs, "no end", { ref: false })]);
}

const text = ({ from, on, to }: Transition): string => `${from} ${on} ${to}`;

/** This function gives the steps of this test, after the events of the last turns of the event loop. */
async function steps(): Promise<string[]> {
  await sleep(50);
  return sessionTransitions().slice(before).map(text);
}

/** This function removes a step that is equal to the step before it. A server of node:http2 can send a GOAWAY two times. */
const once = (all: string[]): string[] => all.filter((step, index) => step !== all[index - 1]);

const CONNECT = ["closed app.request connecting", "connecting socket.connect idle", "idle stream.open open"];
const ONE_CALL = [...CONNECT, "open stream.close idle"];

describe("the trace of a session manager of connect-node", () => {
  it("gives the connect, each stream and the return to idle", async () => {
    const manager = open();
    await request(manager, "/echo");
    await sleep(50);
    await request(manager, "/echo");
    expect(await steps()).toEqual([...ONE_CALL, "idle app.request idle", "idle stream.open open", "open stream.close idle"]);
  });

  it("gives an error for a port with no server, and the next request connects again", async () => {
    const empty = createTcpServer();
    await new Promise<void>((resolve) => empty.listen(0, "127.0.0.1", resolve));
    const port = portOf(empty);
    await new Promise<void>((resolve) => empty.close(() => resolve()));
    const manager = open({}, port);
    expect(await request(manager, "/echo")).toBe("error");
    expect(await request(manager, "/echo")).toBe("error");
    const failed = ["connecting connect.error error"];
    expect(await steps()).toEqual(["closed app.request connecting", ...failed, "error app.request connecting", ...failed]);
  });

  it("gives the time limit of the connect", async () => {
    // The client waits for the TLS handshake, and this server never answers.
    const silent: Server = createTcpServer((socket) => void closers.push(() => socket.destroy()));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    closers.push(() => silent.close());
    const manager = new Http2SessionManager(`https://127.0.0.1:${String(portOf(silent))}`, { connectTimeoutMs: 50 } as PingOptions);
    managers.push(manager);
    expect(await request(manager, "/echo")).toBe("error");
    expect(await steps()).toEqual(["closed app.request connecting", "connecting timer.connect error"]);
  });

  it("gives a GOAWAY with no stream, and a GOAWAY with an open stream", async () => {
    const idle = open();
    await request(idle, "/echo");
    await sleep(50);
    sessions[0]?.goaway();
    expect(await steps()).toEqual([...ONE_CALL, "idle rx.goaway closed"]);
    before = sessionTransitions().length;
    const busy = open();
    await request(busy, "/silent");
    await sleep(50);
    sessions[1]?.goaway();
    await sleep(50);
    expect(await request(busy, "/echo")).toBe("stream");
    expect(once(await steps())).toEqual([...CONNECT, "open rx.goaway open", "open app.request connecting", "connecting socket.connect idle", "idle stream.open open", "open stream.close idle"]);
  });

  it("gives a check of the session before a request after a long pause", async () => {
    const manager = open({ pingIntervalMs: 20 });
    await request(manager, "/echo");
    await sleep(100);
    expect(await request(manager, "/echo")).toBe("stream");
    expect(await steps()).toEqual([...ONE_CALL, "idle app.request verifying", "verifying rx.ping-ack idle", "idle stream.open open", "open stream.close idle"]);
  });

  it("gives the idle timer and an end of the socket", async () => {
    await request(open({ idleConnectionTimeoutMs: 20 }), "/echo");
    expect(await steps()).toEqual([...ONE_CALL, "idle timer.idle closed"]);
    before = sessionTransitions().length;
    const dead = open();
    await request(dead, "/silent");
    await sleep(50);
    sessions.at(-1)?.socket.destroy();
    // A GOAWAY and the end of the stream can come before the end of the session.
    expect((await steps()).at(-1)).toMatch(/^(open|idle) (socket\.(close closed|error error)|rx\.goaway closed)$/);
  });

  it("gives an abort in each state that a request can find", async () => {
    const manager = open();
    const first = request(manager, "/echo");
    manager.abort();
    expect(await first).toBe("error");
    await sleep(20);
    expect(await request(manager, "/silent")).toBe("stream");
    manager.abort(new Error("no network"));
    expect(await steps()).toEqual([
      "closed app.request connecting",
      "connecting app.abort closed",
      "closed connect.aborted closed",
      ...CONNECT,
      "open app.abort error",
    ]);
  });
});

describe("an abort of the connect of connect-node", () => {
  it("lets a request of a later task connect again", async () => {
    const manager = open();
    void request(manager, "/echo");
    manager.abort();
    await sleep(20);
    expect(await request(manager, "/echo")).toBe("stream");
  });

  // These two tests hold the faults of connect-node 2.3.2. A test that fails here shows that a new version changed the fault: turn its expected value.
  it("known fault: lets a request of the same task wait with no end", async () => {
    const manager = open();
    void request(manager, "/echo");
    manager.abort();
    expect(await request(manager, "/echo"), "a correct manager gives a stream").toBe("no end");
    // The end of the first connect sets the state closed after the start of the second connect. The document has this step as a fault.
    expect((await steps()).slice(0, 4)).toEqual(["closed app.request connecting", "connecting app.abort closed", "closed app.request connecting", "connecting connect.aborted closed"]);
    expect(sessionProblems()).toEqual([]);
  });

  it("known fault: opens a new connection for a request that it aborted in a check of the session", async () => {
    const manager = open({ pingIntervalMs: 20 });
    await request(manager, "/echo");
    await sleep(100);
    const second = request(manager, "/echo");
    manager.abort();
    expect(await second, "a correct manager gives an error").toBe("stream");
    expect(sessions).toHaveLength(2);
    expect((await steps()).slice(ONE_CALL.length, ONE_CALL.length + 3)).toEqual(["idle app.request verifying", "verifying app.abort closed", "closed verify.failed connecting"]);
  });
});

describe("the machine of the session manager", () => {
  it("names the two faults of abort() in steps of their own", () => {
    const faults = CONNECT_NODE_SESSION.transitions.filter(({ note }) => note?.includes("fault") === true);
    expect(faults.map(({ id }) => id)).toEqual(["cn.verify-failed", "cn.stale-connect"]);
  });

  it("refuses a change with no event and a state that does not exist", () => {
    const step = (from: string, on: string, to: string) => replay(CONNECT_NODE_SESSION, [{ instance: "one", from, on, to }]);
    expect(step("idle", "(no event)", "closed")).toHaveLength(1);
    expect(step("open", "timer.idle", "closed")).toHaveLength(1);
    expect(step("idle", "timer.idle", "closed")).toEqual([]);
  });
});
