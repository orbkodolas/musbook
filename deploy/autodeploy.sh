#!/bin/bash
# Musbook autodeploy (Vercel-minta, saját VPS-en).
#
# A musbook-autodeploy.timer 2 percenként futtatja. Ha a GitHub
# `production` ágán új commit van:
#   1. letölti a kódot egy új release könyvtárba,
#   2. ott buildel és lefuttatja a teszteket (az éles példány közben
#      változatlanul szolgál ki, nincs leállás),
#   3. elindítja az új verziót a másik porton (8790 <-> 8791),
#   4. health-ellenőrzés után a Caddy upstreamjét átkapcsolja rá
#      (graceful reload, a nyitott kérések nem szakadnak meg),
#   5. a régi példányt leállítja.
# Bármelyik lépés hibájánál a régi verzió marad élesben, és ugyanazt
# a hibás commitot nem próbálja újra végtelenül.
#
# Élesítés = push a `production` ágra. Visszaállítás = a korábbi
# commit pusholása a `production` ágra (vagy kézzel: az
# /etc/musbook/active-port és a Caddy upstream visszaírása).
set -euo pipefail

REPO="${MUSBOOK_DEPLOY_REPO:-orbkodolas/musbook}"
BRANCH="${MUSBOOK_DEPLOY_BRANCH:-production}"
STATE=/var/lib/musbook-autodeploy
RELEASES=/opt/musbook-releases
SLOTS=/opt/musbook-slots
ENV_FILE=/etc/musbook/musbook.env
UPSTREAM=/etc/caddy/musbook-upstream.caddy
ACTIVE_PORT_FILE=/etc/musbook/active-port

mkdir -p "$STATE" "$RELEASES" "$SLOTS" "$STATE/home"
exec 9>"$STATE/lock"
flock -n 9 || { echo "autodeploy: már fut egy példány, kilépek"; exit 0; }

# --- Van-e új commit? (ETag: változatlan ág 304, nem fogyaszt kvótát)
etag_args=()
[ -f "$STATE/etag" ] && etag_args=(-H "If-None-Match: $(cat "$STATE/etag")")
http_code=$(curl -sS -o "$STATE/commit.json" -D "$STATE/headers" -w '%{http_code}' \
  -H 'Accept: application/vnd.github+json' "${etag_args[@]}" \
  "https://api.github.com/repos/$REPO/commits/$BRANCH" || echo 000)
if [ "$http_code" = "304" ]; then exit 0; fi
if [ "$http_code" != "200" ]; then
  echo "autodeploy: GitHub lekérdezés hibázott (HTTP $http_code), régi verzió marad"
  exit 0
fi
grep -i '^etag:' "$STATE/headers" | tr -d '\r' | cut -d' ' -f2- > "$STATE/etag" || true
sha=$(grep -m1 '"sha"' "$STATE/commit.json" | sed -E 's/.*"sha": *"([0-9a-f]{40})".*/\1/')
[ -n "$sha" ] || { echo "autodeploy: nem olvasható commit SHA"; exit 1; }

# Biztonsági kapu: csak a tulajdonos GitHub-fiókjának commitja
# élesedhet. Nyilvános repónál az olvasás szabad, de aki a
# production ágra pusholni tud, az kódot futtatna a VPS-en, ezért
# az ágat GitHubon is védeni kell (csak tulajdonos pusholhat,
# force-push tiltva), ez itt a második zár.
author=$(python3 -c "import json;print(json.load(open('$STATE/commit.json')).get('author',{}).get('login',''))" 2>/dev/null || echo '')
if [ "$author" != "orbkodolas" ]; then
  echo "autodeploy: $sha szerzője nem orbkodolas ($author), nem élesítem"
  exit 0
fi

current=$(cat "$STATE/current-sha" 2>/dev/null || echo none)
failed=$(cat "$STATE/failed-sha" 2>/dev/null || echo none)
[ "$sha" = "$current" ] && exit 0
if [ "$sha" = "$failed" ]; then
  echo "autodeploy: $sha korábban hibázott, nem próbálom újra"
  exit 0
fi
echo "autodeploy: új commit $sha (eddig: $current), build indul"

