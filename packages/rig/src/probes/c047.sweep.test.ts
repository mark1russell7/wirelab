// The sweeps of C047 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { fallbackTargets } from "../targets/fallback-sweeps.ts";
import { callPathTargets } from "../targets/path-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C047", "call-path", callPathTargets);
describeSweep("C047", "fallback", fallbackTargets);
