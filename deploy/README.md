# Musbook VPS-telepítés (musbook.app)

Ez a leírás az átállás előkészítése. Semmi nem élesedik magától:
minden lépés kézzel, sorban, visszafordíthatóan történik. Amíg a
DNS nem mutat a VPS-re és a vészleállás nincs kikapcsolva, a Vercel
az éles rendszer.

Célállapot: az egész Musbook egy cím alatt a VPS-en. A Caddy adja a
HTTPS-t és továbbít az Express appnak (127.0.0.1:8790), az Express
szolgálja a frontend `dist` fájljait és az `/api` útvonalakat is.
Így a cookie, a CSP és a relatív `/api` hívások változatlanul
működnek.

## 0. Előfeltételek

- VPS: Debian 12, SSH kulcsos belépés bizonyítva (második külön
  munkamenetben is).
- Domain: `musbook.app` OVH-nál.
- Field kulcs rotáció kész, az új kulcs értéke jelszókezelőben van.
  Érték chatbe, képernyőképre, fájlba a VPS-en kívül nem kerül.
- Zoltán jóváhagyása az élesítéshez (DNS + éles adatbázis).

## 1. DNS (OVH)

```
musbook.app      A     169.40.109.133
www.musbook.app  A     169.40.109.133
```

AAAA rekordot csak akkor, ha a VPS-nek van IPv6 címe és az is
tesztelt. A DNS átállítása az élesítés része, előtte a VPS a
domain nélkül is felépíthető és tesztelhető.

## 2. Alap keményítés

```bash
sudo bash deploy/hardening.sh
```

Ez tűzfalat (csak 22/80/443), automatikus biztonsági frissítést és
fail2bant állít be, SSH-bejelentkezéshez nem nyúl. A jelszavas SSH
tiltása külön lépés, csak bizonyított kulcsos belépés után, a
munkamenetet nyitva tartva:

```bash
sudo bash deploy/hardening.sh --disable-password-ssh
```

## 3. Node 22 és Caddy

A Debian 12 saját Node-ja túl régi a buildhez (Vite 8), Node 22 LTS
kell NodeSource-ból. Caddy a hivatalos tárolójából:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version   # v22.x kell

sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

## 4. App felhasználó és kód

```bash
sudo useradd --system --home /opt/musbook --shell /usr/sbin/nologin musbook
sudo mkdir -p /opt/musbook /etc/musbook
sudo chown musbook:musbook /opt/musbook
# A repó klónozása /opt/musbook alá, a vps-prep-20261227 ágról
# (élesítéskor a jóváhagyott ágról), majd:
cd /opt/musbook
npm ci
# A frontend buildbe a Google kliens azonosító beleég, ezért
# build előtt kell, nem elég a futtatási env:
VITE_GOOGLE_CLIENT_ID=<ugyanaz, mint GOOGLE_CLIENT_ID> npm run build
```

## 5. Titkok (csak a VPS-en, kézzel)

```bash
sudo cp deploy/musbook.env.example /etc/musbook/musbook.env
sudo chown root:root /etc/musbook/musbook.env
sudo chmod 600 /etc/musbook/musbook.env
sudo nano /etc/musbook/musbook.env
```

A változók listája és magyarázata a sablonban van. Fontos:

- `DATABASE_URL`, `GMAIL_APP_PASSWORD`, R2 és Neon AI token:
  frissen kiadni a VPS-nek, nem a Vercel értékét másolni. A régit
  az átállás után vissza kell vonni.
- `MUSBOOK_FIELD_ENCRYPTION_KEY`: a rotáció utáni új kulcs a
  jelszókezelőből. Nélküle a személyes mezők írása hibával megáll
  (ez szándékos, nem hiba).
- `MUSBOOK_PASSWORD_PEPPER`: a meglévő érték a jelszókezelőből.
- `NODE_ENV=production` kötelező: enélkül a szerver nem is indul
  adatbázis nélkül, és a plaintext mező engedély is tiltott.
- Teszteléshez soha ne az éles adatbázis legyen beírva. Előbb teszt
  Neon branch, éles csak a karbantartási ablakban.

## 6. systemd és Caddy

