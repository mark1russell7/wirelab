/**
 * The scenarios of C007 for `mqtt`. The peer gives a Topic Alias Maximum of 2. The client publishes with the Topic Alias
 * 3, and the client refuses the alias.
 */
import { createServer, type AddressInfo, type Socket } from "node:net";
import { connect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of the publish. A local refusal settles at once. */
const LIMIT_MS = 2_000;

/** This function publishes with a Topic Alias above the maximum of the peer, with the QoS `qos`. */
async function publishOverAlias(qos: 0 | 1): Promise<EscapeOutcome> {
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
    client.publish(`c007/qos${String(qos)}`, "alias", { qos, properties: { topicAlias: 3 } }, (error) => settle(error ? `error: ${error.message}` : "no error"));
  });
  client.end(true);
  for (const socket of sockets) socket.destroy();
  server.close();
  return outcome;
}

/** The scenarios of the target `mqtt/topic-alias`. */
export const scenarios: EscapeScenarios = {
  "publish-qos0-over-alias": () => publishOverAlias(0),
  "publish-qos1-over-alias": () => publishOverAlias(1),
};
