// The checks of the client under load. An open-loop driver starts the operations at the times of a schedule with a
// seed, so a slow client does not slow its own load. A line of the log gives the latency. The time is not a check,
// because it depends on the runner.
import { ramp, schedule, spike } from "@mark1russell7/rigor-chaos";
import { startScriptedServer, type ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { drive, loadLine } from "@wirelab/suite-engineio/stress";
import SockJS from "sockjs-client";
import { afterEach, describe, expect, it } from "vitest";
import { arrayFrame, openFrame } from "./codec.ts";
import { basePath, sendAccepted, serverId, sessionId, sockServerOptions, startSession, suiteEnabled, transports, until, type Session, type SockClient } from "./harness.ts";

const sessions: Session[] = [];
const servers: ScriptedServer[] = [];
const clients: SockClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await Promise.all(sessions.splice(0).map((item) => item.end()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe.runIf(suiteEnabled)("sockjs-client under load", () => {
  describe.each(transports)("%s", (name) => {
    it("load-sessions: [SJ-PF-3] each session of a ramp gets its own messages one time, in order", async () => {
      const plan = schedule(ramp(10, 60, 3_000), { arrivals: "poisson", seed: `sessions ${name}` });
      const expected = plan.times.map((_, index) => [0, 1, 2, 3].map((part) => `session ${String(index)} message ${String(part)}`));
      // Each session has its own base path on one server, so the replies of two sessions do not mix.
      const baseOf = (index: number): string => `/load-${String(index)}`;
      const parts = expected.map((texts, index) => {
        const options = sockServerOptions({ frames: [openFrame, ...texts.map((text) => arrayFrame([text]))], gapMs: 5 });
        const move = <T extends { readonly path: string }>(items: readonly T[] | undefined): T[] => (items ?? []).map((item) => ({ ...item, path: baseOf(index) + item.path.slice(basePath.length) }));
        return { routes: move(options.routes), webSockets: move(options.webSockets) };
      });
      const server = await startScriptedServer({ routes: parts.flatMap((part) => part.routes), webSockets: parts.flatMap((part) => part.webSockets) });
      servers.push(server);
      const got = plan.times.map((): unknown[] => []);
      const closes: string[] = [];
      const measure = await drive(
        plan,
        (index) =>
          new Promise<void>((resolve) => {
            const client = new SockJS(server.url + baseOf(index), null, { transports: [name], server: serverId, sessionId: () => sessionId, timeout: 5_000 }) as unknown as SockClient;
            clients.push(client);
            client.addEventListener("message", (event) => {
              got[index]?.push(event.data);
              if (got[index]?.length === expected[index]?.length) resolve();
            });
            client.addEventListener("close", (event) => void closes.push(`session ${String(index)}: ${String(event.code)}`));
          }),
        15_000,
      );
      console.info(`load of ${name}, sessions: ${loadLine(measure)}`);
      expect(closes).toEqual([]);
      expect(measure.unfinished).toBe(0);
      expect(got).toEqual(expected);
    });

    it("load-send: [SJ-XP-1] [SJ-WS-1] each message of a spike arrives one time, in order", async () => {
      const plan = schedule(spike(50, 600, { before: 500, width: 500, after: 500 }), { arrivals: "poisson", seed: `spike ${name}` });
      const texts = plan.times.map((_, index) => `message ${String(index)}`);
      const s = await startSession({ sendReplies: [{ ...sendAccepted, delayMs: 10 }] }, { transports: [name] });
      sessions.push(s);
      await s.opened();
      const measure = await drive(
        plan,
        async (index) => {
          s.socket.send(texts[index] ?? "");
          if (!(await until(() => s.sent().length > index, 10_000))) throw new Error("The message did not arrive.");
        },
        12_000,
      );
      console.info(`load of ${name}, one session: ${loadLine(measure)}, ${String(s.sends().length)} requests of xhr_send`);
      expect(s.sent()).toEqual(texts);
      expect(measure.unfinished).toBe(0);
      expect(s.closed()).toBeUndefined();
    });
  });
});
