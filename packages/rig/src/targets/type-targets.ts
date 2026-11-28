/** Each type target of the rig. The probe of C054 gets this list, and it checks each case of each target. */
import { engineIoTypesTarget } from "./engine-io-client.ts";
import { partysocketTypesTarget } from "./partysocket.ts";
import { pusherTypesTarget } from "./pusher-js.ts";
import { socketIoTypesTarget } from "./socket-io.ts";
import type { TypeTarget } from "./target.ts";

/** Each type target of the rig. */
export const typeTargets: readonly TypeTarget[] = [partysocketTypesTarget, pusherTypesTarget, engineIoTypesTarget, socketIoTypesTarget];
