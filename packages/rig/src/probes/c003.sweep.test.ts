// The sweeps of C003 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { functionCauseTargets, refusedSocketTargets } from "../targets/app-functions.ts";
import { firstCauseTargets } from "../targets/source-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C003", "function-cause", functionCauseTargets);
describeSweep("C003", "refused-socket", refusedSocketTargets);
describeSweep("C003", "first-cause", firstCauseTargets);
