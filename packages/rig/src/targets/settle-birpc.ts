/**
 * The scenarios of C007 for `birpc`. Two ends of `birpc` talk over an in-process channel. The client has an `onRequest`
 * hook. The hook of a control waits for `next()`. The hook of a fail case starts `next()` and stops at once. The type of
 * the hook permits this.
 */
import { createBirpc, type BirpcOptions } from "birpc";
import { settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The timeout in ms of each call of the client. */
const TIMEOUT_MS = 300;

/** The limit in ms of each call: the timeout and a margin. */
const LIMIT_MS = 2_000;

/** The time in ms before the peer gives its reply. The reply arrives in the timeout. */
const REPLY_MS = 50;

/** The functions of the peer. `answer` replies after `REPLY_MS`, and `silent` does not reply at any time. */
interface PeerFunctions {
  answer(): Promise<string>;
  silent(): Promise<string>;
}

/** The hook of the client: `awaits` waits for `next()`, and `returns` starts `next()` and stops at once. */
type Hook = "awaits" | "returns";

/** The `onRequest` hook of each kind. */
const hooks: Readonly<Record<Hook, NonNullable<BirpcOptions<PeerFunctions, object>["onRequest"]>>> = {
  awaits: async (req, next) => {
    await next(req);
  },
  returns: (req, next) => {
    void next(req).catch(() => undefined);
  },
};

/** This function gives the text of the call to `settle` when the call resolves or rejects. */
function settleOn(call: Promise<unknown>, settle: (outcome: string) => void): void {
  call.then(
    () => settle("resolved"),
    (error: unknown) => settle(`rejected ${error instanceof Error ? error.message : String(error)}`),
  );
}

/** This function starts the function `method` of the peer through a client with the hook `hook`. */
async function callThroughHook(method: keyof PeerFunctions, hook: Hook): Promise<EscapeOutcome> {
  const toPeer = new Set<(data: unknown) => void>();
  const toClient = new Set<(data: unknown) => void>();
  const deliver = (listeners: Set<(data: unknown) => void>, data: unknown): void => {
    setImmediate(() => {
      for (const listener of listeners) listener(data);
    });
  };
  const peerFunctions: PeerFunctions = {
    answer: () => new Promise((resolve) => setTimeout(() => resolve("answer"), REPLY_MS)),
    silent: () => new Promise(() => undefined),
  };
  const peer = createBirpc<object, PeerFunctions>(peerFunctions, {
    post: (data) => deliver(toClient, data),
    on: (listener) => toPeer.add(listener),
    timeout: -1,
  });
  const client = createBirpc<PeerFunctions>(
    {},
    {
      post: (data) => deliver(toPeer, data),
      on: (listener) => toClient.add(listener),
      timeout: TIMEOUT_MS,
      onRequest: hooks[hook],
    },
  );
  const outcome = await settleWithin(LIMIT_MS, (settle) => settleOn(client[method](), settle));
  client.$close();
  peer.$close();
  return outcome;
}

/** The scenarios of the target `birpc/on-request`. */
export const scenarios: EscapeScenarios = {
  "hook-awaits-reply": () => callThroughHook("answer", "awaits"),
  "hook-returns-reply": () => callThroughHook("answer", "returns"),
  "hook-awaits-silent": () => callThroughHook("silent", "awaits"),
  "hook-returns-silent": () => callThroughHook("silent", "returns"),
};
