// The sweeps of C017 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { codecCutTargets } from "../targets/codec-sweeps.ts";
import { cutFrameTargets } from "../targets/frame-sweeps.ts";
import { cutReplyTargets } from "../targets/source-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C017", "codec-cut", codecCutTargets);
describeSweep("C017", "cut-frame", cutFrameTargets);
describeSweep("C017", "cut-reply", cutReplyTargets);
