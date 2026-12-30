/**
 * The cause target of `partysocket`: `close()` with a close code that the WebSocket API rejects. A peer of `ws` accepts
 * each connection. `partysocket` uses the global WebSocket of Node.js, which accepts only the codes 1000 and 3000 to 4999.
 */
import { setTimeout as delay } from "node:timers/promises";
import ReconnectingWebSocket from "partysocket/ws";
import { WebSocketServer } from "ws";
import { cutProxyPod, kindRouteOf, untilRouteServes } from "../kind/route.ts";
import { outcomeOf, type Outcome } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { openWsPeer } from "./escape-peer.ts";
import { heldPeer, openOrClean, untilOpen } from "./held-peer.ts";
import type { CauseTarget, LifecycleCell, LifecycleObservation, LifecycleState, LifecycleTarget, TypeTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const PARTYSOCKET = { package: "partysocket", version: "1.3.0" } as const;

/** The close code of the target. The WebSocket API rejects it with an `InvalidAccessError`. */
const CODE = 1001;

/** The part of a socket that the target uses: the socket of the WebSocket API, or a `ReconnectingWebSocket`. */
interface Closable {
  addEventListener(type: "open" | "error", listener: () => void, options?: { readonly once?: boolean }): void;
  close(code?: number, reason?: string): void;
}

/** This function starts a peer that accepts each connection, gives the URL of the peer to `use`, and gives the result of `use`. */
async function withPeer<T>(use: (url: string) => Promise<T>): Promise<T> {
  const server = new WebSocketServer(peerListen());
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    return await use(`ws://${peerAddressOf(server).authority}/`);
  } finally {
    // The peer ends each connection, also the inner socket that the trigger leaves open (F0038).
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function waits for the open event of `socket`. An error event before it rejects. */
const opened = (socket: Closable): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The socket did not open.")), { once: true });
  });

/**
 * The cause target of F0038. `partysocket` copies the WebSocket API, so the reference is that API. Its `close(1001)`
 * throws an `InvalidAccessError`. `close(1001)` of a `ReconnectingWebSocket` drops that error, and the caller gets no error.
 */
export const partysocketCloseCodeTarget: CauseTarget = {
  id: "partysocket/close-code",
  ...PARTYSOCKET,
  state: "open",
  step: "catch-all drops the error",
  reference: "close(1001) of an open socket of the WebSocket API that partysocket copies",
  trigger: "close(1001) of an open ReconnectingWebSocket of partysocket/ws",
  run: (input): Promise<Outcome> =>
    withPeer((url) =>
      outcomeOf(async () => {
        const socket: Closable = input === "reference" ? new WebSocket(url) : new ReconnectingWebSocket(url, [], { maxRetries: 0 });
        await opened(socket);
        try {
          socket.close(CODE);
          return ["no error"];
        } finally {
          // A valid close ends the socket of the reference, which the bad code did not close.
          if (input === "reference") socket.close();
        }
      }, 5_000),
    ),
};

/**
 * This function starts a peer that accepts each connection, and gives its URL and a count of its open connections to
 * `use`. With `endFirst`, the peer ends the first connection at once, so the client enters its backoff wait.
 */