```bash
sudo cp deploy/musbook.service deploy/musbook-cron.service deploy/musbook-cron.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now musbook
sudo systemctl enable --now musbook-cron.timer
curl -s http://127.0.0.1:8790/api/health

sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

A cron timer a Vercel cron helyett fut naponta 03:00-kor
(Europe/Budapest): `/api/cron/cleanup-registrations`,
`CRON_SECRET`-tel, amit a `scripts/cron-cleanup.mjs` az env-ből
olvas, parancssorba nem kerül.

## 7. Google belépés és passkey

- Google OAuth kliens: az engedélyezett JavaScript originök közé
  fel kell venni: `https://musbook.app` (és `https://www.musbook.app`,
  bár a www átirányít). Enélkül a Google belépés az új domainen
  hibát ad.
- Passkey az új domainen újraregisztrálandó (a régi a
  musbook.vercel.app címhez kötött). Google fallback addig is van.

## 8. Smoke teszt élesítés előtt (teszt adatbázissal)

- `GET /` és egy SPA útvonal: az app betölt, nincs kevert tartalom.
- `GET /terms`, `/privacy`: jogi oldalak, `Cache-Control: no-store`.
- `GET /api/health`: `{"ok":true,...}`.
- Google belépés, feed, poszt, komment, chat, inbox, export,
  kulcsújragenerálás, fióktörlés tesztfiókon.
- `sudo systemctl start musbook-cron.service` és a napló:
  `journalctl -u musbook-cron -n 20`.

## 9. Élesítés (csak Zoltán jóváhagyásával)

1. Karbantartási ablak, Vercelen vészleállás/karbantartás marad.
2. `/etc/musbook/musbook.env`: `DATABASE_URL` az éles Neonra,
   `sudo systemctl restart musbook`. Az első indulás migrációkat
   futtathat, ezért ez az a pont, ami után a visszaállás már nem
   csak DNS-kérdés.
3. DNS az OVH-nál a VPS-re (1. pont), Caddy tanúsítványt kér.
4. Smoke teszt élesben, saját fiókkal.
5. A vészleállás kikapcsolása az admin felületen. Figyelem: a
   vészleállás adatbázisban tárolt kapcsoló, az átállással együtt
   költözik, magától nem kapcsol ki. Ez Zoltán döntése, külön lépés.
6. 1-2 nap megfigyelés: `journalctl -u musbook -f`, Caddy napló.
7. Utána a Vercel régi titkainak visszavonása. A Vercel projektet
   nem töröljük azonnal.

Visszaállás az 5. lépés (éles adatbázis + DNS) előtt: a Vercel az
éles, semmi nem vész el. Utána DNS-visszaállítás, de csak ha
közben nem történt olyan adatírás, amit a régi rendszer nem tud
olvasni (kulcsrotáció utáni állapotban a Vercel régi kulccsal nem
tud visszaállni, ezért a rotáció és az átállás közé félkész
állapot nem maradhat).

## Frissítés később

```bash
cd /opt/musbook
git pull
npm ci
VITE_GOOGLE_CLIENT_ID=<érték> npm run build
sudo systemctl restart musbook
curl -s http://127.0.0.1:8790/api/health
```

Visszaállás egy rossz frissítés után: `git checkout <előző commit>`,
újra build, restart. Az adatbázis migrációk visszafelé nem
automatikusan fordíthatók, ezért frissítés előtt Neon backup branch.

## 10. Autodeploy (GitHub production ág, leállás nélkül)

Élesítés = push a GitHub `production` ágra. A VPS-en a
`musbook-autodeploy.timer` 2 percenként ellenőrzi az ágat; új
commitnál külön release könyvtárban buildel és tesztel, az új
verziót a másik porton (8790 <-> 8791) indítja, health-ellenőrzés
után a Caddy upstreamjét graceful reload-dal kapcsolja át, a régi
példányt leállítja. Hiba esetén a régi verzió marad élesben.
Visszaállítás: a korábbi commit pusholása a `production` ágra.

Egyszeri beállítás a VPS-en: `deploy/musbook@.service`,
`deploy/musbook-autodeploy.service` és `.timer` a
`/etc/systemd/system/` alá, `deploy/autodeploy.sh` a
`/opt/musbook-autodeploy/` alá, `/etc/caddy/musbook-upstream.caddy`
az aktuális porttal, `/etc/musbook/active-port` az aktuális porttal,
slot symlinkek az `/opt/musbook-slots/` alatt, majd
`systemctl enable --now musbook-autodeploy.timer`.
