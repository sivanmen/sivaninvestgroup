#!/bin/sh
# JetServer (cPanel + CloudLinux + LiteSpeed) STAGING setup. Idempotent; run from the app root (~/harmony-app).
#   code      ~/harmony-app                (outside the web root)
#   private   ~/harmony-private            (keys, Config.json, assets, SQLite DB, documents; chmod 700)
#   static    ~/sivaninvestgroup.com/harmony-{application,admin,shared}/   (HTML/JS/CSS only)
#   API       /harmony-api  -> Passenger app (cloudlinux-selector, startup file app.cjs)
# Mock adapters only: nothing is sent to real clients. Refuses to configure production.
set -eu
APP="$(cd "$(dirname "$0")/../.." && pwd)"
HOME_DIR="$(dirname "$APP")"
PRIV="${PRIVATE_DIR:-$HOME_DIR/harmony-private}"
DOCROOT="${DOCROOT:-$HOME_DIR/sivaninvestgroup.com}"
PY311="${PY311:-/opt/alt/python311/bin/python3}"
NODE="${NODE_BIN:-/opt/alt/alt-nodejs24/root/usr/bin/node}"
umask 077
mkdir -p "$PRIV" && chmod 700 "$PRIV"

# 1) server-only env file: keys generated here, never printed, never in Git or the selector's env vars
if [ ! -f "$PRIV/.env" ]; then
  {
    echo "DATA_KEY=$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
    echo "APP_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    echo "HARMONY_ENV=staging"
    echo "ALLOW_MOCK_PROVIDER=1"
    echo "PUBLIC_BASE_URL=https://sivaninvestgroup.com"
    echo "PYTHON_BIN=$APP/.venv/bin/python"
    echo "LOG_LEVEL=info"
  } > "$PRIV/.env"
fi
chmod 600 "$PRIV/.env"
grep -q '^HARMONY_ENV=staging$' "$PRIV/.env" && grep -q '^ALLOW_MOCK_PROVIDER=1$' "$PRIV/.env" || { echo "setup.sh is staging-only"; exit 1; }
export HARMONY_ENV_FILE="$PRIV/.env" PRIVATE_DIR="$PRIV"

# 2) staging Config.json (mock adapters; n8n stays inactive; local scheduler)
if [ ! -f "$PRIV/Config.json" ]; then
  "$PY311" -I - "$APP/config/Config.example.json" "$PRIV/Config.json" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
c["_staging_note"] = "STAGING on JetServer: mock adapters, demo signing assets, officer role marked approved only for the demo."
c["public_base_url"] = "https://sivaninvestgroup.com"
c["dispatch_enabled"] = True          # mock adapters only: nothing leaves the server
c["scheduler"] = "local"              # n8n stays inactive for staging
c["allow_demo_assets_in_staging"] = True
c["officer"]["role_approved"] = True  # demo only
json.dump(c, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
PY
fi

# 2b) mail settings for an existing Config.json: add the allowlist keys if missing; switch the provider only when
#     HARMONY_MAIL_PROVIDER is passed to this call (mock | sendmail | resend). Also adds new settings blocks. Staging still sends only to live_allowlist.
"$PY311" -I - "$PRIV/Config.json" "${HARMONY_MAIL_PROVIDER:-}" "$APP/config/Config.example.json" <<'PY'
import json, sys
p, prov = sys.argv[1], sys.argv[2]
c = json.load(open(p)); m = c.setdefault("mail", {})
m.setdefault("sendmail_path", "/usr/sbin/sendmail")
m.setdefault("live_allowlist", ["sivanmen@gmail.com", "support@sivaninvestgroup.com"])
if prov in ("mock", "sendmail", "resend"): m["provider"] = prov
ex = json.load(open(sys.argv[3]))
for k in ("recaptcha", "analytics", "drafts"): c.setdefault(k, ex[k])
# signed copy attached to the client thank-you (owner's choice); signing date defaults to the send date
m.setdefault("attach_signed_to_client", True); m.setdefault("attachment_channel_secure", True)
sg = c.setdefault("signature", {}); sg.setdefault("signed_date_mode", "send_date")
pdc = sg.setdefault("powerdoc", {}); pdc.setdefault("send_mode", "provider"); pdc.setdefault("provider_target", "Email"); pdc.setdefault("email_notification", "None")
json.dump(c, open(p, "w"), ensure_ascii=False, indent=1)
print("mail provider:", m.get("provider"), "| allowlist:", len(m["live_allowlist"]), "addresses")
PY
chmod 600 "$PRIV/Config.json"

# 3) Python for the PDF renderer (venv outside the web root)
[ -x "$APP/.venv/bin/python" ] || "$PY311" -m venv "$APP/.venv"
"$APP/.venv/bin/python" -c "import fitz, bidi, PIL" 2>/dev/null || "$APP/.venv/bin/python" -m pip install -q --disable-pip-version-check -r "$APP/requirements.txt"
[ -f "$PRIV/assets/stamp.webp" ] || "$APP/.venv/bin/python" -I "$APP/tools/make_demo_assets.py" "$PRIV/assets"

# 4) database (SQLite in PRIVATE_DIR/db)
"$NODE" --no-warnings "$APP/scripts/migrate.ts"

# 5) optional demo issuer (values passed in the environment of this call only)
if [ -n "${DEMO_ISSUER_EMAIL:-}" ] && [ -n "${DEMO_ISSUER_PASSWORD:-}" ] && [ -n "${DEMO_ISSUER_TOTP:-}" ]; then
  NEW_USER_PASSWORD="$DEMO_ISSUER_PASSWORD" NEW_USER_TOTP_SECRET="$DEMO_ISSUER_TOTP" \
    "$NODE" --no-warnings "$APP/scripts/create-user.ts" "$DEMO_ISSUER_EMAIL" "סיוון מנחם (דמו)" issuer --can-issue
fi

# 6) static pages into their own folders under the web root (nothing else in the web root is touched)
umask 022
for pair in "harmony-application:public/harmony-application" "harmony-admin:public/harmony-admin" "harmony-shared:public/shared"; do
  dst="$DOCROOT/${pair%%:*}"; src="$APP/${pair#*:}"
  mkdir -p "$dst"
  cp -R "$src/." "$dst/"
  if [ "${pair%%:*}" = "harmony-application" ]; then cp "$APP/deploy/jetserver/static-form.htaccess" "$dst/.htaccess"; else cp "$APP/deploy/jetserver/static.htaccess" "$dst/.htaccess"; fi
  cp "$APP/deploy/jetserver/page.php" "$dst/harmony-page.php"
done
# cache-busting: the host forces a long browser cache on static files, so JS/CSS URLs carry a content hash
"$PY311" -I "$APP/deploy/jetserver/version_assets.py" "$DOCROOT"
for d in harmony-application harmony-admin harmony-shared; do
  find "$DOCROOT/$d" -type d -exec chmod 755 {} + ; find "$DOCROOT/$d" -type f -exec chmod 644 {} +
done
echo "setup ok"
