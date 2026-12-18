# Scam Drill on the owner's VPS

Scam Drill runs at https://scamdrill.77-216-230-5.sslip.io on the owner's VPS (`ssh my-vps`, an alias in ~/.ssh/config).

- Everything lives in `/srv/scamdrill`, as its own compose project named `scamdrill` with one container, `scamdrill-app`, and one volume, `scamdrill_data`. The database is `/data/scamdrill.db` inside that volume.
- The VPS also runs Covered and other projects. Never touch their containers, volumes or networks.
- The one shared piece is Covered's Caddy (`covered-caddy`, which holds ports 80 and 443). `/srv/covered/Caddyfile` has a site block for `scamdrill.77-216-230-5.sslip.io` that proxies to `scamdrill-app:8080`. `scamdrill-app` joins Covered's network `covered_default` for that. `TRUST_PROXY` is that network's subnet, `172.19.0.0/16`. If the network is ever recreated with another subnet, update `TRUST_PROXY`.
- The compose service is named `scamdrill`, never `app`: Covered's service is `app` on the same network, and a shared name made Docker's DNS split Covered's traffic between the two (2026-12-17). The Caddyfile is a single-file bind mount, so edit it in place, or run `docker restart covered-caddy` after replacing it.
- Secrets live in `/srv/scamdrill/.env` (mode 600), never in this repo. That file sets: `TELEPHONY=twilio`, the Twilio keys, `TWILIO_PHONE_NUMBER` (the project's own number, +1 540 426 0445), `ANTHROPIC_API_KEY`, `SESSION_SECRET`, `ACCESS_CODE` and `OWNER_SECRET`.
- The Twilio number's voice webhook is `https://scamdrill.77-216-230-5.sslip.io/twiml/inbound`. It serves both the parent line
  and the judge call-in (README, "Judges call in"); the call-in is on whenever `ACCESS_CODE` is set.
- Money limits are enforced in code: `TWILIO_BUDGET_USD=12` for the project's lifetime, and `DAILY_SPEND_CEILING_USD=3` a day.

## Deploy a new version

Push the commit first. Then, from the repo:

```sh
ssh my-vps 'rm -rf /srv/scamdrill/src && mkdir -p /srv/scamdrill/src'
git archive --format=tar origin/main | ssh my-vps 'tar -x -C /srv/scamdrill/src'
```

Next:
1. Set the short SHA in `deploy/compose.yml`, in both `GIT_SHA` and `image`.
2. Copy `deploy/compose.yml` to `/srv/scamdrill/compose.yml`.
3. On the VPS, run:

```sh
cd /srv/scamdrill/src && docker build --build-arg GIT_SHA=<sha> -t scamdrill:<sha> . > ../build-<sha>.log 2>&1
cd /srv/scamdrill && docker compose up -d --no-build --force-recreate scamdrill
```

The VPS is busy, so a build takes 15–25 minutes. A restart drops a call in progress, so deploy when no drill is running.

## Check

```sh
curl -s https://scamdrill.77-216-230-5.sslip.io/healthz        # {"ok":true}
curl -s https://77-216-230-5.sslip.io/healthz                  # Covered still {"ok":true}
ssh my-vps 'docker logs --tail 50 scamdrill-app'
```

To read the database without writing to it:

```sh
ssh my-vps 'docker exec scamdrill-app node -e "const {DatabaseSync}=require(\"node:sqlite\");const d=new DatabaseSync(\"/data/scamdrill.db\",{readOnly:true});console.log(d.prepare(\"select count(*) n from enrollments\").get())"'
```

## Stop, roll back, remove

- Stop: `cd /srv/scamdrill && docker compose stop scamdrill`.
- Roll back: set `image` in `/srv/scamdrill/compose.yml` to the previous `scamdrill:<sha>`, then run `docker compose up -d --no-build --force-recreate scamdrill`.
- Remove everything: `docker compose down -v` in `/srv/scamdrill`, then delete the site block from `/srv/covered/Caddyfile` and run `docker exec covered-caddy caddy reload --config /etc/caddy/Caddyfile`. `down -v` deletes the database.