fail() {
  echo "autodeploy: HIBA $sha-nál: $1 — a régi verzió marad élesben"
  echo "$sha" > "$STATE/failed-sha"
  exit 1
}

# --- Letöltés és build külön release könyvtárban
release="$RELEASES/$sha"
rm -rf "$release.tmp" "$release"
mkdir -p "$release.tmp"
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$sha" \
  | tar -xz -C "$release.tmp" --strip-components=1 || fail "letöltés"
mv "$release.tmp" "$release"
chown -R musbook:musbook "$release"

# A Google kliens azonosító beleég a frontend buildbe.
google_id=$(grep -E '^(VITE_GOOGLE_CLIENT_ID|GOOGLE_CLIENT_ID)=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"' \r' || true)
[ -n "$google_id" ] || fail "nincs GOOGLE_CLIENT_ID az env fájlban"

run_as_musbook() {
  sudo -u musbook env HOME="$STATE/home" PATH="$PATH" "$@"
}
cd "$release"
run_as_musbook npm ci --no-audit --no-fund >"$STATE/build-$sha.log" 2>&1 || fail "npm ci (napló: $STATE/build-$sha.log)"
run_as_musbook env VITE_GOOGLE_CLIENT_ID="$google_id" npm run build >>"$STATE/build-$sha.log" 2>&1 || fail "build (napló: $STATE/build-$sha.log)"
run_as_musbook npm test >>"$STATE/build-$sha.log" 2>&1 || fail "tesztek (napló: $STATE/build-$sha.log)"
echo "autodeploy: build és tesztek rendben"

# --- Új példány a másik porton
active_port=$(cat "$ACTIVE_PORT_FILE" 2>/dev/null || echo 8790)
if [ "$active_port" = "8790" ]; then new_port=8791; else new_port=8790; fi
ln -sfn "$release" "$SLOTS/$new_port"
systemctl restart "musbook@$new_port"

healthy=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$new_port/api/health" 2>/dev/null | grep -q '"ok":true'; then
    healthy=1; break
  fi
  sleep 1
done
if [ "$healthy" != "1" ]; then
  systemctl stop "musbook@$new_port" || true
  fail "az új példány nem lett egészséges a $new_port porton"
fi
curl -fsS "http://127.0.0.1:$new_port/" -o /dev/null || { systemctl stop "musbook@$new_port" || true; fail "főoldal nem válaszol az új példányon"; }

# --- Átkapcsolás: Caddy upstream + graceful reload (nincs leállás)
cat > "$UPSTREAM" <<EOF
reverse_proxy 127.0.0.1:$new_port {
	flush_interval -1
}
EOF
caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || fail "Caddy config érvénytelen"
systemctl reload caddy

for _ in $(seq 1 15); do
  curl -fsS "https://musbook.app/api/health" 2>/dev/null | grep -q '"ok":true' && break
  sleep 1
done
curl -fsS "https://musbook.app/api/health" | grep -q '"ok":true' || fail "átkapcsolás után a musbook.app nem egészséges"

echo "$new_port" > "$ACTIVE_PORT_FILE"
ln -sfn "$release" /opt/musbook-current
echo "$sha" > "$STATE/current-sha"
rm -f "$STATE/failed-sha"
systemctl enable "musbook@$new_port" >/dev/null 2>&1 || true
systemctl disable "musbook@$active_port" >/dev/null 2>&1 || true
sleep 5
systemctl stop "musbook@$active_port" || true

# Az autodeploy saját magát is frissíti az új release-ből.
if [ -f "$release/deploy/autodeploy.sh" ]; then
  mkdir -p /opt/musbook-autodeploy
  cp "$release/deploy/autodeploy.sh" /opt/musbook-autodeploy/autodeploy.sh
  chmod +x /opt/musbook-autodeploy/autodeploy.sh
fi

# Régi release-ek takarítása: az utolsó 3 marad visszaálláshoz.
ls -1t "$RELEASES" | tail -n +4 | while read -r old; do
  [ "$RELEASES/$old" = "$(readlink -f "$SLOTS/$new_port")" ] && continue
  rm -rf "${RELEASES:?}/$old"
done

echo "autodeploy: KÉSZ, $sha éles a $new_port porton, musbook.app egészséges"
