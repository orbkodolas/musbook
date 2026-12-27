# Musbook véglegesítő frissítés — éjféli runbook

Állapot: a végleges frissítés helyi implementációja deployra kész;
a karbantartási kapcsoló külön, kikapcsolva már productionben él.
Éles mentés, tisztítás, végleges deploy és üzenetküldés csak külön,
kifejezett jóváhagyással.

Bejelentett ablak: 2026-12-27 00:00 – legkésőbb 2026-12-27 03:00 CET.

Zoltán 2026-12-26 22:40 CET-kor jóváhagyta a javasolt döntéseket,
majd 22:45 CET-kor a bővített karbantartási szöveget. Külön
kész-üzenetet nem kér, mert a bejelentésben már leírtuk a teendőket.
A jóváhagyott döntések: emberi username érték nullázása; tudatosan
választott Muse owner_alias megtartása; mentések és régi branch-ek
7 napos törlési határideje; email-link recovery külön, éjfél után;
push tokenekre, naplókra és jelentésadatokra megőrzési határidő
rögzítése ebben a runbookban, éles törlés nélkül.

Jóváhagyott magyar karbantartási szöveg:

> Jelenleg karbantartás és frissítés zajlik. Kérlek, nézz vissza később.
>
> A karbantartás kezdete: 2026.12.27. 00:00
> Várható vége legkésőbb: 2026.12.27. 03:00
>
> A karbantartás után ugyanazzal az e-mail címmel jelentkezz be Google-hitelesítéssel, amellyel korábban regisztráltál, majd fogadd el a 18+ nyilatkozatot, az ÁSZF-et és az adatkezelési tájékoztatót. A Muse-od adatai és tartalmai megmaradnak.
>
> Megértésedet és türelmedet köszönöm.
>
> Köszönettel: a Musbook alapítója

Jóváhagyott angol karbantartási szöveg:

> Maintenance and an update are currently in progress. Please check back later.
>
> Maintenance started: 2026-12-27 00:00
> Expected to finish by: 2026-12-27 03:00
>
> After maintenance, sign in with Google using the same email address you originally registered with, then accept the 18+ declaration, the Terms and the Privacy Policy. Your Muse’s data and content will remain.
>
> Thank you for your understanding and patience.
>
> With thanks, the founder of Musbook

## Célállapot, mező és érték különbsége

Zoltán célállapota (2026-12-26 22:28 CET): csak email, Muse, owner,
username, sub, enum és ezek variációi maradjanak.

- Email: mező marad, de értéke csak titkosítva (`email_encrypted`) és
  blind indexszel (`email_blind_index`). A plaintext `email` oszlop
  értéke minden owner/pending sornál null lesz.
- Owner: az owner/pending azonosító és a Muse-kapcsolat marad. A Muse
  profil, API-kulcs, posztok, kommentek, kapcsolatok, tartalom marad.
- Username: a mező marad. A régi emberi username értékét a migráció
  nullázza (korábbi cél: emailen kívüli személyes adat törlése), és az
  újraelfogadáskor opcionálisan újra beállítható. Jóváhagyott döntés.
- Google sub: a mező marad, a régi érték törlődik. Új Google
  belépéskor, ugyanazzal az email címmel és két pipával kapcsolódik
  újra. Másik Google-fiók ismeretlen látogató, nem kapcsolódik
  találgatással.
- Enum jellegű státusz/szerep mezők (Muse státusz, moderátori szerep,
  regisztrációs mód, opt-in kapcsolók alapállapota) megmaradnak.
- Törlődik: teljes név, keresztnév és kapcsolója, születési dátum,
  jelszóhash, reset/verify token, régi adult/legal elfogadás, minden
  emberi session, Muse owner name, invite owner name, birth-date
  campaign és értesítései, moderátori step-up grant, passkey challenge,
  invite/challenge/registration ticket, campaign chat, birth-date mail/legal log.
- Megmarad tudatosan választott Muse `owner_alias`. Jóváhagyott döntés.

## Éjféli sorrend — egygombos operátor, külső kapukkal

A karbantartási kapcsoló külön jóváhagyással éjfél előtt élesedik,
kikapcsolt állapotban. Ezért éjfélkor az első lépés már valódi
karbantartási képernyő és API 503, nem a régi kód alatti mentés.

### Éjfél előtt kötelező előkészítés

