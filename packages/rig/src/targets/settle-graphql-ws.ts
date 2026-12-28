/**
 * The scenarios of C007 for `graphql-ws`. The client takes two functions of the app: `url` and `connectionParams`. A
 * function that gives a token of the app can fail. The subscription then ends with that error.
 */
import { createClient, type Client, type ClientOptions } from "graphql-ws";
import { errorMessage } from "@mark1russell7/text";
import WebSocket from "ws";
import { openWsPeer, settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of each subscription. The client has no retry. */
const LIMIT_MS = 1_000;

/** The failure of a function of the app. */
const failure = (): Promise<never> => Promise.reject(new Error("no token"));

/** This function starts a subscription of `client` and gives its end to `settle`. */
function subscribe(client: Client, settle: (outcome: string) => void): void {
  client.subscribe(
    { query: "subscription { tick }" },
    {
      next: () => undefined,
      error: (error) => settle(`rejected ${errorMessage(error)}`),
      complete: () => settle("completed"),
    },
  );
}

/** This function gives the outcome of `use` with a client for a peer that completes each subscription at once. */
async function withClient(options: (url: string) => Partial<ClientOptions>, use: (client: Client) => Promise<EscapeOutcome>): Promise<EscapeOutcome> {
  const peer = await openWsPeer((socket) => {
    socket.on("message", (raw: Buffer) => {
      const message = JSON.parse(raw.toString()) as { readonly id?: string; readonly type: string };
      if (message.type === "connection_init") socket.send(JSON.stringify({ type: "connection_ack" }));
      if (message.type === "subscribe") socket.send(JSON.stringify({ id: message.id, type: "complete" }));
    });
  });
  const url = `ws://${peer.authority}/`;
  const client = createClient({ url, webSocketImpl: WebSocket, retryAttempts: 0, ...options(url) });
  const outcome = await use(client);
  client.terminate();
  await peer.close();
  return outcome;
}

/** This function gives the outcome of one subscription of a client with `options`. */
const one = (options: (url: string) => Partial<ClientOptions>): Promise<EscapeOutcome> => withClient(options, (client) => settleWithin(LIMIT_MS, (settle) => subscribe(client, settle)));

/** This function starts a subscription while `url` fails, and then a second one while `url` gives the address of the peer. */
function afterFailure(): Promise<EscapeOutcome> {
  let calls = 0;
  return withClient(
    (url) => ({ url: () => (++calls === 1 ? failure() : Promise.resolve(url)) }),
    async (client) => {
      await settleWithin(100, (settle) => subscribe(client, settle));
      return settleWithin(LIMIT_MS, (settle) => subscribe(client, settle));
    },
  );
}

/** The scenarios of the target `graphql-ws/app-functions`. */
export const scenarios: EscapeScenarios = {
  "params-reject": () => one(() => ({ connectionParams: failure })),
  "url-resolves": () => one((url) => ({ url: () => Promise.resolve(url) })),
  "url-rejects": () => one(() => ({ url: failure })),
  "url-rejects-then-resolves": afterFailure,
};
