// The checks of the client under load. An open-loop driver starts the operations at the times of a schedule with a
// seed, so a slow client does not slow its own load. A line of the log gives the latency. The time is not a check,
// because it depends on the runner.
import { ramp, schedule, spike } from "@mark1russell7/rigor-chaos";
import { startScriptedServer, type ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { engineServerOptions, openFrame, until } from "@wirelab/suite-engineio";
import { drive, loadLine } from "@wirelab/suite-engineio/stress";
import { Manager } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectMain,
  connectReply,
  sioFrames,
  sioReply,
  startSioSession,
  suiteEnabled,
  transports,
  webSocketScript,
  webSocketTransport,
  type PollingTransport,
  type SioSession,
} from "./harness.ts";
import type { SioPacket } from "./codec.ts";

const sessions: SioSession[] = [];
const servers: ScriptedServer[] = [];
const managers: Manager[] = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) manager._close();
  await Promise.all(sessions.splice(0).map((item) => item.end()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const all: readonly PollingTransport[] = [...transports, webSocketTransport];
const news = (text: string): SioPacket => ({ type: "EVENT", nsp: "/", data: ["news", text] });

describe.runIf(suiteEnabled)("socket.io-client under load", () => {
  describe.each(all)("$name", (transport) => {
    it("load-sessions: [SIO5-CN-2] [SIO5-PE-4] each session of a ramp gets its session ID and its own events one time, in order", async () => {
      const plan = schedule(ramp(10, 80, 3_000), { arrivals: "poisson", seed: `sessions ${transport.name}` });
      const pathOf = (index: number): string => `/load-${String(index)}/`;
      const expected = plan.times.map((_, index) => [`sid-${String(index)}`, ...[0, 1, 2, 3].map((part) => `session ${String(index)} event ${String(part)}`)]);
      const server = await startScriptedServer(
        engineServerOptions(
          expected.map(([sid = "", ...texts], index) => {
            const handshake = { sid: `engine-${String(index)}` };
            return {
              path: pathOf(index),
              script: {
                handshake,
                polls: [connectMain(sid), ...texts.map((text) => sioReply([news(text)], { delayMs: 5 }))],
                webSockets: [{ steps: [openFrame(handshake), { receive: 1 }, ...sioFrames([connectReply(sid)], 20), ...texts.flatMap((text) => sioFrames([news(text)], 5))] }],
              },
            };
          }),
        ),
      );
      servers.push(server);
      const got = plan.times.map((): unknown[] => []);
      const ends: string[] = [];
      const measure = await drive(
        plan,
        (index) =>
          new Promise<void>((resolve) => {
            const manager = new Manager(server.url, { path: pathOf(index), transports: [transport.implementation], upgrade: false, reconnection: false });
            managers.push(manager);
            const socket = manager.socket("/");
            socket.on("connect", () => void got[index]?.push(socket.id));
            socket.on("connect_error", (error) => void ends.push(`session ${String(index)}: ${error.message}`));
            socket.on("disconnect", (reason) => void ends.push(`session ${String(index)}: ${reason}`));
            socket.on("news", (text: unknown) => {
              got[index]?.push(text);
              if (got[index]?.length === expected[index]?.length) resolve();
            });
          }),
        15_000,
      );
      console.info(`load of ${transport.name}, sessions: ${loadLine(measure)}`);
      expect(ends).toEqual([]);
      expect(measure.unfinished).toBe(0);
      expect(got).toEqual(expected);
    });

    it("load-send: [SIO5-PE-3] each event of a spike arrives one time, in order, and each attachment follows its event", async () => {
      const plan = schedule(spike(50, 600, { before: 500, width: 500, after: 500 }), { arrivals: "poisson", seed: `spike ${transport.name}` });
      const events = plan.times.map((_, index) => [`event ${String(index)}`, ...(index % 4 === 3 ? [new Uint8Array([index % 256, index >> 8])] : [])]);
      const s = await startSioSession(transport, {
        ...webSocketScript([], { maxPayload: 2_000 }),
        polls: [connectMain()],
        posts: [{ fields: { "content-type": "text/html" }, body: "ok", delayMs: 10 }],
      });
      sessions.push(s);
      const socket = s.socket("/");
      await s.next("connect");
      // The first frame of each list is the CONNECT packet.
      const frames = (): unknown[] => s.delivered().frames.slice(1).map((frame) => frame && [(frame.packet.data as unknown[])[1], ...frame.attachments]);
      const measure = await drive(
        plan,
        async (index) => {
          socket.emit("news", ...(events[index] ?? []));
          if (!(await until(() => frames().length > index, 10_000))) throw new Error("The event did not arrive.");
        },
        12_000,
      );
      console.info(`load of ${transport.name}, one session: ${loadLine(measure)}, ${String(s.posts().length)} POST requests`);
      expect(frames()).toEqual(events);
      expect(measure.unfinished).toBe(0);
      expect(s.eventsOf("/").filter((event) => event.kind === "disconnect")).toEqual([]);
    });
  });
});
