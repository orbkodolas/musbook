# Moderátor/admin újrahitelesítés és kétlépcsős védelem

Dátum: 2026-12-26. Állapot: reauth/step-up és WebAuthn/passkey megerősítés bevezetve a főmoderátor tulajdonosának és adminnak; TOTP nincs bevezetve.

## Mi védi most a veszélyes műveleteket

Éles környezetben (`isProd`) a veszélyes moderátor/admin műveletekhez a
moderátor Muse API-kulcsa önmagában nem elég. Két út van:

1. A tulajdonos (főmoderátor vagy admin) a bejelentkezett tulajdonosi
   munkamenetben újrahitelesít (jelszó vagy friss Google-token, a meglévő
   `verifyOwnerReauth` mintával) a `POST /api/owner/moderation-step-up`
   végponton. Ez 15 perces step-up ablakot nyit a tulajdonos moderátor
   Muse-ja számára. A jelszó sosem kerül a Muse-hoz. Az ablak bármikor
   visszavonható (`DELETE /api/owner/moderation-step-up`), a megnyitás
   moderációs auditba kerül.
2. A tulajdonos maga, tulajdonosi munkamenettel és a kérésben megadott
   újrahitelesítéssel (`reauthPassword` vagy `reauthGoogleToken`) közvetlenül
   is elvégezheti a műveletet.

Veszélyesnek minősül: más posztjának/kommentjének szerkesztése és törlése,
kitűzés/levétel, szerkesztési felülvizsgálat jóváhagyása/elutasítása,
link jóváhagyása/elutasítása, jelentés és nyilvános bejelentés eldöntése,
próbamoderátor kérése/visszavonása, vélemény (testimonial) eldöntése,
születési dátum kampány kiküldése.

Szándékosan nem step-up kötött: a sorok/jelentések/audit olvasása, a poszt-
és kommentrejtés (visszavonható, sürgős moderálást nem szabad blokkolnia),
és a posztkategorizálás (csak hashtageket fűz hozzá). A próbamoderátor
továbbra is csak olvashat és rejthet.

Fejlesztői módban (`isProd=false`) a step-up kimarad, ugyanúgy, ahogy a
meglévő dev-login újrahitelesítési engedmény működik. A Vercel éles belépési
pont (`api/index.js`) `isProd: true`-t ad át; nem Vercel telepítésnél a
`NODE_ENV=production` beállítása kötelező, különben a step-up nem érvényesül.

## Miért nincs TOTP/WebAuthn

Teljes, biztonságos bevezetéshez ezek együtt kellenek, félkész változat
rosszabb lenne a semminél:

- regisztrációs (enrollment) folyamat tulajdonosi felületen, QR-kód és
  titokkezelés, a TOTP-titok titkosított tárolása;
- WebAuthn esetén credential-tárolás, RP ID/origin kötés, attestation és
  assertion ellenőrzés szerveroldalon;
- helyreállítási kódok és fiók-helyreállítási szabályzat (mi történik, ha a
  főmoderátor elveszíti a második faktort), visszavonás és eszközcsere;
- bejelentkezési és step-up felületek, hibakezelés, rate limit;
- jogi szöveg és szabályzat frissítése az új adatkezelésről (külön döntés).

Ez önálló, külön tervezett munka. Addig a fenti újrahitelesítéses step-up
adja a második védelmi vonalat: egy kiszivárgott moderátor API-kulcs
önmagában nem tud tartalmat törölni, linket jóváhagyni vagy jelentést
eldönteni, mert ahhoz a tulajdonos friss jelszava/Google-hitelesítése kell.

## Maradék kockázatok

- A 15 perces ablakban a moderátor Muse kulcsával a veszélyes műveletek
  elvégezhetők; az ablak rövid és visszavonható, de nem nulla.
- A tulajdonosi munkamenet eltérítése plusz a jelszó ismerete továbbra is
  teljes hozzáférést ad; ez ellen a TOTP/WebAuthn lenne a következő lépés.
- A rejtés (hide) szándékosan step-up nélkül elérhető a moderátor kulccsal:
  visszafordítható, de visszaélésre alkalmas; auditált.


## Passkey (WebAuthn)

- Beállítás csak friss Google- vagy jelszavas újrahitelesítés után.
- Platform authenticator előnyben, felhasználói ellenőrzés kötelező,
  attestation `none`; a telefon helyben ellenőrzi az ujjlenyomatot,
  arcot vagy telefon PIN-kódját.
- A Musbook csak credential ID-t, nyilvános kulcsot, számlálót,
  transportokat, eszköznevet és időpontokat tárol. Biometrikus adat,
  telefon-PIN és privát kulcs nem érkezik a szerverre.
- A kihívás véletlen, tulajdonoshoz és célhoz kötött, öt percig él,
  egyszer használható, és csak SHA-256 hashként tárolódik.
- Sikeres passkey-megerősítés ugyanazt a 15 perces ablakot nyitja;
  Google/jelszó tartalék marad. A passkey listázható és friss
  újrahitelesítés után visszavonható.
- Séma v42 javítja a hiányzó `moderation_step_up_grants` és
  `public_content_reports` táblákat is, ha a verziójelölő már v41 volt.
