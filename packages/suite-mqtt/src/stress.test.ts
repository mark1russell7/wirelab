// The checks of the client behind a fault proxy and under a load schedule. A plan and a schedule are data with a seed, so
// a run applies the same faults and the same load again. The publisher connects through the proxy, and the subscriber
// connects to the broker. The proxy needs TCP, so these checks operate only in Node.js.
import { faultPlan, schedule, spike, type FaultPlan, type FaultSpec } from "@mark1russell7/rigor-chaos";
import { drive, faultCounts, loadLine, through, wholeFaults, type FaultRoute } from "@wirelab/suite-engineio/stress";
import type { IClientOptions } from "mqtt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { brokerUrl, closeAll, open, peakInFlight, reusedIdentifiers, uniqueName, type Peer } from "./harness.ts";

const routes: FaultRoute[] = [];

afterEach(async () => {
  await closeAll();
  await Promise.all(routes.splice(0).map((route) => route.close()));
});

const seeds = ["a", "b", "c"];
const wait = { timeout: 15_000, interval: 20 } as const;

/** This function starts a fault proxy in front of the broker, and gives it with the URL for a client. */
async function brokerThrough(plan: FaultPlan): Promise<{ readonly url: string; readonly route: FaultRoute }> {
  const target = new URL(brokerUrl ?? "");
  const route = await through(plan, "tcp")({ host: target.hostname, port: Number(target.port || "1883") });
  routes.push(route);
  return { url: `mqtt://127.0.0.1:${String(route.proxy.port)}`, route };
}

/** The options of a client that keeps its session and connects again after a network failure. */
function resumable(protocolVersion: 4 | 5): IClientOptions {
  const session = protocolVersion === 5 ? { properties: { sessionExpiryInterval: 300 } } : {};
  return { protocolVersion, clientId: uniqueName("c"), clean: false, reconnectPeriod: 100, ...session };
}

/** The faults that end the first three connections. The points are in the bytes that the publisher sends. */
const endings: FaultSpec = { connections: 3, perConnection: 1, kinds: { cut: 1, reset: 1 }, within: { byte: 700 }, directions: ["up"] };

/** This function moves each fault past the CONNECT and CONNACK packets, so that each connection has some messages. */
function afterConnect(plan: FaultPlan): FaultPlan {
  return { ...plan, faults: plan.faults.map((fault) => ("at" in fault && "byte" in fault.at ? { ...fault, at: { byte: fault.at.byte + 120 } } : fault)) };
}

/** This function starts a subscriber on a new topic, with no fault between it and the broker. */
async function subscriber(): Promise<{ readonly peer: Peer; readonly topic: string; texts(): string[] }> {
  const topic = uniqueName("t");
  const peer = await open({ protocolVersion: 5, clean: true, clientId: uniqueName("s") });
  await peer.client.subscribeAsync(topic, { qos: 2 });
  return { peer, topic, texts: () => peer.messages.map((message) => message.payload.toString()) };
}

/** The even messages have QoS 1, and the odd messages have QoS 2. */
const payloadOf = (index: number): string => `q${index % 2 === 0 ? "1" : "2"} message ${String(index)}`;
const qosOf = (index: number): 1 | 2 => (index % 2 === 0 ? 1 : 2);