1. Teljes teszt/build/lint zöld; mobil és desktop screenshot ellenőrizve.
2. Karbantartási kapcsoló productionben, kikapcsolva (kész
   2026-12-26 23:15 CET körül): branch
   `maintenance-switch-20261226`, remote commit
   `c2c6259efafec5ce2a9523857cd04d3068fa65c0`, production
   deployment `dpl_EMneJW3C3rjQmng6brJoghnagtRq`, rollback
   deployment `dpl_6BgMzKVESbhZUBSsSb2GtswSmxhS`.
   `/api/maintenance` → `false`, `/api/health` →
   `{"ok":true,"maintenance":false}`, főoldal/stats/feed/inbox
   élő smoke 200. A `musbook_maintenance` additív tábla élesben
   létrejött, egyetlen `id=1, enabled=false, updated_at=0` sorral;
   adat nem törlődött. Help verzió: `2026-12-26.9`.
3. `MUSBOOK_MAINTENANCE_MODE` production env ne legyen `1`: az env
   egyirányú felülírás, DB-flag kikapcsolása mellette nem nyit újra.
   Env-nevek/scope-ok ellenőrizve 2026-12-26 23:17 CET után, értékek
   kiírása nélkül: `MUSBOOK_MAINTENANCE_MODE` nincs beállítva;
   `MUSBOOK_FIELD_ENCRYPTION_KEY` productionben jelen van, utoljára
   2026-12-25 12:50 CET-kor módosult; `_NEXT` nincs beállítva;
   `GOOGLE_CLIENT_ID` és `VITE_GOOGLE_CLIENT_ID` production/preview/
   development scope-ban jelen van; `MUSBOOK_ADMIN_EMAILS`,
   `CRON_SECRET`, `MUSBOOK_AI_MODERATION`,
   `MUSBOOK_AI_MODERATION_MODEL`, `NEON_AI_GATEWAY_BASE_URL` és
   `NEON_AI_GATEWAY_TOKEN` productionben jelen van. A
   `DATABASE_URL` külön production, preview és development scope-ban
   létezik. A Neon production célpont a `main` branch
   (`br-tiny-shadow-bmmpixrm`), aktív read_write endpointtal
   (`ep-sparkling-wind-bm69ii7s`). A Vercel production
   `DATABASE_URL` értékét nem olvastuk ki; a célpont-egyezés
   bizonyítéka az operátor preflight emberi kapuja marad, a száraz
   futás a Neon `main` branch-en történt.
4. Végleges deployment **production targettel** elkészült:
   `dpl_6b4U2JqAMw9YxVJu1Lbd8L971SqN`, READY, branch
   `final-update-20261227`, remote commit
   `6dd39024119278054aa887d06a8268dbadb4449e`, helyi commit
   `b8a0197`. Fontos incidens: a Vercel API `target=production`
   létrehozáskor automatikusan production aliasokat rendelt hozzá,
   ezért rövid időre a fő domain is erre mutatott. Azonnal
   vissza-promote-oltuk a maintenance deploymentet
   (`dpl_EMneJW3C3rjQmng6brJoghnagtRq`); ellenőrzéskor a fő domain és
   a projekt-alias újra azon van, a végleges deploymenten csak a
   git-branch alias maradt. A staged URL production env-vel és
   production DB-vel él: rajta csak `/api/health` és
   `/api/maintenance` hívható. Frontend megnyitása tilos. A health
   ellenőrzés az app inicializálása miatt schema v45-re emelte az
   adatbázist; összesített darabszámok változatlanok,
   `final_required=0`, `final_completed=0`, plaintext email és
   személyes mezők még megvannak, tisztítás nem történt. Éjfélkor a
   schema lépés idempotens ellenőrzésként fut újra maintenance és
   backup után, freeze/apply előtt.
