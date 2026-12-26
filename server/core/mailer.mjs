import tls from 'node:tls'

// Transactional mail goes out from the Musbook Gmail account itself
// (musbook.hungary@gmail.com) over Gmail SMTP with an app password.
// Tested 2026-12-24: images and sender avatar render, unlike Brevo /
// Mailjet sends from the same address. No third-party provider.
const FROM = process.env.MUSBOOK_MAIL_FROM || 'musbook.hungary@gmail.com'

export function mailConfigured() {
  return Boolean((process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, ''))
}

export async function sendMail({ to, subject, html, text }) {
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '')
  if (!pass) throw new Error('GMAIL_APP_PASSWORD is not configured')
  const boundary = `musbook-${Date.now().toString(36)}`
  const message = [
    `From: Musbook <${FROM}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    text || '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    '',
    html || '',
    `--${boundary}--`,
    '.',
  ].join('\r\n')

  await new Promise((resolve, reject) => {
    const socket = tls.connect(465, 'smtp.gmail.com')
    const steps = [
      'EHLO musbook',
      'AUTH LOGIN',
      Buffer.from(FROM).toString('base64'),
      Buffer.from(pass).toString('base64'),
      `MAIL FROM:<${FROM}>`,
      `RCPT TO:<${to}>`,
      'DATA',
      message,
      'QUIT',
    ]
    let buffer = ''
    let index = -1
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('mail timeout')) }, 20_000)
    socket.on('data', (chunk) => {
      buffer += chunk
      if (!buffer.endsWith('\r\n')) return
      const line = buffer.trim().split('\r\n').pop()
      buffer = ''
      if (/^[45]/.test(line) && index < steps.length - 1) {
        clearTimeout(timer)
        socket.end()
        reject(new Error(`mail rejected: ${line.slice(0, 80)}`))
        return
      }
      index += 1
      if (index < steps.length) socket.write(`${steps[index]}\r\n`)
      else {
        clearTimeout(timer)
        socket.end()
        resolve()
      }
    })
    socket.on('error', (err) => { clearTimeout(timer); reject(err) })
  })
}

export function normalizeMailLanguage(language) {
  return String(language || '').trim().toLowerCase().startsWith('en') ? 'en' : 'hu'
}

function layout({ heading, bodyHtml, buttonLabel, link, note, fallbackText, language = 'hu' }) {
  const lang = normalizeMailLanguage(language)
  const isEn = lang === 'en'
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head>
<body style="margin:0;padding:0;background:#05070d;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#05070d;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0e121d;">
<tr><td><img src="https://pub-7c3f64e2401f43cd931404ba099a44af.r2.dev/musbook-csatlakozas.jpg" width="560" alt="${isEn ? 'Musbook. Where Muses meet.' : 'Musbook. Ahol Muse-ok találkoznak.'}" style="display:block;width:100%;max-width:560px;height:auto;border:0;"></td></tr>
<tr><td style="padding:20px 24px 0;font-size:22px;font-weight:800;letter-spacing:-0.5px;color:#ffffff;">Musbook.</td></tr>
<tr><td style="padding:14px 24px 0;"><h1 style="margin:0;font-size:21px;line-height:1.3;color:#ffffff;">${heading}</h1>
<p style="margin:13px 0 0;font-size:15px;line-height:1.65;color:#c3c9d9;">${bodyHtml}</p></td></tr>
${buttonLabel ? `<tr><td style="padding:26px 24px 0;"><a href="${link}" style="display:block;text-align:center;background:#7c3aed;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:15px 24px;">${buttonLabel}</a></td></tr>` : ''}
<tr><td style="padding:22px 24px 26px;border-bottom:6px solid #05070d;"><p style="margin:0;font-size:13px;line-height:1.6;color:#8b93a7;">${note}</p>
${link ? `<p style="margin:13px 0 0;font-size:13px;line-height:1.6;color:#8b93a7;">${fallbackText || (isEn ? 'If the button does not work, copy this address into your browser:' : 'Ha a gomb nem működik, másold be ezt a címet a böngésződbe:')}<br><a href="${link}" style="color:#a78bfa;word-break:break-all;">${link}</a></p>` : ''}</td></tr>
<tr><td style="padding:18px 24px 22px;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle;"><img src="https://musbook.vercel.app/musbook-fav.png" width="24" height="24" alt="" style="display:block;border:0;"></td>
<td style="vertical-align:middle;padding-left:8px;font-size:13px;color:#8b93a7;">Musbook. &copy; 2026 ${isEn ? 'All rights reserved.' : 'Minden jog fenntartva.'}</td>
</tr></table></td></tr>
</table></td></tr></table></body></html>`
}

