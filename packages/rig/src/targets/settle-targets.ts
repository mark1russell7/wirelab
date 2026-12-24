/** The targets of the probe of C007. Each target names the module of its scenarios. A worker loads the module for each case. */
import type { SettleTarget } from "./target.ts";

/** This function gives the URL of a module of scenarios in this folder. */
const moduleOf = (file: string): string => new URL(`./${file}`, import.meta.url).href;

/** The targets of the probe of C007, in order. Each target has a control that settles the same call. */
export const settleTargets: readonly SettleTarget[] = [
  {
    id: "realtime-js/push-buffer",
    package: "@supabase/realtime-js",
    version: "2.119.2",
    module: moduleOf("settle-realtime-js.ts"),
    cases: [
      { call: "publish", cause: "buffer overflow drops the push", phase: "connecting", control: true, detail: "the last of 101 pushes before the join", scenario: "overflow-last-push" },
      { call: "publish", cause: "buffer overflow drops the push", phase: "connecting", detail: "the first of 101 pushes before the join, which the buffer drops", scenario: "overflow-first-push" },
    ],
  },
  {
    id: "socket.io-client/volatile",
    package: "socket.io-client",
    version: "4.8.4",
    module: moduleOf("settle-socket-io.ts"),
    cases: [
      { call: "emitWithAck", cause: "volatile drop", phase: "connecting", control: true, detail: "a volatile emitWithAck with a timeout of 500 ms while the client connects", scenario: "volatile-emit-with-timeout" },
      { call: "emitWithAck", cause: "volatile drop", phase: "connecting", detail: "a volatile emitWithAck with no timeout while the client connects", scenario: "volatile-emit" },
    ],
  },
  {
    id: "mqtt/topic-alias",
    package: "mqtt",
    version: "5.17.0",
    module: moduleOf("settle-mqtt.ts"),
    cases: [
      { call: "publish", cause: "local refusal (topic alias)", phase: "open", control: true, detail: "a QoS 0 publish with a Topic Alias above the maximum", scenario: "publish-qos0-over-alias" },
      { call: "publish", cause: "local refusal (topic alias)", phase: "open", detail: "a QoS 1 publish with a Topic Alias above the maximum", scenario: "publish-qos1-over-alias" },
    ],
  },
  {
    id: "mqtt/unset-topic-alias",
    package: "mqtt",
    version: "5.17.0",
    module: moduleOf("settle-mqtt.ts"),
    cases: [
      { call: "publish", cause: "local refusal (topic alias)", phase: "open", control: true, detail: "a QoS 0 publish with an empty topic and a Topic Alias that the client did not set", scenario: "publish-qos0-unset-alias" },
      { call: "publish", cause: "local refusal (topic alias)", phase: "open", detail: "a QoS 1 publish with an empty topic and a Topic Alias that the client did not set", scenario: "publish-qos1-unset-alias" },
    ],
  },
  {
    id: "viem/subscribe",
    package: "viem",
    version: "2.58.0",
    module: moduleOf("settle-viem.ts"),
    cases: [
      { call: "subscribe", cause: "socket closes before the reply", phase: "open", control: true, detail: "an IPC subscribe that the peer cuts, on the fixed 2.58.1", scenario: "ipc-subscribe-cut-fixed" },
      { call: "subscribe", cause: "socket closes before the reply", phase: "open", detail: "an IPC subscribe that the peer cuts", scenario: "ipc-subscribe-cut" },
      { call: "unsubscribe", cause: "socket closes before the reply", phase: "after-close", control: true, detail: "a WebSocket unsubscribe while the socket is closed, on the fixed 2.58.1", scenario: "ws-unsubscribe-after-cut-fixed" },
      { call: "unsubscribe", cause: "socket closes before the reply", phase: "after-close", detail: "a WebSocket unsubscribe while the socket is closed", scenario: "ws-unsubscribe-after-cut" },
    ],
  },
  {
    id: "birpc/on-request",
    package: "birpc",
    version: "4.2.0",
    module: moduleOf("settle-birpc.ts"),
    cases: [
      { call: "invoke", cause: "a hook does not await next()", phase: "open", control: true, detail: "a call that the peer answers, through a hook that waits for next()", scenario: "hook-awaits-reply" },
      { call: "invoke", cause: "a hook does not await next()", phase: "open", detail: "a call that the peer answers, through a hook that does not wait for next()", scenario: "hook-returns-reply" },
      { call: "invoke", cause: "a hook does not await next()", phase: "open", control: true, detail: "a call that the peer does not answer, through a hook that waits for next()", scenario: "hook-awaits-silent" },
      { call: "invoke", cause: "a hook does not await next()", phase: "open", detail: "a call that the peer does not answer, through a hook that does not wait for next()", scenario: "hook-returns-silent" },
    ],
  },
  {
    id: "grpc-js/unary-messages",
    package: "@grpc/grpc-js",
    version: "1.14.7",
    module: moduleOf("settle-grpc-js.ts"),
    cases: [
      { call: "invoke", cause: "a second response message", phase: "open", control: true, detail: "a unary call that gets 1 message and the status OK", scenario: "unary-one-message" },
      { call: "invoke", cause: "a second response message", phase: "open", detail: "a unary call that gets 2 messages and the status OK", scenario: "unary-two-messages" },
    ],
  },
  {
    id: "graphql-ws/app-functions",
    package: "graphql-ws",
    version: "6.4.3",
    module: moduleOf("settle-graphql-ws.ts"),
    cases: [
      { call: "subscribe", cause: "a function of the app fails", phase: "open", control: true, detail: "a subscription whose connectionParams function rejects", scenario: "params-reject" },
      { call: "subscribe", cause: "a function of the app fails", phase: "connecting", control: true, detail: "a subscription whose url function resolves", scenario: "url-resolves" },
      { call: "subscribe", cause: "a function of the app fails", phase: "connecting", detail: "a subscription whose url function rejects", scenario: "url-rejects" },
      { call: "subscribe", cause: "a function of the app fails", phase: "connecting", detail: "a new subscription after the url function rejected one time", scenario: "url-rejects-then-resolves" },
    ],
  },
  {
    id: "connect-node/session",
    package: "@connectrpc/connect-node",
    version: "2.3.0",
    module: moduleOf("settle-connect-node.ts"),
    cases: [
      { call: "invoke", cause: "an abort of the connect before it", phase: "connecting", control: true, detail: "a request 100 ms after abort() stopped the connect of the first request", scenario: "request-after-abort" },
      { call: "invoke", cause: "an abort of the connect before it", phase: "connecting", detail: "a request in the same task after abort() stopped the connect of the first request", scenario: "request-in-task-of-abort" },
    ],
  },
];