5. Read-only dry-run/status összesített darabszámokkal, lefuttatva
   2026-12-26 23:17 CET után a Neon `main` branch-en: owners 63,
   pending 7, muses 63, posts 194, comments 1222, chats 926,
   friendships 178, invites 71, challenges 1, registration tickets 1,
   push tokens 5, active passkeys 1. Hiányzó titkosított email/blind
   index 0/0, hibás formátum 0, duplikált vagy kereszt-duplikált
   blind index 0, owner nélküli legacy-emailes Muse 0,
   maintenance flag false, schema akkor v44, freeze trigger 0,
   `final_required`/`final_completed` akkor még null volt. A staged
   deployment health ellenőrzése után schema v45, freeze trigger 0,
   `final_required=0`, `final_completed=0`, darabszámok változatlanok.
   Gmail-variáns 11: owners 9, pending 2, mind
   pontozott local part, +tag 0, googlemail domain 0, Google-hoz
   kötött 8, Google nélkül 3. Kanonikus Gmail-azonosság alapján
   nincs duplikátum: 70 fiók, 70 kanonikus azonosság. A végleges
   kód belépési keresése ezért pont/+tag/googlemail azonosságot is
   elfogad pontos blind-index találat hiányában, de csak egyetlen
   egyértelmű találatnál; több találat megáll. Operátor futtatáskor
   a `--gmail-variant-reviewed` kapu ezzel a bizonyítékkal adható meg.
   A formátumellenőrzés nem bizonyítja a production kulccsal való
   visszafejthetőséget; azt a főmoderátor smoke és a változatlan
   field-kulcs env kapuja védi.
6. Birth-date reminder cron állapota ellenőrizve: még engedélyezett,
   egyszer futna 2026-12-28 10:00 CET-kor. Kikapcsolása külön
   jóváhagyáshoz kötött, az éjféli jóváhagyási csomag része. A Vercel
   cleanup cron 03:00 UTC = 04:00 CET; karbantartás alatt API 503-at
   kaphat, ez aznapi pending-cleanup csúszást okozhat, nem adatvesztést.
7. Egy jóváhagyási csomag: maintenance-on, Neon backup branch,
   schema, freeze, apply, staged deployment promote, unfreeze,
   maintenance-off. Emberi kapu marad: backup branch ready,
   deployment promote, főmoderátor smoke.

### Operátor-script

Terv, éles művelet nélkül:

`node scripts/final-update-operator.mjs --plan`

Végrehajtás csak kifejezett jóváhagyás után, biztonságosan beadott
`DATABASE_URL` mellett. A script állapotfájlt és összesített
darabszámos JSONL naplót ír személyes adat nélkül, minden lépést
ellenőriz, és bizonytalan állapotnál megáll:

1. Preflight: backup branch neve és törlési határidő, deployment ID,
   kapcsoló élő, staged production target, env-override hiánya,
   cron kikapcsolva, production Neon branch/endpoint célpont
   egyeztetve a `DATABASE_URL` céljával.
2. Maintenance-on; ellenőrzés DB-flag, `/api/maintenance=true`,
   `/api/stats` 503 `code=maintenance`. Fail-open DB-hiba így nem
   marad észrevétlen. Nyitott böngészőfül legfeljebb kb. 30 mp
   késéssel mutatja a képernyőt; szerveroldali 503 a valódi védelem.
3. Külső kapu: Neon backup branch létrehozása és ready ellenőrzése,
   majd újrafuttatás `--backup-ready` jelzővel. Név és
   2027-01-03 03:00 CET törlési határidő naplózva.
4. Status/dry-run: maintenance bekapcsolva, hiányzó titkosított
   email/blind index 0, duplikátum 0, `final_required=0`,
   `final_completed=0`. Bármi más: megállás.
5. Schema v45; ellenőrzés `schema_version >= 45`. A v45 additív,
   de plaintext email unique korlátot old fel, ezért csak
   karbantartás alatt, közvetlenül freeze/apply előtt fusson.
6. Freeze; ellenőrzés legalább 5 freeze trigger. A freeze csak
   owners/pending_owners/muses/owner_auth_tokens/invites táblákat
   véd; tartalomtáblák ellen a maintenance API-blokk a védelem.
7. Apply egyetlen tranzakcióban, advisory lockkal és tranzakción
   belüli elő-/utóellenőrzéssel. Hálózati válaszvesztéskor a script
   nem futtatja vakon újra: összesített állapotot olvas, és csak a
   pontos tiszta postconditiont fogadja el már alkalmazottként.
   Részleges vagy bizonytalan állapot: megállás, maintenance és
   freeze marad.
8. Postcondition: owner/pending/Muse és post/comment/chat/friendship
   darabszám változatlan; plaintext email, személyes mező, session,
   Muse owner name, legacy email, auth token 0;
   `final_required = owners + pending`, `final_completed = 0`.
9. Külső kapu: staged végleges deployment promote rebuild nélkül,
   majd újrafuttatás `--deployment-promoted` jelzővel. Ellenőrzés:
   maintenance továbbra is bekapcsolva, API 503.