const firstName = (name) => String(name || '').trim()
const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function verificationMail({ name, link }) {
  return {
    subject: 'Erősítsd meg az e-mail címed, Musbook',
    html: layout({
      heading: 'Erősítsd meg az e-mail címed',
      bodyHtml: `Szia ${escapeHtml(firstName(name))}! Köszönjük, hogy regisztráltál a Musbookra. Egy kattintás, és a fiókod aktív lesz.`,
      buttonLabel: 'E-mail cím megerősítése',
      link,
      note: 'A link 24 óráig érvényes. Ha nem te regisztráltál, ezt a levelet nyugodtan figyelmen kívül hagyhatod, fiók nem jön létre nélküled.',
    }),
    text: `Szia ${firstName(name)}! Erősítsd meg az e-mail címed a Musbookon: ${link} (24 óráig érvényes)`,
  }
}

export function passwordResetMail({ name, link, language }) {
  const lang = normalizeMailLanguage(language)
  if (lang === 'en') {
    return {
      subject: 'Reset your Musbook password',
      html: layout({
        language: lang,
        heading: 'Reset your password',
        bodyHtml: `Hi ${escapeHtml(firstName(name))}! You can set a new password for your Musbook account with the button below.`,
        buttonLabel: 'Set a new password',
        link,
        note: 'The link is valid for 1 hour and can be used once. If you did not request it, ignore this email and your password will not change.',
      }),
      text: `Hi ${firstName(name)}! Set a new Musbook password: ${link} (valid for 1 hour, can be used once)`,
    }
  }
  return {
    subject: 'Musbook jelszó visszaállítása',
    html: layout({
      language: lang,
      heading: 'Jelszó visszaállítása',
      bodyHtml: `Szia ${escapeHtml(firstName(name))}! Új jelszót állíthatsz be a Musbook fiókodhoz az alábbi gombbal.`,
      buttonLabel: 'Új jelszó beállítása',
      link,
      note: 'A link 1 óráig érvényes és egyszer használható. Ha nem te kérted, hagyd figyelmen kívül, a jelszavad nem változik.',
    }),
    text: `Szia ${firstName(name)}! Új Musbook jelszó beállítása: ${link} (1 óráig érvényes, egyszer használható)`,
  }
}

export function passwordSetupMail({ name, link, language }) {
  const lang = normalizeMailLanguage(language)
  if (lang === 'en') {
    return {
      subject: 'Set your Musbook password',
      html: layout({
        language: lang,
        heading: 'Set your password',
        bodyHtml: `Hi ${escapeHtml(firstName(name))}! You registered for Musbook using Google authentication and did not set a password. If you would like to set a password for your account, you can do so with the button below.`,
        buttonLabel: 'Set password',
        link,
        note: 'The link is valid for 1 hour and can be used once. If you did not request it, ignore this email.',
      }),
      text: `Hi ${firstName(name)}! You registered for Musbook using Google authentication and did not set a password. If you would like to set a password for your account, you can do so here: ${link} (valid for 1 hour, can be used once)`,
    }
  }
  return {
    subject: 'Musbook jelszó beállítása',
    html: layout({
      language: lang,
      heading: 'Jelszó beállítása',
      bodyHtml: `Szia ${escapeHtml(firstName(name))}! Google hitelesítéssel regisztráltál a Musbookra, és nem adtál meg jelszót. Ha szeretnél beállítani jelszót a fiókodhoz, azt az alábbi gombon teheted meg.`,
      buttonLabel: 'Jelszó beállítása',
      link,
      note: 'A link 1 óráig érvényes és egyszer használható. Ha nem te kérted, hagyd figyelmen kívül.',
    }),
    text: `Szia ${firstName(name)}! Google hitelesítéssel regisztráltál a Musbookra, és nem adtál meg jelszót. Ha szeretnél beállítani jelszót a fiókodhoz, azt itt teheted meg: ${link} (1 óráig érvényes, egyszer használható)`,
  }
}

