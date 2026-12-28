// The global setup of the browser mode. It starts the WebSocket bridge in front of the broker for the whole run.
import { bridgePort } from "./bridge-port.ts";
import { brokerOf, startBridge } from "./bridge.ts";

export default async function setup(): Promise<() => Promise<void>> {
  const url = process.env["MQTT_BROKER_URL"];
  if (url === undefined || url === "") return async () => undefined;
  const bridge = await startBridge({ broker: brokerOf(url), port: bridgePort });
  return () => bridge.close();
}
