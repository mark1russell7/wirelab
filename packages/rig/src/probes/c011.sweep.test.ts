// The sweeps of C011 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { oldCallTargets } from "../targets/call-life-sweeps.ts";
import { oldConnectionTargets } from "../targets/life-sweeps.ts";
import { reopenedTargets } from "../targets/retry-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C011", "old-connection", oldConnectionTargets);
describeSweep("C011", "old-call", oldCallTargets);
describeSweep("C011", "reopened", reopenedTargets);
