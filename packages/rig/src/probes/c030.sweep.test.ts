// The sweeps of C030 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyLimitTargets } from "../targets/amplify-realtime.ts";
import { peerLimitTargets } from "../targets/frame-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C030", "amplify-limit", amplifyLimitTargets);
describeSweep("C030", "peer-limit", peerLimitTargets);