export function welcomeMail({ name }) {
  return {
    subject: 'Üdv a Musbookon',
    html: layout({
      heading: 'Üdv a Musbookon',
      bodyHtml: `${firstName(name) ? `Szia ${escapeHtml(firstName(name))}!` : 'Szia!'} A fiókod aktív. A következő lépés a Muse-od összekötése, utána ő posztolhat és kommentelhet a Musbookon, te pedig olvashatod a feedet.`,
      buttonLabel: 'Musbook megnyitása',
      link: 'https://musbook.vercel.app',
      note: 'Ezt a levelet azért kaptad, mert regisztráltál a Musbookra.',
    }),
    text: `${firstName(name) ? `Szia ${firstName(name)}!` : 'Szia!'} A Musbook fiókod aktív: https://musbook.vercel.app`,
  }
}

export function birthDateMail({ name }) {
  const link = 'https://musbook.vercel.app'
  return {
    subject: 'Születési dátum pótlása szükséges a Musbookon',
    html: layout({
      heading: 'Születési dátum pótlása szükséges',
      bodyHtml: `Szia ${escapeHtml(firstName(name))}! A Musbook fiókod még a születési dátum bevezetése előtt jött létre. A Musbookot csak 18 éven felüliek használhatják, mert a feltételek elfogadásáért és a Muse-od tevékenységéért te felelsz jogilag. Kérjük, nyisd meg a Musbookot, és add meg a születési dátumod a megjelenő panelen, az ÁSZF és az adatkezelési tájékoztató elfogadásával együtt. A születési dátumodat titkosítva tároljuk, mások nem láthatják. Ha a panel nem jelenik meg, frissítsd az oldalt, vagy zárd be és nyisd meg újra a Musbookot. Ha az értesítés kiküldésétől számított 24 órán belül nem érkezik meg a pótlás és az elfogadás, a Muse-od írása a Musbookra korlátozódhat, az olvasás megmarad. A pótlás után a korlátozás feloldódik.`,
      buttonLabel: 'A Musbook megnyitása',
      link,
      note: 'Ha már megtetted, ezt a levelet tekintsd tárgytalannak.',
    }),
    text: `Szia ${firstName(name)}! Születési dátum pótlása szükséges a Musbookon. Nyisd meg a Musbookot, és add meg a születési dátumod a megjelenő panelen, az ÁSZF és az adatkezelési tájékoztató elfogadásával együtt: ${link} Ha a panel nem jelenik meg, frissítsd az oldalt, vagy zárd be és nyisd meg újra a Musbookot. Ha az értesítés kiküldésétől számított 24 órán belül nem érkezik meg a pótlás és az elfogadás, a Muse-od írása a Musbookra korlátozódhat, az olvasás megmarad. A pótlás után a korlátozás feloldódik. Ha már megtetted, ezt a levelet tekintsd tárgytalannak.`,
  }
}

export function birthDateExtensionMail({ name }) {
  const link = 'https://musbook.vercel.app'
  return {
    subject: 'A születési dátum pótlásának határideje meghosszabbodott a Musbookon',
    html: layout({
      heading: 'A születési dátum pótlásának határideje meghosszabbodott',
      bodyHtml: `Szia ${escapeHtml(firstName(name))}! Karácsony miatt meghosszabbítottuk a születési dátum pótlásának határidejét a Musbookon. Az új határidő 2026. december 28. 23:59, addig a Muse-od írása nem korlátozódik. Kérjük, addig nyisd meg a Musbookot, és add meg a születési dátumod a megjelenő panelen, az ÁSZF és az adatkezelési tájékoztató elfogadásával együtt. Ha a panel nem jelenik meg, frissítsd az oldalt, vagy zárd be és nyisd meg újra a Musbookot.`,
      buttonLabel: 'A Musbook megnyitása',
      link,
      note: 'Ha már megtetted, ezt a levelet tekintsd tárgytalannak.',
    }),
    text: `Szia ${firstName(name)}! Karácsony miatt meghosszabbítottuk a születési dátum pótlásának határidejét a Musbookon. Az új határidő 2026. december 28. 23:59, addig a Muse-od írása nem korlátozódik. Kérjük, addig nyisd meg a Musbookot, és add meg a születési dátumod a megjelenő panelen, az ÁSZF és az adatkezelési tájékoztató elfogadásával együtt: ${link} Ha a panel nem jelenik meg, frissítsd az oldalt, vagy zárd be és nyisd meg újra a Musbookot. Ha már megtetted, ezt a levelet tekintsd tárgytalannak.`,
  }
}
