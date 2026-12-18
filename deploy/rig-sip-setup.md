# The rig over SIP: setup

> **Tried on 2026-12-18 and it does not work:** Twilio refused the call to its own SIP domain with 32009 ("SIP Registered User that is not currently registered"). The domain and credential list were deleted. The rig now has a Twilio number in Israel (`$RIG_PARENT_NUMBER`), because the account can call Israel and the number needed no regulatory bundle (UK, Germany, Australia and Brazil all asked for one). Keep `RIG_SIP_URI` unset.


This Twilio account may not ring +1 numbers (error 21216), so the product cannot dial a +1 rig number (such as +1 555 010 0123). With
`RIG_SIP_URI` set, the product dials a SIP address for the rig instead: a Twilio SIP Domain whose voice URL is the rig's
`POST /rig/parent/twiml`. Nothing else about the call changes (TwiML, callbacks, AMD, time limit, spend limits).

## Read this first: Twilio may refuse this route

Twilio's page for error 32223 (https://www.twilio.com/docs/api/errors/32223) lists as a cause a SIP call placed from Twilio to
a Twilio SIP Domain rather than to an endpoint registered on it, and states: "Twilio does not allow SIP calls between Twilio SIP
Domains". A call created with the REST API to `sip:parent@scamdrill-rig.sip.twilio.com` is such a call, so expect it
to fail with 32223 (or a similar SIP error). Only one test call settles it: a refused call never connects and costs nothing.
The code is ready either way, and is useful for any SIP address Twilio will dial (one outside Twilio, for example).

If Twilio refuses it, the options are in the last section.

## What the SIP Domain needs

- A domain name ending in `sip.twilio.com`, a `VoiceUrl` and `VoiceMethod`.
- At least one authentication method for calls, or Twilio blocks every request to it (the SIP Domain resource page,
  https://www.twilio.com/docs/voice/sip/api/sip-domain-resource): an IP Access Control List or a Credential List, mapped under
  the domain's `Auth/Calls`.
- Use a **credential list**. An IP Access Control List takes full IP addresses only, no ranges or wildcards, and a call that
  Twilio itself originates comes from Twilio's own signalling addresses, which are many and can change. The product sends the
  credentials with each call (`SipAuthUsername` and `SipAuthPassword` on the Calls API, from `RIG_SIP_USERNAME` and
  `RIG_SIP_PASSWORD`).
- The password must be at least 12 characters with an upper-case letter, a lower-case letter and a digit. Twilio stores only a
  hash: it cannot be read back, so keep it in the server's `.env` only.
- No SIP registration is needed (nothing registers to the domain).

## Commands

Replace the placeholders. Never put the token or the password in a file you commit.

```sh
SID='<TWILIO_ACCOUNT_SID>'
TOKEN='<TWILIO_AUTH_TOKEN>'
API="https://api.twilio.com/2010-04-01/Accounts/$SID"
RIG_USER='scamdrill-rig'
RIG_PASS='<a new password: 12+ chars, upper, lower, digit>'

# 1. A credential list with one credential (returns the list's sid, CL...).
curl -sS -X POST "$API/SIP/CredentialLists.json" -u "$SID:$TOKEN" \
  --data-urlencode "FriendlyName=scamdrill-rig"
CL='<CL... from step 1>'
curl -sS -X POST "$API/SIP/CredentialLists/$CL/Credentials.json" -u "$SID:$TOKEN" \
  --data-urlencode "Username=$RIG_USER" --data-urlencode "Password=$RIG_PASS"

# 2. The SIP Domain, its voice URL the rig's TwiML route (returns the domain's sid, SD...).
curl -sS -X POST "$API/SIP/Domains.json" -u "$SID:$TOKEN" \
  --data-urlencode "DomainName=scamdrill-rig.sip.twilio.com" \
  --data-urlencode "FriendlyName=Scam Drill rig" \
  --data-urlencode "VoiceUrl=https://scamdrill.77-216-230-5.sslip.io/rig/parent/twiml" \
  --data-urlencode "VoiceMethod=POST" \
  --data-urlencode "SipRegistration=false"
SD='<SD... from step 2>'

# 3. Map the credential list to the domain's calls (the authentication Twilio requires).
curl -sS -X POST "$API/SIP/Domains/$SD/Auth/Calls/CredentialListMappings.json" -u "$SID:$TOKEN" \
  --data-urlencode "CredentialListSid=$CL"

# Check: the domain and its mapping.
curl -sS "$API/SIP/Domains/$SD.json" -u "$SID:$TOKEN"
curl -sS "$API/SIP/Domains/$SD/Auth/Calls/CredentialListMappings.json" -u "$SID:$TOKEN"
```

If `scamdrill-rig` is taken (domain names are global), pick another name and use it in `RIG_SIP_URI` too.

## Server settings

In `/srv/scamdrill/.env`, next to `RIG_PARENT_NUMBER=+15550100123` (an example +1 rig number):

```sh
RIG_SIP_URI=sip:parent@scamdrill-rig.sip.twilio.com
RIG_SIP_USERNAME=scamdrill-rig
RIG_SIP_PASSWORD=<the password from step 1>
```

Then recreate the container (deploy/RUNBOOK.md). Only an enrolled number equal to `RIG_PARENT_NUMBER` is dialed over SIP; every
other number is dialed as before. The rig answers `POST /rig/parent/twiml` only when the request is signed by Twilio, `To` is the
rig's SIP address (same user and host; port and parameters ignored) or its number, and `From` is the product's number, either as
the number or as a `sip:` address whose user is the number. Anything else is rejected unanswered.

## The test call

Run one drill against the rig as in the README ("One drill against the rig"): the rig's enrollment uses
`RIG_PARENT_NUMBER`, and the dialer swaps in the SIP address. In `docker logs scamdrill-app` look for "dialing the rig over SIP",
then either the rig's "rig parent answering" (it works) or "twilio call create failed" with a code (`twilio_32223` or another;
the Call's page in the Twilio console names the SIP response). The spend guard prices the SIP leg at the US per-minute rate,
which is more than Twilio charges for SIP, so the budget is never under-counted.

## If Twilio refuses it

- Application Connect (`<Dial><Application>`) reaches a TwiML App without a phone number, but only from TwiML inside a call
  that already exists: the Calls API `To` takes a phone number, a SIP address or a client identifier, so the product's
  `calls.create` cannot start one.
- A SIP endpoint *registered* to the domain can be called (error 32223's own remedy), but the call then goes to that endpoint,
  not to the voice URL: the AI parent would have to run inside a SIP client on the VPS. A large change.
- A rig number outside +1 would be dialed like Vietnamese numbers are today (those calls work). It needs the owner's choice of
  country and possibly a regulatory bundle, then `RIG_PARENT_NUMBER` set to it and the rig's voice URL on it.
- Judges no longer need outbound calls at all: they call in (README, "Judges call in").

## Remove it

```sh
curl -sS -X DELETE "$API/SIP/Domains/$SD/Auth/Calls/CredentialListMappings/$CL.json" -u "$SID:$TOKEN"
curl -sS -X DELETE "$API/SIP/Domains/$SD.json" -u "$SID:$TOKEN"
curl -sS -X DELETE "$API/SIP/CredentialLists/$CL.json" -u "$SID:$TOKEN"
```

and remove the three `RIG_SIP_*` lines from `.env`.
