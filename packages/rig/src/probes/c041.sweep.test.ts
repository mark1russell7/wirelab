// The sweeps of C041 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { mergedHeaderTargets } from "../targets/header-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C041", "merged-header", mergedHeaderTargets);
