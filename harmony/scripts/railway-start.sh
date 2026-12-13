#!/bin/sh
# Railway STAGING entrypoint: prepares PRIVATE_DIR (volume), runs migrations, seeds demo users, starts the server.
# Refuses to run unless ALLOW_MOCK_PROVIDER=1 and NODE_ENV is not production (this script is for staging only).
set -eu
[ "${ALLOW_MOCK_PROVIDER:-0}" = "1" ] && [ "${NODE_ENV:-}" != "production" ] || { echo "railway-start.sh is staging-only"; exit 1; }
mkdir -p "$PRIVATE_DIR" && chmod 700 "$PRIVATE_DIR"
# Keys: generated once on the private volume (never in Git, logs or service variables) unless supplied.
KEYS="$PRIVATE_DIR/.keys.env"
if [ ! -f "$KEYS" ]; then
  ( umask 077; { echo "DATA_KEY=$(head -c 32 /dev/urandom | base64 | tr -d '\n')"; echo "APP_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"; } > "$KEYS" )
fi
[ -n "${DATA_KEY:-}" ] || export DATA_KEY="$(sed -n 's/^DATA_KEY=//p' "$KEYS")"
[ -n "${APP_SECRET:-}" ] || export APP_SECRET="$(sed -n 's/^APP_SECRET=//p' "$KEYS")"
if [ ! -f "$PRIVATE_DIR/Config.json" ]; then
  python3 -I - "$PRIVATE_DIR/Config.json" <<'PY'
import json, os, sys
c = json.load(open("config/Config.example.json"))
c["_staging_note"] = "STAGING: mock adapters, demo signing assets, officer role marked approved only for the demo."
c["public_base_url"] = os.environ.get("PUBLIC_BASE_URL", c["public_base_url"])
c["dispatch_enabled"] = True          # mock adapters only: nothing leaves the server
c["scheduler"] = "local"              # n8n stays inactive for staging
c["allow_demo_assets_in_staging"] = True
c["officer"]["role_approved"] = True  # demo only
json.dump(c, open(sys.argv[1], "w"), ensure_ascii=False, indent=1)
PY
fi
[ -f "$PRIVATE_DIR/assets/stamp.webp" ] || python3 -I tools/make_demo_assets.py "$PRIVATE_DIR/assets"
node scripts/migrate.ts
if [ -n "${DEMO_ISSUER_EMAIL:-}" ] && [ -n "${DEMO_ISSUER_PASSWORD:-}" ] && [ -n "${DEMO_ISSUER_TOTP:-}" ]; then
  NEW_USER_PASSWORD="$DEMO_ISSUER_PASSWORD" NEW_USER_TOTP_SECRET="$DEMO_ISSUER_TOTP" \
    node scripts/create-user.ts "$DEMO_ISSUER_EMAIL" "סיוון מנחם (דמו)" issuer --can-issue
fi
exec node src/server.ts
