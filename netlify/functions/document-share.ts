// Udostępnienie dokumentu klientowi z powiadomieniem e-mail i linkiem prosto do dokumentu.
// Wywołuje tylko zalogowana administratorka z panelu. Wysyłka przez Resend (RESEND_API_KEY, NOTIFY_FROM).
import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'

const json = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

type DocRow = { id: string; title: string; note: string | null; client_id: string; case_id: string | null; requires_acceptance: boolean; accepted_at: string | null; visible: boolean }
type ClientRow = { slug: string; email: string | null; login_email: string | null; address_form: string | null; salutation: string | null }

export const handler: Handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Metoda niedozwolona' })
  const key = process.env.RESEND_API_KEY
  const from = process.env.NOTIFY_FROM
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const anon = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !anon) return json(500, { error: 'Brak konfiguracji Supabase.' })
  if (!key || !from) return json(500, { error: 'Wysyłka e-maili nie jest skonfigurowana: ustaw RESEND_API_KEY i NOTIFY_FROM w Netlify.' })

  const token = (event.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return json(401, { error: 'Brak logowania.' })
  const db = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } } })
  const { data: isAdmin } = await db.rpc('is_admin')
  if (!isAdmin) return json(403, { error: 'Brak uprawnień.' })

  let docId = ''
  let message = ''
  let test = false
  let pickedTo = ''
  let greetName: string | null = null
  try {
    const b = JSON.parse(event.body || '{}') as { documentId?: string; message?: string; test?: boolean; to?: string; salutation?: string }
    docId = b.documentId || ''
    message = (b.message || '').trim().slice(0, 2000)
    test = b.test === true
    pickedTo = (b.to || '').trim().toLowerCase()
    if (typeof b.salutation === 'string') greetName = b.salutation.trim().slice(0, 60)
  } catch {
    return json(400, { error: 'Nieprawidłowe dane.' })
  }
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return json(400, { error: 'Nieprawidłowy dokument.' })

  const { data: d } = await db.from('client_documents').select('id, title, note, client_id, case_id, requires_acceptance, accepted_at, visible').eq('id', docId).single<DocRow>()
  if (!d) return json(404, { error: 'Nie znaleziono dokumentu.' })
  const { data: cl } = await db.from('clients').select('slug, email, login_email, address_form, salutation').eq('id', d.client_id).single<ClientRow>()
  if (!cl) return json(404, { error: 'Nie znaleziono klienta.' })
  // adresat: adres logowania albo adres kontaktowy klienta (np. osoby, która prowadzi sprawę), nigdy dowolny inny
  const known = [cl.login_email, cl.email].filter(Boolean) as string[]
  if (!known.length) return json(400, { error: 'Klient nie ma adresu e-mail. Uzupełnij go w danych klienta.' })
  const clientTo = pickedTo ? known.find((a) => a.toLowerCase() === pickedTo) : known[0]
  if (!clientTo) return json(400, { error: 'Ten adres nie należy do klienta.' })
  // test: ten sam e-mail co dla klienta, ale do administratorki; dokument zostaje w obecnym stanie
  const to = test ? process.env.NOTIFY_EMAIL || 'n.e.jaskiewicz@gmail.com' : clientTo

  // najpierw udostępnienie, żeby link z e-maila od razu działał
  if (!test && !d.visible) {
    const { error } = await db.from('client_documents').update({ visible: true, updated_at: new Date().toISOString() }).eq('id', d.id)
    if (error) return json(500, { error: `Nie udało się udostępnić dokumentu: ${error.message}` })
  }

  const site = (process.env.VITE_SITE_URL || process.env.URL || '').replace(/\/$/, '')
  const link = d.case_id ? `${site}/${cl.slug}/sprawy?sprawa=${d.case_id}&dokument=${d.id}` : `${site}/${cl.slug}/dokumenty?dokument=${d.id}`
  const { subject, html, text } = renderDocumentShare({
    form: cl.address_form, salutation: greetName ?? cl.salutation, title: d.title, note: d.note, message,
    toAccept: d.requires_acceptance && !d.accepted_at, login: clientTo === cl.login_email ? clientTo : '', link, site,
  })

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, reply_to: process.env.NOTIFY_EMAIL || undefined, subject: test ? `[TEST] ${subject}` : subject, html, text }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    const shared = !test && !d.visible ? 'Dokument jest już udostępniony, ale n' : 'N'
    return json(502, { error: `${shared}ie udało się wysłać e-maila (${res.status}). ${detail.slice(0, 200)}` })
  }
  return json(200, { ok: true, to })
}

