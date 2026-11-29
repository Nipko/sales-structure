#!/usr/bin/env bash
# Adds the internal secrets an existing Mac .env may lack, without touching
# any variable that already has a value. Prints names only, never values.
# VAPID keys are generated with web-push inside the built API image, so run
# this after `dc.sh build api`, and rebuild the dashboard afterwards (the
# public VAPID key is baked into its bundle).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../../.." && pwd)"
ENV_FILE="$ROOT/.env"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE; run generate-env.sh first." >&2; exit 1; }

has_value() { grep -qE "^$1=.+" "$ENV_FILE"; }
set_var() {
  if grep -qE "^$1=" "$ENV_FILE"; then
    sed -i '' "s|^$1=.*$|$1=$2|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  fi
  echo "set $1"
}
hex() { openssl rand -hex "$1"; }

for v in TENANT_SECRET_KEY TENANT_PAYMENT_CREDENTIAL_KEY EMAIL_INBOUND_WEBHOOK_SECRET; do
  has_value "$v" || set_var "$v" "$(hex 32)"
done
for v in TENANT_SECRET_KEY_ID TENANT_PAYMENT_CREDENTIAL_KEY_ID; do
  has_value "$v" || set_var "$v" primary
done

if ! has_value VAPID_PUBLIC_KEY || ! has_value VAPID_PRIVATE_KEY; then
  KEYS="$("$DIR/dc.sh" run --rm --no-deps -T api node -e \
    "const k=require('web-push').generateVAPIDKeys();console.log(k.publicKey+' '+k.privateKey)")"
  set_var VAPID_PUBLIC_KEY "${KEYS%% *}"
  set_var VAPID_PRIVATE_KEY "${KEYS##* }"
fi
chmod 600 "$ENV_FILE"
