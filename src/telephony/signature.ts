import twilio from "twilio";

export function isValidTwilioRequest(authToken: string, signature: string | undefined, url: string, params: Record<string, string>): boolean {
  if (!signature || !authToken) return false;
  return twilio.validateRequest(authToken, signature, url, params);
}

/** Twilio's exact signed URL for the WebSocket upgrade is unverified, so accept either scheme and report which matched. */
export function validateWsUpgrade(authToken: string, signature: string | undefined, baseUrl: string, path: string): { valid: boolean; variant: string | null } {
  if (!signature || !authToken) return { valid: false, variant: null };
  const host = baseUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  for (const variant of ["wss", "https"] as const) {
    if (twilio.validateRequest(authToken, signature, `${variant}://${host}${path}`, {})) return { valid: true, variant };
  }
  return { valid: false, variant: null };
}