/** Treść e-maila zależna od formy zwracania się do klienta (na Ty albo oficjalnie), w tym samym układzie co powiadomienie o sprawie. */
export function renderDocumentShare(p: {
  form: string | null
  salutation: string | null
  title: string
  /** notatka dla klienta zapisana przy dokumencie */
  note: string | null
  /** dodatkowa wiadomość wpisana przy wysyłce */
  message: string
  toAccept: boolean
  /** adres logowania; pusty, gdy e-mail idzie na adres kontaktowy (adresat zna swój sposób logowania) */
  login: string
  link: string
  site?: string
}) {
  const ty = p.form === 'ty'
  const pron = p.form === 'pani' ? 'Pani' : p.form === 'pan' ? 'Pana' : 'Państwa'
  const sal = (p.salutation || '').trim()
  const para = (s: string) => esc(s).replace(/\n/g, '<br>')
  const site = (p.site || 'https://nafu-design.com').replace(/\/$/, '')

  const subject = ty
    ? `${sal ? `${sal}, n` : 'N'}owy dokument ${p.toAccept ? 'do akceptacji' : 'w panelu'}: ${p.title}`
    : `Dokument ${p.toAccept ? `do ${pron} akceptacji` : `dla ${pron}`}: ${p.title}`
  const greet = ty ? (sal ? `Cześć ${esc(sal)}!` : 'Cześć!') : `Dzień dobry${sal ? ` ${esc(sal)}` : ''},`
  const intro = ty
    ? `W Twojej strefie klienta NAFU udostępniłam Ci nowy dokument.${p.toAccept ? ' Przeczytaj go, a jeśli wszystko się zgadza, kliknij „Akceptuję” na górze dokumentu.' : ''}`
    : `w strefie klienta NAFU Design udostępniłam ${pron} nowy dokument.${p.toAccept ? ` Proszę o zapoznanie się z nim i, jeśli wszystko się zgadza, kliknięcie „Akceptuję” na górze dokumentu.` : ''}`
  const cta = 'Otwórz dokument'
  const outro = ty
    ? `Dokument możesz też pobrać jako PDF.${p.login ? ` Logujesz się adresem ${esc(p.login)}.` : ''}`
    : `Dokument można również pobrać jako PDF.${p.login ? ` Proszę zalogować się adresem ${esc(p.login)}.` : ''}`
  const signHtml = ty
    ? '<span style="font-size:15px;color:#0d2830">Pozdrawiam,</span><br><strong style="font-size:16px;color:#0d2830">Nat</strong>'
    : '<span style="font-size:15px;color:#0d2830">Z pozdrowieniami,</span><br><strong style="font-size:16px;color:#0d2830">Natalia Jaśkiewicz</strong><br><span style="font-size:13px;color:#587079">NAFU Design</span>'

  const F = "font-family:'DM Sans',Arial,Helvetica,sans-serif"
  const pill = p.toAccept
    ? '<span style="display:inline-block;padding:4px 12px;border-radius:999px;background:#fdf4e1;color:#9a6700;font-size:13px;font-weight:700;letter-spacing:.2px">Czeka na akceptację</span>'
    : ''

  const html = `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>${esc(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;700&display=swap" rel="stylesheet"></head>
<body style="margin:0;padding:0;background:#eef4f6">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(p.title)}${p.toAccept ? ' · czeka na akceptację' : ''}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef4f6">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">

<tr><td style="background:#072129;border-radius:18px 18px 0 0;padding:26px 32px">
  <img src="${site}/brand/email/logo.png" width="120" alt="NAFU design" style="display:block;border:0;height:auto">
  <div style="${F};margin-top:14px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#02afca;font-weight:700">Strefa klienta</div>
</td></tr>

<tr><td style="background:#ffffff;padding:32px;${F};font-size:15px;line-height:1.6;color:#0d2830">
  <p style="margin:0 0 14px;font-size:18px;font-weight:700">${greet}</p>
  <p style="margin:0 0 22px">${intro}</p>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4fafb;border:1px solid #d9ecf0;border-left:4px solid #02afca;border-radius:12px">
  <tr><td style="padding:18px 20px;${F}">
    ${pill ? `<div style="margin-bottom:10px">${pill}</div>` : ''}
    <div style="font-size:19px;font-weight:700;line-height:1.35;color:#072129">${esc(p.title)}</div>
    ${p.note ? `<div style="margin-top:10px;font-size:14.5px;line-height:1.6;color:#3b5560">${para(p.note)}</div>` : ''}
  </td></tr></table>

  ${p.message ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px"><tr>
    <td width="52" valign="top" style="padding-right:12px"><img src="${site}/brand/email/natalia.png" width="44" height="44" alt="Natalia" style="display:block;border-radius:50%;border:0"></td>
    <td valign="top" style="background:#e6f7fa;border-radius:4px 14px 14px 14px;padding:14px 16px;${F};font-size:15px;line-height:1.6;color:#0d2830">${para(p.message)}</td>
  </tr></table>` : ''}

  <table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 8px"><tr>
    <td style="border-radius:999px;background:#0a7189">
      <a href="${p.link}" style="display:inline-block;padding:14px 30px;${F};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px">${cta} &rarr;</a>
    </td></tr></table>
  <p style="margin:0 0 26px;font-size:13px;line-height:1.55;color:#587079">${outro}</p>

  <table role="presentation" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3ecef;padding-top:20px;width:100%"><tr>
    <td width="60" valign="middle" style="padding-top:20px"><img src="${site}/brand/email/natalia.png" width="48" height="48" alt="" style="display:block;border-radius:50%;border:0"></td>
    <td valign="middle" style="padding-top:20px;${F};line-height:1.4">${signHtml}</td>
  </tr></table>
</td></tr>

<tr><td style="background:#ffffff;border-radius:0 0 18px 18px;padding:0 32px 26px;${F};font-size:12px;line-height:1.5;color:#8aa0a7">
  NAFU Design · <a href="${site}" style="color:#0a7189;text-decoration:none">nafu-design.com</a><br>
  ${ty ? 'Ta wiadomość dotyczy współpracy przy Twoim projekcie. Odpowiedz na nią, a trafi bezpośrednio do mnie.' : 'Wiadomość dotyczy współpracy przy projekcie. Odpowiedź na nią trafi bezpośrednio do mnie.'}
</td></tr>

</table></td></tr></table>
</body></html>`

  const strip = (x: string) => x.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  const text = [
    strip(greet), '', strip(intro), '', p.title + (p.toAccept ? '\nCzeka na akceptację' : ''),
    p.note ? `\n${p.note}` : '', p.message ? `\n${p.message}` : '',
    '', `${cta}: ${p.link}`, '', strip(outro), '', ty ? 'Pozdrawiam,\nNat' : 'Z pozdrowieniami,\nNatalia Jaśkiewicz\nNAFU Design',
  ].join('\n').replace(/\n{3,}/g, '\n\n')

  return { subject, html, text }
}