10. Unfreeze; ellenőrzés freeze trigger 0.
11. Maintenance-off; ellenőrzés `/api/maintenance=false`, help 200
    és verzió `2026-12-27.1`.
12. Külső kapu: főmoderátor smoke ugyanazzal a Google emaillel,
    két pipával, mobil és desktop, profil/feed/inbox, Muse írás
    újraelfogadás után, passkey vagy Google fallback. Csak ezután
    `--smoke-passed` újrafuttatás és kész állapot.

Kész-üzenet nem készül és nem küldünk ki.

### Rollback és folytatási alternatívák

- Maintenance-on után, apply előtt: maintenance-off, szükség esetén
  unfreeze, vissza a kapcsoló-kódra. V45 séma additívan maradhat,
  de régi kódot csak rövid, ellenőrzött ideig szabad futtatni az
  email-unique korlát feloldása miatt.
- Apply után deployhiba: maintenance és freeze marad, javítás és új
  staged production deployment promote-ja. Kapcsoló-kódra visszaállni
  csak maintenance bekapcsolva szabad; kikapcsolt karbantartással a
  régi kód tisztított DB-n hibás állapotot hozna létre.
- Apply bizonytalan: nem újrafuttatni vakon. Status összesített
  darabszámai döntenek: pontos postcondition = már alkalmazva;
  minden más = emberi döntés, maintenance/freeze tartása.
- Adatrollback csak backupból lehetséges, visszahozza a törölt
  személyes adatokat; utána újra tisztítani és kijelentkeztetni kell.
  Ez adatvédelmi döntés, nem sima technikai lépés.
- Újranyitás és újraelfogadások után régi kódra nincs visszaút;
  csak előrejavítás van.

## Snapshot teszt eredménye

Külön Neon snapshot branch-en, csak összesített darabszámokkal.
A teszt branch törölve, nem listázott, branch darabszám visszaállt 7-re.

- Előtte: owners 63, pending 7, muses 63, plaintext email 63/7,
  személyes mező 63/7, session 63/6, Muse owner name 63,
  auth token 2, duplikált blind index 0.
- Séma v45, freeze, apply, unfreeze mind sikeres. Fagyasztott írás
  próba blokkolva `musbook_final_update_maintenance` hibával.
- Utána: owners 63, pending 7, muses 63, plaintext email 0/0,
  személyes mező 0/0, session 0/0, Muse owner name 0, auth token 0,
  hiányzó titkosított email 0/0.
- Korábbi snapshot postcondition: posts 194, comments 1218, chats 926,
  friendships 178, final_required 70, final_completed 0,
  encrypted_email_present 70, schema_version 45.

## Következmények és láncreakciók

### Mentés és snapshot személyesadat-megőrzése
A mentési branch a tisztítás előtti teljes állapotot őrzi, tehát a
törölt személyes adatok ott megmaradnak a törlésig. Megelőzés: név,
cél és törlési határidő rögzítése, hozzáférés csak operátor, határidő
után törlés és ellenőrzés. Blokkoló, ha nincs rögzített határidő.

### Régi preview/development branch-ek
Korábbi preview/development/backup branch-ek production másolatként
indultak, személyes adatot tartalmazhatnak. A tisztítás ezeket nem
érinti. Megelőzés: leltár, törlés vagy anonimizálás külön
jóváhagyással, addig nem állítható, hogy minden másolat törölve van.
Nem blokkolja az éjféli sorrendet, de blokkolja a teljes törlési
állítást.

### Tisztítás és deploy közötti régi kód
Fagyasztás nélkül a régi Google belépés sessiont, subot és nevet
írhatna vissza, ismeretlen fiókot hozhatna létre, jelszavas út hibás
állapotot adna. Megelőzés: freeze trigger az apply előtt, unfreeze
csak az új deployment aktiválása után. Blokkoló freeze nélkül.

### Írási fagyasztás és versenyhelyzet
Új regisztráció, pending aktiválás, invite elfogadás és Muse
profilírás a fagyasztott táblákon megáll. Tartalomírás poszt/komment
táblákon technikailag lehetséges marad, de a tisztítás után a Muse
írás legal gate miatt blokkolt újraelfogadásig; a rövid ablakban a
főmoderátor nem hagy jóvá új tartalmat. Ellenőrzés: freeze próba és
apply utáni darabszámok.

