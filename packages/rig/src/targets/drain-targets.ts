/** The targets of the probe of C004. Each target names the module of its scenarios. A worker loads the module for each case. */
import type { DrainTarget } from "./target.ts";

/** This function gives the URL of a module of scenarios in this folder. */
const moduleOf = (file: string): string => new URL(`./${file}`, import.meta.url).href;

/** The targets of the probe of C004, in order. Each target has a control that clears each timer. */
export const drainTargets: readonly DrainTarget[] = [
  {
    id: "realtime-js/timers",
    package: "@supabase/realtime-js",
    version: "2.119.2",
    module: moduleOf("drain-realtime-js.ts"),
    cases: [
      { phase: "open", timer: "request timeout", trigger: "fetch rejects", control: true, detail: "httpSend with a fetch that resolves with the status 202", scenario: "http-send-accepted" },
      { phase: "open", timer: "request timeout", trigger: "fetch rejects", detail: "httpSend with a fetch that rejects", scenario: "http-send-fetch-rejects" },
      { phase: "closing", timer: "transport timeout", trigger: "close()", detail: "disconnect() after an open socket", scenario: "disconnect-after-open" },
    ],
  },
  {
    id: "partysocket/backoff",
    package: "partysocket",
    version: "1.3.0",
    module: moduleOf("drain-partysocket.ts"),
    cases: [
      { phase: "open", timer: "reconnect backoff", trigger: "close()", control: true, detail: "close() after an open", scenario: "close-after-open" },
      { phase: "backoff", timer: "reconnect backoff", trigger: "close()", detail: "close() after the error of a refused upgrade", scenario: "close-after-refused-upgrade" },
    ],
  },
  {
    id: "sockjs-client/timers",
    package: "sockjs-client",
    version: "1.6.1",
    module: moduleOf("drain-sockjs-client.ts"),
    cases: [
      { phase: "open", timer: "transport timeout", trigger: "close()", control: true, detail: "close() after an open on the WebSocket transport", scenario: "close-after-open" },
      { phase: "connecting", timer: "transport timeout", trigger: "close()", detail: "close() while xhr-streaming connects", scenario: "close-while-transport-connects" },
    ],
  },
  {
    id: "sockjs-client/fallback",
    package: "sockjs-client",
    version: "1.6.1",
    module: moduleOf("drain-sockjs-client.ts"),
    cases: [
      { phase: "connecting", timer: "transport timeout", trigger: "transport fails", control: true, detail: "websocket fails at once, xhr-polling opens after 1.5 s", scenario: "fallback-after-websocket-fails-at-once" },
      { phase: "connecting", timer: "transport timeout", trigger: "transport fails", detail: "websocket fails after 1 s, xhr-polling opens after 1.5 s", scenario: "fallback-after-websocket-fails-late" },
    ],
  },
  {
    id: "sockjs-client/info",
    package: "sockjs-client",
    version: "1.6.1",
    module: moduleOf("drain-sockjs-client.ts"),
    cases: [
      { phase: "handshake", timer: "handshake or info timeout", trigger: "close()", control: true, detail: "close() while the request of /info is pending", scenario: "close-while-info-pending" },
      { phase: "handshake", timer: "handshake or info timeout", trigger: "close()", detail: "close() before the timer that starts the request of /info", scenario: "close-before-info-request" },
    ],
  },
  {
    id: "pusher-js/reconnect",
    package: "pusher-js",
    version: "8.6.0",
    module: moduleOf("drain-pusher-js.ts"),
    cases: [
      { phase: "open", timer: "reconnect backoff", trigger: "close()", control: true, detail: "disconnect() when the client is connected", scenario: "disconnect-when-connected" },
      { phase: "backoff", timer: "reconnect backoff", trigger: "close()", detail: "disconnect() while the client waits to reconnect after the close code 4100", scenario: "disconnect-in-backoff" },
    ],
  },
  {
    id: "stompjs/connect",
    package: "@stomp/stompjs",
    version: "7.5.0",
    module: moduleOf("drain-stompjs.ts"),
    cases: [
      { phase: "connecting", timer: "connect timeout", trigger: "close()", control: true, detail: "deactivate() before CONNECTED, with no connectionTimeout", scenario: "deactivate-no-connection-timeout" },
      { phase: "connecting", timer: "connect timeout", trigger: "close()", detail: "deactivate() before CONNECTED, with a connectionTimeout of 5 s", scenario: "deactivate-with-connection-timeout" },
    ],
  },
  {
    id: "stompjs/heartbeat",
    package: "@stomp/stompjs",
    version: "7.5.0",
    module: moduleOf("drain-stompjs.ts"),
    cases: [
      { phase: "open", timer: "heartbeat or keep-alive", trigger: "heartbeat lost", control: true, detail: "heartbeat lost, and the peer answers the close", scenario: "heartbeat-lost-peer-reads" },
      { phase: "open", timer: "heartbeat or keep-alive", trigger: "heartbeat lost", detail: "heartbeat lost, and the peer stops reading", scenario: "heartbeat-lost-peer-stops-reading" },
    ],
  },
];
