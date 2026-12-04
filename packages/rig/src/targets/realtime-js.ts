/**
 * The cause target of `@supabase/realtime-js`: `send()` of a broadcast whose payload has a BigInt. A peer of `ws` plays
 * the Phoenix server of Realtime. It accepts each join and answers each heartbeat.
 */
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { RealtimeClient } from "@supabase/realtime-js";
import { WebSocketServer } from "ws";
import { outcomeOf, type Outcome } from "../outcome.ts";
import type { CauseTarget, TypeTarget } from "./target.ts";
import { until } from "./until.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const REALTIME_JS = { package: "@supabase/realtime-js", version: "2.119.2" } as const;

/** One message of the JSON format of Phoenix 2.0.0: the join ref, the ref, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/** This function starts the Phoenix peer, gives the URL of the peer to `use`, and gives the result of `use`. */
async function withPhoenixPeer<T>(use: (url: string) => Promise<T>): Promise<T> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  server.on("connection", (socket) => {
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const [joinRef, ref, topic, event] = JSON.parse(String(data)) as PhoenixMessage;
      if (event === "phx_join" || event === "heartbeat") {
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
      }
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    return await use(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/realtime/v1`);
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * The cause target of F0020. Before the join, `send()` falls back to REST, and `JSON.stringify` of the body gives the
 * caller its `TypeError`. On a joined channel, the catch of the push replaces each error with an `Error` that says
 * "before joining".
 */
export const realtimeBroadcastBigIntTarget: CauseTarget = {
  id: "realtime-js/broadcast-bigint",
  ...REALTIME_JS,
  state: "open",
  step: "catch-all rethrow with a fixed text",
  reference: "send() of a broadcast with a BigInt in the payload, before the join (the REST fallback)",
  trigger: "send() of a broadcast with a BigInt in the payload, on a joined channel",
  run: (input): Promise<Outcome> =>
    withPhoenixPeer(async (url) => {
      const client = new RealtimeClient(url, { params: { apikey: "anon" }, logger: () => undefined });
      try {
        return await outcomeOf(async () => {
          const channel = client.channel("room");
          if (input === "trigger") {
            await new Promise<void>((resolve, reject) => {
              channel.subscribe((status, error) => {
                if (status === "SUBSCRIBED") resolve();
                else reject(error ?? new Error(`The channel did not join: ${status}.`));
              });
            });
          }
          const status = await channel.send({ type: "broadcast", event: "count", payload: { n: 1n } });
          return [String(status)];
        }, 5_000);
      } finally {
        await client.disconnect();
      }
    }),
};

/** This function starts `sendHeartbeat()` with a connection or with no connection, and tells if `onHeartbeat` got `status`. */
const heartbeatGot = (status: string, connected: boolean) => (): Promise<unknown> =>
  withPhoenixPeer(async (url) => {
    const client = new RealtimeClient(connected ? url : "ws://127.0.0.1:9/realtime/v1", { params: { apikey: "anon" }, logger: () => undefined });
    const seen: string[] = [];
    client.onHeartbeat((one) => seen.push(one));
    try {
      if (connected) {
        client.connect();
        await until("the connection of the RealtimeClient", () => client.isConnected(), 2_000, 20);
      }
      await client.sendHeartbeat();
      await delay(100);
      return seen.includes(status);
    } finally {
      await Promise.race([client.disconnect(), delay(500)]);
    }
  });

/** This function gives the module of a status case: the callback type of `onHeartbeat` has the status. */
const statusSource =
  (status: string) =>
  (value: string): string =>
    `import type { RealtimeClient } from "@supabase/realtime-js";\ntype Status = Parameters<Parameters<RealtimeClient["onHeartbeat"]>[0]>[0];\nexport const value: "${status}" extends Status ? true : false = ${value};\n`;

/**
 * The type target of `@supabase/realtime-js`. F0023 is the known instance. The type of the status of `onHeartbeat` has
 * `disconnected`, but the client drops that status before the callback of the user. The types of the package need the
 * namespace `NodeJS`, so each case has the type package `node`. The target `phoenix/types` has that fault (F0237).
 */
export const realtimeTypesTarget: TypeTarget = {
  id: "realtime-js/types",
  ...REALTIME_JS,
  cases: [
    {
      fault: "value never set",
      control: true,
      detail: "the status sent of onHeartbeat after sendHeartbeat() on a connected client",
      types: ["node"],
      observe: heartbeatGot("sent", true),
      source: statusSource("sent"),
    },
    {
      fault: "value never set",
      detail: "the status disconnected of onHeartbeat after sendHeartbeat() on a client with no connection",
      types: ["node"],
      observe: heartbeatGot("disconnected", false),
      source: statusSource("disconnected"),
    },
  ],
};