/** This function publishes `count` messages through a plan that ends connections, and examines what the subscriber gets. */
async function lossCheck(protocolVersion: 4 | 5, seed: string): Promise<void> {
  const { topic, texts } = await subscriber();
  const { url, route } = await brokerThrough(afterConnect(faultPlan(endings, seed)));
  const publisher = await open(resumable(protocolVersion), url);
  const count = 40;
  const completed: string[] = [];
  const refused: string[] = [];
  for (let index = 0; index < count; index += 1) {
    publisher.client.publish(topic, payloadOf(index), { qos: qosOf(index) }, (error) => {
      if (error) refused.push(payloadOf(index));
      else completed.push(payloadOf(index));
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // Each publish gets an answer. A publish during the resend of the store, before the event `connect`, waits in memory. When
  // the connection closes in that time, MQTT.js gives it the error "Connection closed". The broker can have the message.
  await vi.waitFor(() => expect(completed.length + refused.length).toBe(count), wait);
  // QoS 1 is at least one time. A message with an error can arrive or not, thus the wait looks at the completed messages.
  const missing = (): string[] => completed.filter((text) => !texts().includes(text));
  await vi.waitFor(() => expect(missing(), "The client told that these messages are complete, and the subscriber does not have them.").toEqual([]), wait);
  const got = texts();
  console.info(`faults of MQTT ${String(protocolVersion)}, seed ${seed}: ${JSON.stringify(faultCounts(route.proxy))}, ${String(publisher.connacks.length)} connections, ${String(got.length)} messages of ${String(count)}, ${String(refused.length)} with an error`);
  const unsure = refused.filter((text) => got.includes(text));
  if (unsure.length > 0) console.info(`client evidence: these messages got the error "Connection closed", and the subscriber has them: ${JSON.stringify(unsure)}`);
  expect(got.filter((text) => !completed.includes(text) && !refused.includes(text))).toEqual([]);
  expect(refused.length, "Only a publish during a resend can get an error, and each connection has one resend.").toBeLessThan(count / 2);
  const twice = got.filter((text, index) => got.indexOf(text) !== index);
  expect(twice.filter((text) => text.startsWith("q2")), "These QoS 2 messages arrived more than one time.").toEqual([]);
  expect(publisher.connacks.length, "No fault ended a connection, so this check examined nothing.").toBeGreaterThan(1);
}

describe.runIf(brokerUrl !== undefined)("MQTT.js: faults and load", () => {
  describe("faults_whole", () => {
    it.each(seeds)("[MQTT-4.3.2-1] [MQTT-4.3.3-1] a split, a delay or a stall loses no message and repeats none, seed %s", async (seed) => {
      const { peer, topic, texts } = await subscriber();
      // A point in frames is a point in chunks of TCP. The first connection has more chunks than its faults.
      const { url, route } = await brokerThrough(faultPlan({ ...wholeFaults, connections: 1, perConnection: 8, within: { frame: 12 } }, seed));
      const publisher = await open({ protocolVersion: 5, clean: true, clientId: uniqueName("c") }, url);
      const count = 30;
      const done = Array.from({ length: count }, async (_, index) => publisher.client.publishAsync(topic, payloadOf(index), { qos: qosOf(index) }));
      await Promise.all(done);
      await vi.waitFor(() => expect(texts().length).toBeGreaterThanOrEqual(count), wait);
      expect([...texts()].sort()).toEqual(Array.from({ length: count }, (_, index) => payloadOf(index)).sort());
      expect(publisher.connacks).toHaveLength(1);
      expect([...publisher.errors, ...peer.errors]).toEqual([]);
      expect(Object.keys(faultCounts(route.proxy)).length, "The plan caused no fault, so this check examined nothing.").toBeGreaterThan(0);
    });
  });

  describe("faults_loss_v5", () => {
    it.each(seeds)("[MQTT-4.4.0-1] [MQTT-4.3.3-8] after failures of the connection, each completed message arrives, and a QoS 2 message arrives one time, seed %s", (seed) => lossCheck(5, seed));
  });

  describe("faults_loss_v311", () => {
    it.each(seeds)("MQTT 3.1.1: [MQTT-4.4.0-1] after failures of the connection, each completed message arrives, and a QoS 2 message arrives one time, seed %s", (seed) => lossCheck(4, seed));
  });

  describe("load_spike", () => {
    it("[MQTT-2.2.1-3] each message of a spike completes and arrives one time, with a free packet identifier", async () => {
      const { topic, texts } = await subscriber();
      const publisher = await open({ protocolVersion: 5, clean: true, clientId: uniqueName("c") });
      const plan = schedule(spike(20, 200, { before: 1_000, width: 500, after: 1_000 }), { arrivals: "poisson", seed: "mqtt spike" });
      const measure = await drive(plan, (index) => publisher.client.publishAsync(topic, payloadOf(index), { qos: qosOf(index) }), 15_000);
      await vi.waitFor(() => expect(texts().length).toBeGreaterThanOrEqual(plan.times.length), wait);
      // The client has no send quota, so its peak can be more than the Receive Maximum. client-limits.test.ts examines it.
      console.info(`load of MQTT 5.0: ${loadLine(measure)}, peak in flight ${String(peakInFlight(publisher))}`);
      expect(measure.unfinished).toBe(0);
      expect([...texts()].sort()).toEqual(plan.times.map((_, index) => payloadOf(index)).sort());
      expect(reusedIdentifiers(publisher)).toEqual([]);
      expect(publisher.connacks).toHaveLength(1);
    });
  });
});