async function withCountingPeer<T>(endFirst: boolean, use: (url: string, sessions: () => number) => Promise<T>): Promise<T> {
  const server = new WebSocketServer(peerListen());
  let connections = 0;
  server.on("connection", (socket) => {
    connections += 1;
    if (endFirst && connections === 1) socket.terminate();
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    const url = `ws://${peerAddressOf(server).authority}/`;
    return await use(url, () => [...server.clients].filter((one) => one.readyState === one.OPEN).length);
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function gives the state of a `ReconnectingWebSocket` from its `readyState`. */
const socketState = (socket: ReconnectingWebSocket): LifecycleState =>
  socket.readyState === socket.OPEN ? "open" : socket.readyState === socket.CLOSED ? "closed" : "connecting";

/** This function waits for one event of `socket`. */
const once = (socket: ReconnectingWebSocket, type: "open" | "close"): Promise<void> =>
  new Promise<void>((resolve) => socket.addEventListener(type, () => resolve(), { once: true }));

/** The kind route of this process, or undefined off the rung `kind`. */
const kindRoute = kindRouteOf(process.env);

/**
 * The longest wait for a new pod after a cut, in milliseconds. It ends before the backoff wait of 10 s. In 30 runs of the
 * job `kind`, a new pod started in 3 s or less, and one pod started after 30 s. Such a pod gives the cell an error that
 * tells its state.
 */
const SERVED_MS = 8_000;

/** The cells of the lifecycle target of `partysocket/ws`. */
const PARTYSOCKET_CELLS: readonly LifecycleCell[] = [
  { call: "close", phase: "open", control: true, detail: "close() of an open socket" },
  { call: "reconnect", phase: "open", detail: "reconnect() of an open socket whose shouldReconnectOnClose refuses the code 1000" },
  { call: "reconnect", phase: "backoff", detail: "reconnect() during a backoff wait of 10 s" },
];

/**
 * The lifecycle target of `ReconnectingWebSocket` of `partysocket/ws`. F0039 and F0048 are the known instances. The
 * backoff cell sets a delay of 10 s, and the client settles for 1 s, so only a reconnect at once opens the socket.
 *
 * At the rung `kind`, the backoff cell cuts the first connection with a deletion of the pod of the proxy. The cell then
 * waits until a new pod serves the route, in the backoff wait. Thus `reconnect()` comes in the transition to a new pod.
 */
export const partysocketLifecycleTarget: LifecycleTarget = {
  id: "partysocket/ws",
  ...PARTYSOCKET,
  cells: PARTYSOCKET_CELLS,
  run: (cell): Promise<LifecycleObservation> =>
    withCountingPeer(cell.phase === "backoff" && kindRoute === undefined, async (url, sessions) => {
      const options =
        cell.phase === "backoff"
          ? { minReconnectionDelay: 10_000, maxReconnectionDelay: 10_000 }
          : { shouldReconnectOnClose: (event: { readonly code: number }) => event.code !== 1000 };
      const socket = new ReconnectingWebSocket(url, [], options);
      try {
        if (cell.phase === "backoff" && kindRoute !== undefined) {
          await once(socket, "open");
          const closed = once(socket, "close");
          cutProxyPod(kindRoute);
          await closed;
          const { hostname, port } = new URL(url);
          await untilRouteServes(kindRoute, hostname, Number(port), SERVED_MS);
        } else await once(socket, cell.phase === "backoff" ? "close" : "open");
        if (cell.call === "close") socket.close();
        else socket.reconnect();
        await delay(1_000);
        return { state: socketState(socket), peerSessions: sessions() };
      } finally {
        socket.close();
      }
    }),
  sequence: {
    calls: ["close", "reconnect"],
    detail: "close() and reconnect() of a ReconnectingWebSocket of partysocket/ws with the default options",
    open: async () => {
      const held = await heldPeer<{ readonly url: string; sessions(): number }>((use) => withCountingPeer(false, (url, sessions) => use({ url, sessions })));
      const socket = new ReconnectingWebSocket(held.peer.url, []);
      const dispose = async (): Promise<void> => {
        socket.close();
        await held.release();
      };
      await openOrClean(() => untilOpen(() => socket.readyState === socket.OPEN, 2_000, "The ReconnectingWebSocket"), dispose);
      return {
        call: (call) => (call === "close" ? socket.close() : socket.reconnect()),
        observe: () => ({ state: socketState(socket), peerSessions: held.peer.sessions() }),
        dispose,
      };
    },
  },
};

/** The module of the DOM lib cases: a Node.js client of `partysocket/ws`, as the README of the entry shows. */
/** This function gives the message of the error event of `partysocket/ws` when the peer refuses the upgrade. */
const errorMessageOfRefusal = async (): Promise<unknown> => {
  const peer = await openWsPeer(() => undefined, false);
  const socket = new ReconnectingWebSocket(`ws://${peer.authority}/`, [], { maxRetries: 0 });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error("no error event in 2000 ms")), 2_000);
      socket.onerror = (event) => {
        clearTimeout(limit);
        resolve(event.message);
      };
    });
  } finally {
    socket.close();
    await peer.close();
  }
};

const WS_CLIENT = `import ReconnectingWebSocket from "partysocket/ws";\nexport const socket = new ReconnectingWebSocket("ws://127.0.0.1:1/");\n`;

/**
 * The type target of `partysocket`. F0052, F0053 and F0054 are the known instances. The entry `partysocket/ws` is for Node.js,
 * so its types compile with no DOM lib. `PartySocket.fetch` builds its URL from `basePath` with no room at run time.
 */
export const partysocketTypesTarget: TypeTarget = {
  id: "partysocket/types",
  ...PARTYSOCKET,
  cases: [
    { fault: "needs the DOM lib", control: true, detail: "a client of partysocket/ws with the DOM lib", source: () => WS_CLIENT },
    { fault: "needs the DOM lib", detail: "a client of partysocket/ws on Node.js with no DOM lib", lib: ["es2023"], source: () => WS_CLIENT },
    {
      fault: "documented value refused",
      control: true,
      detail: "PartySocket.fetch with a host and a room",
      source: () => `import PartySocket from "partysocket";\nexport const done = PartySocket.fetch({ host: "example.com", room: "r" });\n`,
    },
    {
      fault: "documented value refused",
      detail: "PartySocket.fetch with a host and a basePath, which the runtime accepts with no room",
      source: () => `import PartySocket from "partysocket";\nexport const done = PartySocket.fetch({ host: "example.com", basePath: "custom/route" });\n`,
    },
    {
      fault: "wrong event type",
      control: true,
      detail: "the message of the error event in onerror of partysocket/ws, when the peer refuses the upgrade",
      observe: errorMessageOfRefusal,
      source: (value) =>
        `import type ReconnectingWebSocket from "partysocket/ws";\ntype Failure = Parameters<NonNullable<ReconnectingWebSocket["onerror"]>>[0];\nexport const value: Failure["message"] = ${value};\n`,
    },
    {
      fault: "wrong event type",
      detail: "the message of the same error event in onError of the React hooks of partysocket",
      observe: errorMessageOfRefusal,
      source: (value) =>
        `import type usePartySocket from "partysocket/react";\ntype Failure = Parameters<NonNullable<Parameters<typeof usePartySocket>[0]["onError"]>>[0];\nexport const value: Failure["message"] = ${value};\n`,
    },
  ],
};