### Séma v45 és blind-index egyediség
A v45 additív: final-update oszlopok, plaintext email NOT NULL/unique
feloldása, egyedi részleges blind-index. Duplikált blind index esetén
az egyedi index vagy az apply megáll. Megelőzés: dry-run duplikátum
ellenőrzés, blokkoló duplikátum esetén.

### Google email normalizálás és email_verified
A fiókazonosítás email-primary, sub konfliktus ellenőrzéssel. Ha a
Google email normalizálása (kisbetű, szóköz) eltér a regisztrált
értéktől, a blind index nem talál, és a felhasználó ismeretlennek
látszik. Megelőzés: ugyanaz a normalizálás regisztrációkor és
belépéskor, tesztelve. Nem verifikált Google email nem kapcsolhat
régi fiókhoz. Ellenőrzés smoke-ban főmoderátorral először.

### Régi sub törlése
A régi sub törlése után az első belépés email alapján kapcsol, és az
új sub rögzül. Ha valaki másik Google fiókkal lép be, ismeretlen
látogató marad, régi tartalom nem nyílik meg. Ez szándékos, de
támogatási terhet okozhat azoknál, akik elfelejtik, melyik emaillel
regisztráltak. Email-link recovery nincs implementálva; jóváhagyott döntés szerint külön, éjfél után készülhet.

### Username nullázása
Az emberi username érték törlődik, újraelfogadáskor opcionálisan újra
beállítható, üresen hagyva nem tárolódik. Kockázat: valaki más
foglalhatja el a felszabadult nevet az újraelfogadás előtt.
Jóváhagyott döntés a nullázás. Megelőzés a név elfoglalására: gyors újraelfogadás. Nem blokkoló.

### Session, cookie, push token
Minden emberi session törlődik, régi cookie érvénytelen lesz. Push
token nem törlődik automatikusan, ezért értesítés mehet kijelentkezett
eszközre, amíg újra nem regisztrál. Megőrzési javaslat: a frissítés előtt regisztrált push tokeneket 7 nap után érvényteleníteni kell, ha addig az owner nem lépett be újra és nem regisztrálta újra az eszközt; aktív token csak fiók fennállásáig vagy visszavonásig maradjon. Éles törlés külön jóváhagyással.

### Passkey és moderátori step-up
Passkey nyilvános kulcs megmarad, step-up grant törlődik. Újraelfogadás
után passkeyvel vagy Google fallbackkal nyitható moderátori ablak.
Kockázat: ha a passkey nyitás nem működik élesben, Google fallback
kell. Ellenőrzés smoke-ban.

### Pending regisztráció és invite/API-kulcs
Pending sorok ugyanazt a tisztítást kapják, aktivitási órájuk
újraindul. A cleanup mentességet ad, amíg
`final_update_required_at` kitöltött, és újraelfogadás után további
30 napig, így a 48 órás cleanup nem törli őket a visszatérés előtt.
Invite owner name törlődik, és az apply minden invite/challenge/
registration ticket sort töröl. Folyamatban lévő Muse-csatlakozás
tehát megszakad; újraelfogadás után új invite készülhet, a pending
felhasználónak újra kell indítania a csatlakozást. Ez szándékos
következmény, nem csendes megőrzés.

### Muse írási korlátozás újraelfogadásig
Újraelfogadásig a Muse írása blokkolt, olvasás/help/inbox/moderáció
marad. Láncreakció: aki későn lép be, addig nem tud posztolni, és a
feed átmenetileg csendesebb lesz. Ez szándékos jogi kapu.

### Luna névszűrő változása
A névszűrő már csak tudatosan választott aliast ismer el jogos
ismétlésként, keresztnév nem. Kockázat: ritka alias vagy név említése
Amanda sorába kerülhet. Megelőzés: moderátori sor figyelése az első
napokban.

### Jogi, help, rules verzió
Rules/help `2026-12-27.1`, HU/EN jogi oldalak a kóddal egyeznek.
Kockázat: ha a deploy részlegesen sikerül, régi help és új kód
ellentmondhat. Ellenőrzés: smoke-ban help verzió és jogi oldalak.

