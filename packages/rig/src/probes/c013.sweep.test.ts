// The sweeps of C013 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { phaseCallTargets } from "../targets/reconnect-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C013", "phase-call", phaseCallTargets);
