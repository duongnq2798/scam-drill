/*
 * The rig over SIP (2026-12-18): this Twilio account may not ring +1 numbers (error 21216), so the product can reach the rig
 * through a SIP address instead of its +1 number (RIG_SIP_URI; deploy/rig-sip-setup.md). Only the rig's own enrolled number is
 * ever swapped for it.
 */

/** A SIP address as written in config or by Twilio: `sip:user@host`, optionally `<...>`, a port, `;params` or `?headers`. */
export const SIP_URI = /^sips?:[^@\s;?]+@[^\s@;?]+(?:[;?]\S*)?$/i;

export interface SipParts {
  user: string;
  host: string;
}

/** The user and host of a SIP address (host lower-cased, port and parameters left out); null for anything else. */
export function sipParts(value: string | null | undefined): SipParts | null {
  const v = (value ?? "").trim().replace(/^<(.*)>$/, "$1");
  const m = /^sips?:([^@;?]+)@([^;?:>]+)(?::\d+)?(?:[;?].*)?$/i.exec(v);
  if (!m) return null;
  let user = m[1] as string;
  try {
    user = decodeURIComponent(user);
  } catch {
    // keep it as written
  }
  return { user, host: (m[2] as string).toLowerCase() };
}

/** Two SIP addresses name the same endpoint: the same user and the same host. */
export function sameSipAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = sipParts(a);
  const pb = sipParts(b);
  return pa !== null && pb !== null && pa.user === pb.user && pa.host === pb.host;
}

/**
 * The caller is this E.164 number: either the number itself (a PSTN leg) or a SIP address whose user part is the number, with or
 * without its plus (how Twilio presents the caller on a call to a SIP domain).
 */
export function callerIsNumber(from: string | null | undefined, e164: string): boolean {
  if (!e164) return false;
  const v = (from ?? "").trim();
  if (v === e164) return true;
  const user = sipParts(v)?.user;
  return user === e164 || user === e164.replace(/^\+/, "");
}

/** Where the product dials the rig instead of its number, and how it authenticates to the SIP domain. */
export interface RigSipRoute {
  /** RIG_PARENT_NUMBER: only an enrolled number equal to it is swapped. */
  number: string;
  uri: string;
  username?: string;
  password?: string;
}

/** The rig's SIP route from config, or null when RIG_SIP_URI (or the rig) is not set. */
export function rigSipRoute(c: { RIG_PARENT_NUMBER?: string; RIG_SIP_URI?: string; RIG_SIP_USERNAME?: string; RIG_SIP_PASSWORD?: string }): RigSipRoute | null {
  if (!c.RIG_PARENT_NUMBER || !c.RIG_SIP_URI) return null;
  return {
    number: c.RIG_PARENT_NUMBER, uri: c.RIG_SIP_URI,
    ...(c.RIG_SIP_USERNAME && c.RIG_SIP_PASSWORD ? { username: c.RIG_SIP_USERNAME, password: c.RIG_SIP_PASSWORD } : {}),
  };
}
