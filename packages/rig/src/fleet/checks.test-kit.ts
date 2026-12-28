/**
 * The checks of `socket.io-client` against a fleet of servers behind a balancer. The local test uses processes and a
 * TCP balancer, and the test at the rung `kind` uses pods and Services. The checks are the same.
 */
import { setTimeout as delay } from "node:timers/promises";
import { createPrinter } from "@mark1russell7/text/print";
import { io, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { FLEET_SIZE } from "./objects.ts";

/** The printer of the measures of a run. The log of the job keeps each line. */
const printer = createPrinter({ out: process.stdout });

/** A fleet under test. */
export interface Fleet {
  /** The URL of the balancer that sends each connection of one client to one server. */
  readonly sticky: string;
  /** The URL of the balancer that chooses a server for each connection. */
  readonly spread: string;
  /** This function stops the server with the name `name`. */
  stop(name: string): void | Promise<void>;
}

/** One client, with the names of its servers and the values that a server heard. */
interface Client {
  readonly socket: Socket;
  readonly servers: string[];
  readonly heard: [value: number, server: string][];
  readonly errors: string[];
  readonly disconnects: string[];
  /** The text of the error of each disconnect: the status and the body of the answer that ended the session. */
  readonly causes: string[];
}

/** This function gives the message of an error of the client, with the status and the body of the HTTP answer behind it. */
function failureText(error: unknown): string {
  const { message, context } = (error ?? {}) as { message?: string; context?: { status?: number; responseText?: string } };
  return `${message ?? ""} ${String(context?.status)} ${context?.responseText ?? ""}`;
}

/** This function waits until `done` gives true, or throws an error with `what` after `limitMs`. */
async function until(what: string, done: () => boolean, limitMs = 30_000): Promise<void> {
  const end = performance.now() + limitMs;
  while (!done()) {
    if (performance.now() >= end) throw new Error(`No ${what} in ${String(limitMs)} ms.`);
    await delay(20);
  }
}

/** This function defines the checks of a fleet. `fleet` gives the fleet when a check starts. */
export function fleetChecks(fleet: () => Fleet): void {
  const sockets: Socket[] = [];

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  const client = (url: string, transport: "polling" | "websocket", reconnection = true): Client => {
    const socket = io(url, { transports: [transport], forceNew: true, reconnection, reconnectionDelay: 200, reconnectionDelayMax: 1_000, timeout: 5_000 });
    sockets.push(socket);
    const one: Client = { socket, servers: [], heard: [], errors: [], disconnects: [], causes: [] };
    socket.on("server", (name: string) => one.servers.push(name));
    socket.on("heard", (value: number, server: string) => one.heard.push([value, server]));
    socket.on("connect_error", (error) => one.errors.push(failureText(error)));
    socket.on("disconnect", (reason, description) => {
      one.disconnects.push(reason);
      one.causes.push(failureText(description));
    });
    return one;
  };

  describe("a fleet of servers with no shared session", { timeout: 90_000 }, () => {
    it("polling with affinity: each request of a session gets to one server, and each message arrives one time", async () => {
      const one = client(fleet().sticky, "polling");
      await until("server name", () => one.servers.length === 1);
      for (let value = 0; value < 10; value += 1) {
        one.socket.emit("say", value);
        // With a wait for each answer, each message has its own POST request, so ten requests go through the balancer.
        await until(`answer ${String(value)}`, () => one.heard.length > value);
      }
      expect(one.heard).toEqual(Array.from({ length: 10 }, (_, value) => [value, one.servers[0]]));
      expect([...one.errors, ...one.disconnects]).toEqual([]);
    });

    it("polling with no affinity: a request that gets to a different server loses the session", async () => {
      // One session can have all its first requests on one server. Eight sessions of 20 messages each cannot.
      const all = Array.from({ length: 8 }, () => client(fleet().spread, "polling", false));
      const failed = (one: Client): boolean => one.errors.length > 0 || one.disconnects.length > 0;
      for (let value = 0; value < 20; value += 1) {
        for (const one of all) if (!failed(one)) one.socket.emit("say", value);
        await delay(50);
      }
      await until("end of each session", () => all.every(failed));
      // Each session ends with a disconnect, and its error has the answer of the server. The refusal can come before or
      // after the namespace connects: the balancer chooses. Only a refusal before it also gives a connect_error.
      const isRefusal = (text: string): boolean => text.includes("Session ID unknown");
      const refused = all.filter((one) => one.causes.some(isRefusal)).length;
      const early = all.filter((one) => one.errors.some(isRefusal)).length;
      printer.line(`fleet: ${String(all.length)} polling sessions with no affinity ended, ${String(refused)} with an unknown session, ${String(early)} before the namespace connected`);
      expect(refused).toBeGreaterThan(0);
    });

    it("WebSocket with no affinity: each session stays on the server of its connection, and the sessions use the fleet", async () => {
      const all = Array.from({ length: 24 }, () => client(fleet().spread, "websocket"));
      await until("server name of each session", () => all.every((one) => one.servers.length === 1));
      for (const one of all) for (let value = 0; value < 10; value += 1) one.socket.emit("say", value);
      await until("answer to each message", () => all.every((one) => one.heard.length >= 10));
      for (const one of all) {
        expect(one.heard).toEqual(Array.from({ length: 10 }, (_, value) => [value, one.servers[0]]));
        expect([...one.errors, ...one.disconnects]).toEqual([]);
      }
      const used = new Set(all.map((one) => one.servers[0]));
      printer.line(`fleet: ${String(all.length)} WebSocket sessions on ${String(used.size)} of ${String(FLEET_SIZE)} servers`);
      expect(used.size).toBeGreaterThan(1);
    });

    it.each([
      ["WebSocket", "websocket", "spread"],
      ["polling with affinity", "polling", "sticky"],
    ] as const)("%s: after its server stops, the client opens a session on a different server and sends the messages of the gap one time", async (_, transport, balancer) => {
      const one = client(fleet()[balancer], transport);
      await until("server name", () => one.servers.length === 1);
      const first = one.servers[0] ?? "";
      const id = one.socket.id;
      one.socket.emit("say", 0);
      await until("first answer", () => one.heard.length === 1);
      const start = performance.now();
      await fleet().stop(first);
      await until("disconnect event", () => one.disconnects.length > 0);
      for (const value of [1, 2, 3]) one.socket.emit("say", value);
      await until("second session", () => one.servers.length > 1, 60_000);
      const gap = performance.now() - start;
      const second = one.servers.at(-1) ?? "";
      await until("answers of the gap", () => one.heard.length >= 4);
      // A second answer to one message comes in this time.
      await delay(300);
      printer.line(`fleet: ${transport} changed from ${first} to ${second} in ${gap.toFixed(0)} ms, ${String(one.errors.length)} tries failed`);
      expect(second).not.toBe(first);
      expect(one.socket.id).not.toBe(id);
      expect(one.heard).toEqual([[0, first], [1, second], [2, second], [3, second]]);
    });
  });
}
