// The sweeps of C033 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { emptyFailureTargets } from "../targets/status-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C033", "empty-failure", emptyFailureTargets);
