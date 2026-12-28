/**
 * The scenarios of C007 for `mqtt`. The peer gives a Topic Alias Maximum of 2. The client refuses
 * the Topic Alias 3, because it is above the maximum. The Topic Alias 1 with an empty topic has no topic from an earlier
 * publish. The client refuses it at QoS 1, and sends it at QoS 0.
 */
import { createServer, type AddressInfo, type Socket } from "node:net";
import { connect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of the publish. A local refusal settles at once. */
const LIMIT_MS = 2_000;

/** This function publishes to `topic` with the Topic Alias `topicAlias` and the QoS `qos`. */
async function publishWithAlias(topic: string, topicAlias: number, qos: 0 | 1): Promise<EscapeOutcome> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const parser = mqttPacket.parser({ protocolVersion: 5 });
    parser.on("packet", (packet) => {
      if (packet.cmd !== "connect") return;
      socket.write(mqttPacket.generate({ cmd: "connack", sessionPresent: false, reasonCode: 0, properties: { topicAliasMaximum: 2 } }, { protocolVersion: 5 }));
    });
    socket.on("data", (data: Buffer) => parser.parse(data));
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const client = connect(`mqtt://127.0.0.1:${String(port)}`, { protocolVersion: 5, reconnectPeriod: 0 });
  await new Promise<void>((resolve) => client.once("connect", () => resolve()));
  const outcome = await settleWithin(LIMIT_MS, (settle) => {
    client.publish(topic, "alias", { qos, properties: { topicAlias } }, (error) => settle(error ? `error: ${error.message}` : "no error"));
  });
  client.end(true);
  for (const socket of sockets) socket.destroy();
  server.close();
  return outcome;
}

/** The scenarios of the targets `mqtt/topic-alias` and `mqtt/unset-topic-alias`. */
export const scenarios: EscapeScenarios = {
  "publish-qos0-over-alias": () => publishWithAlias("c007/qos0", 3, 0),
  "publish-qos1-over-alias": () => publishWithAlias("c007/qos1", 3, 1),
  "publish-qos0-unset-alias": () => publishWithAlias("", 1, 0),
  "publish-qos1-unset-alias": () => publishWithAlias("", 1, 1),
};
