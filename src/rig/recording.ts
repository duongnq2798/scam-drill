import twilio from "twilio";

/**
 * Starts a recording of a live call. Only the test rig uses it, on its own call leg, for the demo video: the rig is our own
 * AI parent on our own number. The product itself never records a call.
 */
export interface RigRecorder {
  /** Starts a dual-channel recording of the in-progress call; resolves with the recording SID. */
  start(callSid: string): Promise<string>;
}

/** Twilio's Recordings resource on the call (https://www.twilio.com/docs/voice/api/recording#create-a-recording-resource). */
export function twilioRecorder(accountSid: string, authToken: string): RigRecorder {
  const client = twilio(accountSid, authToken);
  return {
    async start(callSid) {
      const r = await client.calls(callSid).recordings.create({ recordingChannels: "dual" });
      return r.sid;
    },
  };
}
