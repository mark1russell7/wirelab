// The sweeps of C007 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyCutTargets } from "../targets/amplify-realtime.ts";
import { cutSessionTargets } from "../targets/life-sweeps.ts";
import { endedSourceTargets } from "../targets/source-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C007", "cut-session", cutSessionTargets);
describeSweep("C007", "amplify-cut", amplifyCutTargets);
describeSweep("C007", "ended-source", endedSourceTargets);
