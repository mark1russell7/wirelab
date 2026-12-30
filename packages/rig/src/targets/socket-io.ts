/**
 * The wire target of `socket.io-client`. A scripted peer of `ws` speaks Engine.IO 4 on the WebSocket transport. It
 * opens the session, accepts the main namespace and acknowledges each event.
 */
import { setTimeout as delay } from "node:timers/promises";
import { Manager, io, type Socket } from "socket.io-client";
import { WebSocketServer } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { heldPeer, openOrClean, untilOpen } from "./held-peer.ts";
import type { LifecycleCell, LifecycleObservation, LifecycleState, LifecycleTarget, TypeTarget, WireTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const SOCKET_IO = { package: "socket.io-client", version: "4.8.4" } as const;

/** The OPEN packet of Engine.IO: the id of the session, no upgrade and long ping times. */
export const OPEN: string = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/** An EVENT packet of Socket.IO with an ack id: the type 2, the id and the arguments. */
const EVENT = /^2(\d+)(\[.*)$/s;

/**
 * This function starts the peer, gives the URL of the peer to `use`, and gives the run. The peer acknowledges each event
 * with the one argument `ok`, as a server callback `callback("ok")` does.
 */
async function withPeer<T>(use: (url: string, wire: string[]) => Promise<T>): Promise<T> {
  const wire: string[] = [];
  const server = new WebSocketServer(peerListen());
  server.on("connection", (socket) => {
    socket.send(OPEN);
    socket.on("message", (data) => {
      const text = String(data);
      // The Engine.IO type 4 is a message. Its first character after the type is the Socket.IO type.
      if (text === "2") return socket.send("3");
      if (!text.startsWith("4")) return;
      const packet = text.slice(1);
      if (packet.startsWith("0")) return socket.send(`40${JSON.stringify({ sid: "rig-main" })}`);
      const event = EVENT.exec(packet);
      if (event === null) return;
      const [, id, args] = event;
      wire.push(`emit ${String((JSON.parse(args ?? "[]") as unknown[])[0])}`);
      socket.send(`43${id ?? ""}${JSON.stringify(["ok"])}`);
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    return await use(`ws://${peerAddressOf(server).authority}`, wire);
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * The target of F0064: `emit()` with an ack callback on a client with `retries`. The peer gives a positive ack at once.
 * With `ackTimeout`, the callback gets the value. Without it, the client takes the value as an error and sends the event
 * again until the tries end.
 */
export const socketIoRetriesTarget: WireTarget = {
  id: "socket.io-client/retries-ack",
  ...SOCKET_IO,
  call: "emit with retries",
  reply: "positive ack",
  reference: "retries 2 and ackTimeout 1000, and the peer acknowledges with ok",
  trigger: "retries 2 and no ackTimeout, and the peer acknowledges with ok",
  rule: () => ({ kind: "value", wire: ["emit ev"] }),
  run: (input) =>
    withPeer(async (url, wire) => {
      const socket = io(url, {
        transports: ["websocket"],
        reconnection: false,
        retries: 2,
        ...(input === "reference" ? { ackTimeout: 1_000 } : {}),
      });
      try {
        const outcome = await outcomeOf(
          () =>
            new Promise<readonly string[]>((resolve, reject) => {
              socket.emit("ev", "x", (error: unknown, value: unknown) => {
                if (error !== null && error !== undefined) reject(error);
                else resolve([String(value)]);
              });
            }),
          5_000,
        );
        await delay(300);
        return { outcome, wire: [...wire] };
      } finally {
        socket.close();
      }
    }),
};

/** The namespace of the lifecycle target. The main namespace stays open, so the cells change only this namespace. */
const NAMESPACE = "/foo";

/** The peer of the lifecycle target: its URL, and the number of live sessions of the namespace on its open connections. */
interface NamespacePeer {
  readonly url: string;
  sessions(): number;
}

/**
 * This function starts a peer that accepts the main namespace at once and the namespace `/foo` after `acceptDelay`
 * milliseconds. Each accepted CONNECT of `/foo` is one session until its DISCONNECT or the end of its connection.
 */
async function withNamespacePeer<T>(acceptDelay: number, use: (peer: NamespacePeer) => Promise<T>): Promise<T> {
  const live = new Map<object, number>();
  const server = new WebSocketServer(peerListen());
  server.on("connection", (socket) => {
    live.set(socket, 0);
    socket.on("close", () => live.delete(socket));
    socket.send(OPEN);
    socket.on("message", (data) => {
      const text = String(data);
      if (text === "2") return socket.send("3");
      if (text === "40" || text.startsWith("40{")) return socket.send(`40${JSON.stringify({ sid: "rig-main" })}`);
      if (text.startsWith(`40${NAMESPACE},`)) {
        setTimeout(() => {
          const count = live.get(socket);
          if (count === undefined) return;
          live.set(socket, count + 1);
          socket.send(`40${NAMESPACE},${JSON.stringify({ sid: `rig-foo-${String(count + 1)}` })}`);
        }, acceptDelay);
        return;
      }
      if (text.startsWith(`41${NAMESPACE},`)) live.set(socket, Math.max((live.get(socket) ?? 0) - 1, 0));
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    const url = `ws://${peerAddressOf(server).authority}`;
    return await use({ url, sessions: () => [...live.values()].reduce((sum, one) => sum + one, 0) });
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** The state of a socket of a namespace: open when connected, connecting while it is active, and closed after that. */
const namespaceState = (socket: Socket): LifecycleState => (socket.connected ? "open" : socket.active ? "connecting" : "closed");

/**
 * This function waits until `socket` connects. It rejects with the error of a connection that fails. The clients of these
 * cells do not try again, so a wait for the connection only has no end.
 */
const untilConnected = (socket: Socket): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });

/** The cells of the lifecycle target of `socket.io-client`. */
const SOCKET_IO_CELLS: readonly LifecycleCell[] = [
  { call: "close", phase: "open", control: true, detail: "disconnect() of a connected namespace" },
  { call: "connect", phase: "handshake", detail: "connect() while the CONNECT of the namespace waits for its reply" },
  { call: "close", phase: "handshake", detail: "disconnect() while the CONNECT of the namespace waits for its reply" },
];

/**
 * The lifecycle target of the namespaces of `socket.io-client` on the WebSocket transport. The main namespace connects
 * first, and each cell changes the namespace `/foo`. F0057 and F0058 are the known instances.
 */
export const socketIoNamespaceTarget: LifecycleTarget = {
  id: "socket.io-client/namespace",
  ...SOCKET_IO,
  cells: SOCKET_IO_CELLS,
  run: (cell): Promise<LifecycleObservation> =>
    withNamespacePeer(cell.phase === "handshake" ? 200 : 0, async (peer) => {
      const manager = new Manager(peer.url, { transports: ["websocket"], reconnection: false });
      const main = manager.socket("/");
      try {
        await untilConnected(main);
        const foo = manager.socket(NAMESPACE);
        if (cell.phase === "open") await untilConnected(foo);
        if (cell.call === "connect") foo.connect();
        else foo.disconnect();
        await delay(700);
        return { state: namespaceState(foo), peerSessions: peer.sessions() };
      } finally {
        main.disconnect();
      }
    }),
  sequence: {
    calls: ["connect", "close"],
    detail: "connect() and disconnect() of the namespace /foo of socket.io-client, whose CONNECT the peer accepts after 50 ms",
    open: async () => {
      const held = await heldPeer<NamespacePeer>((use) => withNamespacePeer(50, use));
      const manager = new Manager(held.peer.url, { transports: ["websocket"], reconnection: false });
      const main = manager.socket("/");
      const foo = manager.socket(NAMESPACE);
      const dispose = async (): Promise<void> => {
        foo.disconnect();
        main.disconnect();
        await held.release();
      };
      await openOrClean(() => untilOpen(() => main.connected && foo.connected, 2_000, `The namespace ${NAMESPACE}`), dispose);
      return {
        call: (call) => void (call === "connect" ? foo.connect() : foo.disconnect()),
        observe: () => ({ state: namespaceState(foo), peerSessions: held.peer.sessions() }),
        dispose,
      };
    },
  },
};

/** This function emits `hello` with `emitWithAck()`, with or with no `timeout()`, and gives the reply of the peer. */
const ackReply = (withTimeout: boolean) => (): Promise<unknown> =>
  withPeer(async (url) => {
    const socket = io(url, { transports: ["websocket"], forceNew: true, reconnection: false });
    try {
      const reply: unknown = await (withTimeout ? socket.timeout(2_000).emitWithAck("hello", "x") : socket.emitWithAck("hello", "x"));
      return reply;
    } finally {
      socket.disconnect();
    }
  });

/** This function gives the module of an ack case. A reply of the type `any` makes the type of the value `never`. */
const ackSource =
  (call: string) =>
  (value: string): string =>
    `import type { Socket } from "socket.io-client";\ntype Events = { hello: (text: string, callback: (reply: string) => void) => void };\ndeclare const socket: Socket<{}, Events>;\nexport const reply = () => socket${call}.emitWithAck("hello", "x");\ntype Reply = Awaited<ReturnType<typeof reply>>;\ntype IsAny<T> = 0 extends 1 & T ? true : false;\nexport const value: IsAny<Reply> extends true ? never : Reply = ${value};\n`;

/** This function connects a client to a peer with no connection state recovery, and gives `pick` of the connected socket. */
const connectedValue = (pick: (socket: Socket) => unknown) => (): Promise<unknown> =>
  withNamespacePeer(0, async (peer) => {
    const socket = io(peer.url, { transports: ["websocket"], reconnection: false });
    try {
      await untilConnected(socket);
      return pick(socket);
    } finally {
      socket.disconnect();
    }
  });

/**
 * The type target of `socket.io-client`. Each case reads a field of a connected socket at run time. Then it assigns that
 * value to the type of the field. F0060 is the known instance.
 */
export const socketIoTypesTarget: TypeTarget = {
  id: "socket.io-client/types",
  ...SOCKET_IO,
  cases: [
    {
      fault: "value never set",
      control: true,
      detail: "the value of socket.connected after the connection",
      observe: connectedValue((socket) => socket.connected),
      source: (value) => `import type { Socket } from "socket.io-client";\nexport const value: Socket["connected"] = ${value};\n`,
    },
    {
      fault: "value never set",
      detail: "the value of socket.recovered after a connection with no connection state recovery",
      observe: connectedValue((socket) => socket.recovered),
      source: (value) => `import type { Socket } from "socket.io-client";\nexport const value: Socket["recovered"] = ${value};\n`,
    },
    {
      fault: "return type of any",
      control: true,
      detail: "the reply of emitWithAck(), which the peer acknowledges with ok",
      observe: ackReply(false),
      source: ackSource(""),
    },
    {
      fault: "return type of any",
      detail: "the reply of timeout(ms).emitWithAck(), which the peer acknowledges with ok",
      observe: ackReply(true),
      source: ackSource(".timeout(1000)"),
    },
  ],
};
