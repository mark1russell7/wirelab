// The sweeps of C012 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyLiveTargets } from "../targets/amplify-realtime.ts";
import { carriedOperationTargets } from "../targets/reconnect-sweeps.ts";
import { queuedRequestTargets } from "../targets/retry-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C012", "amplify-live", amplifyLiveTargets);
describeSweep("C012", "carried-operation", carriedOperationTargets);
describeSweep("C012", "queued-request", queuedRequestTargets);
