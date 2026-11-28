/** Each lifecycle target of the rig. The probe of C013 gets this list, and it starts each cell of each target. */
import { partysocketLifecycleTarget } from "./partysocket.ts";
import { socketIoNamespaceTarget } from "./socket-io.ts";
import type { LifecycleTarget } from "./target.ts";

/** Each lifecycle target of the rig. */
export const lifecycleTargets: readonly LifecycleTarget[] = [partysocketLifecycleTarget, socketIoNamespaceTarget];
