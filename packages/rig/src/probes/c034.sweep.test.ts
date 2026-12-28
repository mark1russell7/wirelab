// The sweeps of C034 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { wireStatusTargets } from "../targets/status-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C034", "wire-status", wireStatusTargets);