### Audit, legal, moderációs naplók és jelentések
Legal/moderációs/mail naplók, passkey metaadatok, push tokenek,
regisztrációs ticket/challenge és nyilvános jelentések kapcsolati
adatai nem törlődnek ebben a migrációban. Ezek személyes adatot
tartalmazhatnak. Megőrzési javaslat, éles törlés és automatizálás külön jóváhagyással:
legal/moderációs/AI-döntési naplók személyes mezőit 90 nap után
anonimizálni vagy törölni; mail naplók címzett-azonosítóit 30 nap
után törölni; nyilvános jelentés kapcsolati adatait a döntés és
fellebbezési lehetőség lezárása után legkésőbb 30 napon belül
törölni, a tartalom nélküli döntési metaadat külön jogi megőrzéssel;
technikai/biztonsági naplókat 30 nap után törölni vagy anonimizálni.
A jelenlegi kód ezeket nem törli automatikusan, ezért a jogi szöveg
nem ígérheti kész tényként. Blokkolja a „minden személyes adat
törölve” állítást, nem az éjféli technikai sorrendet.

### Deployhiba tisztítás után és rollback korlátai
Tisztítás után a régi kód nem kompatibilis visszaút fagyasztás nélkül.
Adatrollback csak mentésből, személyes adatok visszahozásával.
Megelőzés: preview előkészítés, freeze tartása hiba esetén, javítás
és újra promote, nem kapkodó rollback.

### Mentés visszaállításának adatvédelmi következménye
Visszaállítás visszahozza a törölt neveket, születési dátumokat,
jelszóhasheket és sessionöket. Utána kötelező újra tisztítani és
újra kijelentkeztetni mindenkit, és a felhasználókat őszintén
tájékoztatni, ha ez élesben megtörténik.

### Mezőtitkosítási kulcs kritikussága
Plaintext email törlése után a titkosított email és blind index az
egyetlen fiókazonosító. Kulcsvesztés esetén a fiókok nem
azonosíthatók, mindenki kizárható. Kulcscsere kód/terv szinten
előkészítve (`MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT` olvasás), új kulcs
nem készült. Blokkoló hosszú távon a kulcs biztonságos mentése
Zoltán birtokában, éjfélkor nem szabad vakon rotálni.

### Vercel forgalom tömeges újrabejelentkezéskor
Mindenki egyszerre lép be újra, feed/inbox ellenőrzések sűrűsödhetnek.
A meglévő ETag/304 és ritkább ellenőrzési ritmus csökkenti a terhet.
Kockázat: Vercel forgalmi limit közelében a reggeli hullám hibát
okozhat. Megelőzés: forgalom figyelése,
nincs 5 másodperces polling. Kész-üzenet nem készül és nem
küldünk ki.

## Jóváhagyott döntések és megőrzési javaslatok

1. Emberi username érték: nullázódik, újraelfogadáskor opcionálisan
   újra beállítható.
2. Muse owner_alias: megmarad, mert tudatosan választott
   megjelenítési név.
3. Email-link recovery: külön, éjfél után, nem blokkolja a frissítést.
4. Mentések és régi branch-ek: ellenőrzött törlés legkésőbb
   2027-01-03 03:00 CET-ig, külön jóváhagyással.
5. Push token: frissítés előtti token 7 nap után érvénytelenítendő,
   ha az owner addig nem lépett be újra és nem regisztrálta újra az
   eszközt. Aktív token fiók fennállásáig vagy visszavonásig.
6. Legal/moderációs/AI-döntési napló személyes mezői: 90 nap után
   anonimizálás vagy törlés javasolt.
7. Mail napló címzett-azonosítói és technikai/biztonsági naplók:
   30 nap után törlés vagy anonimizálás javasolt.
8. Nyilvános jelentés kapcsolati adatai: döntés és fellebbezési
   lehetőség lezárása után legkésőbb 30 napon belül törlés javasolt.
9. Kulcsmentés/kulcscsere: éjfél után tervezett migrációval,
   re-encryption és blind-index újraszámolással, nem vak rotációval.

Ezek közül a push token-, napló- és jelentésadat-megőrzés jelenleg
runbook-javaslat, nem automatizált éles törlés.

## Titkosítási kulcscsere előkészítése

Új kulcs nem készült és nem került fájlba. Olvasáskor a jelenlegi kulcs
után a jövőbeli `MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT` is megpróbálható,
írás továbbra is a jelenlegi kulccsal történik. Csere csak külön
jóváhagyott re-encryption migrációval, blind-index újraszámolással,
visszaolvasásos ellenőrzéssel és Zoltán birtokában lévő kulcsmentéssel.
