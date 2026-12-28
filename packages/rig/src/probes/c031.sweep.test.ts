// The sweeps of C031 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { shuffledReplyTargets } from "../targets/echo-sweeps.ts";
import { channelReplyTargets } from "../targets/form-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C031", "shuffled-reply", shuffledReplyTargets);
describeSweep("C031", "channel-reply", channelReplyTargets);
