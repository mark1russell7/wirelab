/** Each lifecycle target of the rig. The probe of C013 gets this list, and it starts each cell of each target. */
import { connectNodeLifecycleTarget } from "./lifecycle-connect-node.ts";
import { engineIoLifecycleTarget } from "./lifecycle-engine-io.ts";
import { amplifyFixedLifecycleTarget, amplifyLifecycleTarget, amplifyReleaseLifecycleTarget, sockjsLifecycleTarget } from "./lifecycle-isolated.ts";
import { realtimeLifecycleTarget } from "./lifecycle-realtime-js.ts";
import { tusLifecycleTarget, tusNextLifecycleTarget } from "./lifecycle-tus-js-client.ts";
import { partysocketLifecycleTarget } from "./partysocket.ts";
import { socketIoNamespaceTarget } from "./socket-io.ts";
import type { LifecycleTarget } from "./target.ts";

/** Each lifecycle target of the rig. */
export const lifecycleTargets: readonly LifecycleTarget[] = [
  partysocketLifecycleTarget,
  socketIoNamespaceTarget,
  engineIoLifecycleTarget,
  realtimeLifecycleTarget,
  sockjsLifecycleTarget,
  tusLifecycleTarget,
  tusNextLifecycleTarget,
  amplifyLifecycleTarget,
  amplifyFixedLifecycleTarget,
  amplifyReleaseLifecycleTarget,
  connectNodeLifecycleTarget,
];

/**
 * The lifecycle targets with a peer in the test process on the route: the targets of the rungs `container` and `kind`.
 * The targets of `sockjs-client`, `tus-js-client`, `aws-amplify` and `@connectrpc/connect-node` stay at the rung `process`. Their peers are not on
 * the route yet.
 */
export const routedLifecycleTargets: readonly LifecycleTarget[] = [partysocketLifecycleTarget, socketIoNamespaceTarget, engineIoLifecycleTarget, realtimeLifecycleTarget];
