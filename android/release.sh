#!/usr/bin/env bash
# bash android/release.sh 1 'Release notes' [--publish]
# Settings: android/release.env (gitignored; copy android/release.env.example). Publishing also uses
# deploy/deploy.env (same host and directory as the web deploy).
set -euo pipefail
cd "$(dirname "$0")/.."
code=${1:?versionCode required}
notes=${2:?notes required}
[[ $code =~ ^[1-9][0-9]{0,8}$ && ${#notes} -le 180 ]]
[[ -f android/release.env ]] || { echo "android/release.env missing: copy android/release.env.example and fill it in" >&2; exit 1; }
source android/release.env
: "${APP_ID:?set APP_ID}" "${APP_HOST:?set APP_HOST}" "${SIGNING_DIR:?set SIGNING_DIR}"
[[ -f android/assetlinks.json ]] || { echo "android/assetlinks.json missing: copy android/assetlinks.example.json and fill it in" >&2; exit 1; }
export ANDROID_HOME=${ANDROID_HOME:?set ANDROID_HOME}
tools=$ANDROID_HOME/build-tools/${BUILD_TOOLS:-35.0.0}
gradle=${GRADLE:-gradle}
key=$SIGNING_DIR
out=android/build/distribution
name=Hermes-$code.apk
exec 9>"$key/release.lock"
flock -n 9
"$gradle" -p android -Pcode="$code" -PappId="$APP_ID" -PappHost="$APP_HOST" testReleaseUnitTest assembleRelease
mkdir -p "$out"
unsigned=(android/build/outputs/apk/release/*-unsigned.apk)
[[ ${#unsigned[@]} == 1 ]]
"$tools/apksigner" sign --ks "$key/release.p12" --ks-pass "file:$key/password" --out "$out/$name" "${unsigned[0]}"
cert=$("$tools/apksigner" verify --verbose --print-certs "$out/$name")
pin=$(jq -r '.[0].target.sha256_cert_fingerprints[0]' android/assetlinks.json | tr -d ':' | tr A-F a-f)
[[ $cert == *"certificate SHA-256 digest: $pin"* ]]
[[ $(jq -r '.[0].target.package_name' android/assetlinks.json) == "$APP_ID" ]]
badging=$("$tools/aapt" dump badging "$out/$name")
[[ $badging == *"package: name='$APP_ID' versionCode='$code'"* ]]
hash=$(sha256sum "$out/$name" | cut -d' ' -f1)
jq -n --argjson code "$code" --arg notes "$notes" --arg sha256 "$hash" '{code:$code,notes:$notes,sha256:$sha256}' > "$out/latest.json"
printf 'Verified %s %s\n' "$name" "$hash"
[[ ${3:-} == --publish ]] || exit 0
[[ -f deploy/deploy.env ]] || { echo "deploy/deploy.env missing" >&2; exit 1; }
source deploy/deploy.env
: "${DEPLOY_SSH:?set DEPLOY_SSH in deploy/deploy.env}" "${DEPLOY_DIR:?set DEPLOY_DIR in deploy/deploy.env}"
root=$DEPLOY_DIR/html/android
old=$(ssh "$DEPLOY_SSH" "if test -f $root/latest.json; then cat $root/latest.json; else printf '{\"code\":0}'; fi" | jq -er .code)
[[ $old =~ ^[0-9]+$ && $code -gt $old ]]
bash deploy/deploy.sh
ssh "$DEPLOY_SSH" "mkdir -p $root"
rsync -a --chmod=F644 "$out/$name" "$DEPLOY_SSH:$root/"
served() { ssh "$DEPLOY_SSH" "docker exec hermes-mobile wget -qO- http://127.0.0.1/m/android/$1"; }
served "$name" | cmp - "$out/$name"
rsync -a --chmod=F644 "$out/latest.json" "$DEPLOY_SSH:$root/"
served latest.json | cmp - "$out/latest.json"
printf 'Published and verified: https://%s/m/android/%s\n' "$APP_HOST" "$name"
