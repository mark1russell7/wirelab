/** Each lifecycle target of the rig. The probe of C013 gets this list, and it starts each cell of each target. */
import { engineIoLifecycleTarget } from "./lifecycle-engine-io.ts";
import { realtimeLifecycleTarget } from "./lifecycle-realtime-js.ts";
import { partysocketLifecycleTarget } from "./partysocket.ts";
import { socketIoNamespaceTarget } from "./socket-io.ts";
import type { LifecycleTarget } from "./target.ts";

/** Each lifecycle target of the rig. */
export const lifecycleTargets: readonly LifecycleTarget[] = [
  partysocketLifecycleTarget,
  socketIoNamespaceTarget,
  engineIoLifecycleTarget,
  realtimeLifecycleTarget,
];
