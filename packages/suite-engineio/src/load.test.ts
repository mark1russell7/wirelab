// The checks of the client under load. An open-loop driver starts the operations at the times of a schedule with a
// seed, so a slow client does not slow its own load. A line of the log gives the latency. The time is not a check,
// because it depends on the runner.
import { ramp, schedule, spike } from "@mark1russell7/rigor-chaos";
import { startScriptedServer, type ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { Socket } from "engine.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { active, bytesOf, engineServerOptions, frame, largest, message, normalData, openFrame, payload, startSession, suiteEnabled, transports, until, webSocketTransport, type PollingTransport, type Session, type SessionScript } from "./harness.ts";
import { drive, loadLine } from "./stress.ts";

const sessions: Session[] = [];
const servers: ScriptedServer[] = [];
const clients: Socket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await Promise.all(sessions.splice(0).map((item) => item.end()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const all: readonly PollingTransport[] = [...transports, webSocketTransport];

describe.runIf(suiteEnabled)("engine.io-client under load", () => {
  describe.each(all)("$name", (transport) => {
    it("load-sessions: [EIO4-PT-3] each session of a ramp gets its own messages one time, in order", async () => {
      const plan = schedule(ramp(10, 80, 3_000), { arrivals: "poisson", seed: `sessions ${transport.name}` });
      const expected = plan.times.map((_, index) => [0, 1, 2, 3].map((part) => `session ${String(index)} message ${String(part)}`));
      const pathOf = (index: number): string => `/load-${String(index)}/`;
      const server = await startScriptedServer(
        engineServerOptions(
          expected.map((texts, index) => {
            const handshake = { sid: `sid-${String(index)}` };
            const script: SessionScript = {
              handshake,
              polls: texts.map((text) => payload([message(text)], { delayMs: 5 })),
              webSockets: [{ steps: [openFrame(handshake), ...texts.map((text) => frame(message(text), 5))] }],
            };
            return { path: pathOf(index), script };
          }),
        ),
      );
      servers.push(server);
      const got = plan.times.map((): unknown[] => []);
      const closes: string[] = [];
      const measure = await drive(
        plan,
        (index) =>
          new Promise<void>((resolve) => {
            const client = new Socket(server.url, { path: pathOf(index), transports: [transport.implementation], upgrade: false });
            clients.push(client);
            client.on("message", (data: unknown) => {
              got[index]?.push(normalData(data));
              if (got[index]?.length === expected[index]?.length) resolve();
            });
            client.on("close", (reason: string) => void closes.push(`session ${String(index)}: ${reason}`));
          }),
        15_000,
      );
      console.info(`load of ${transport.name}, sessions: ${loadLine(measure)}`);
      expect(closes).toEqual([]);
      expect(measure.unfinished).toBe(0);
      expect(got).toEqual(expected);
    });

    it("load-send: [EIO4-LP-2] [EIO4-MP-1] [EIO4-LP-3] each message of a spike arrives one time, in order, in the limits of the server", async () => {
      const maxPayload = 2_000;
      const plan = schedule(spike(50, 800, { before: 500, width: 500, after: 500 }), { arrivals: "poisson", seed: `spike ${transport.name}` });
      const texts = plan.times.map((_, index) => `message ${String(index)} ${"z".repeat(index % 60)}`);
      const s = await startSession(transport, {
        handshake: { maxPayload },
        posts: [{ fields: { "content-type": "text/html" }, body: "ok", delayMs: 10 }],
        webSockets: [{ steps: [openFrame({ maxPayload })] }],
      });
      sessions.push(s);
      await s.opened();
      const posts = largest(() => active(s.posts()), 1_500);
      const arrived = (): unknown[] => [...s.posted(), ...s.sent(0)].map((packet) => packet?.data);
      const measure = await drive(plan, (index) => new Promise<void>((resolve) => s.socket.send(texts[index] ?? "", undefined, () => resolve())), 10_000);
      await until(() => arrived().length >= texts.length, 10_000);
      console.info(`load of ${transport.name}, one session: ${loadLine(measure)}, ${String(s.posts().length)} POST requests`);
      expect(arrived()).toEqual(texts);
      expect(measure.unfinished).toBe(0);
      expect(await posts).toBeLessThanOrEqual(1);
      for (const post of s.posts()) expect(bytesOf(post.body)).toBeLessThanOrEqual(maxPayload);
      expect(s.closed()).toBeUndefined();
    });
  });
});
