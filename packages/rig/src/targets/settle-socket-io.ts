/**
 * The scenarios of C007 for `socket.io-client`. The client connects to a port with no server. A volatile emit while
 * the client connects drops its packet.
 */
import { createServer, type AddressInfo } from "node:net";
import { io } from "socket.io-client";
import { settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of the call. */
const LIMIT_MS = 2_000;

/** This function gives a free port with no server on it. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // test-ports: the scenario needs a port with no server
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** This function sends a volatile `emitWithAck` while the client connects. A `timeout` in ms adds the timeout of the ack. */
async function volatileEmit(timeout: number | undefined): Promise<EscapeOutcome> {
  const socket = io(`http://127.0.0.1:${String(await freePort())}`, { reconnection: false });
  const emitter = timeout === undefined ? socket.volatile : socket.volatile.timeout(timeout);
  const outcome = await settleWithin(LIMIT_MS, (settle) => {
    emitter.emitWithAck("hello").then(
      () => settle("resolved"),
      (error: unknown) => settle(`rejected (${error instanceof Error ? error.message : String(error)})`),
    );
  });
  socket.close();
  return outcome;
}

/** The scenarios of the target `socket.io-client/volatile`. */
export const scenarios: EscapeScenarios = {
  "volatile-emit-with-timeout": () => volatileEmit(500),
  "volatile-emit": () => volatileEmit(undefined),
};
