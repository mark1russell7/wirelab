// The sweeps of C032 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyRefusedTargets } from "../targets/amplify-realtime.ts";
import { wireResultTargets } from "../targets/status-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C032", "amplify-refused", amplifyRefusedTargets);
describeSweep("C032", "wire-result", wireResultTargets);
