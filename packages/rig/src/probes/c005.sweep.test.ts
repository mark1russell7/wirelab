// The sweeps of C005 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyCloseTargets } from "../targets/amplify-realtime.ts";
import { closedCallTargets } from "../targets/call-life-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C005", "amplify-close", amplifyCloseTargets);
describeSweep("C005", "closed-call", closedCallTargets);
