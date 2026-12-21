import { useEffect, useState } from 'react'
import { Link, useParams, useLocation } from 'react-router-dom'
import { api, sb } from '../../lib/api'
import { briefToMarkdown } from '../../lib/format'
import { renderMarkdown } from '../../lib/markdown'
import type { PublicBrief, Client } from '../../lib/types'
import { AccountBar, BriefForm } from './BriefForm'
import { ClientChrome } from './ClientArea'
import { surveyProgress } from '../../lib/format'
import Messages from '../../workspace/Messages'
import { Loading } from '../../components/ui'

type Item = {
  id: string
  title: string
  text?: string
  file?: string
  path?: string
  url?: string
  comments?: string[]
  due?: string
  done?: boolean
  status?: string
}
type Survey = PublicBrief & { id: string; slug: string }
type Data = {
  rights: string[]
  briefs: Survey[] | null
  plan: Item[] | null
  docs: Item[] | null
  files: Item[] | null
  reviews: Item[] | null
  tasks: Item[] | null
}
export default function Assigned({ client, email, preview }: { client: Client; email: string; preview: boolean }) {
  const { hash } = useLocation()
  const { brief } = useParams()
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [brief, hash])
  const [data, set] = useState<Data>(),
    [message, notify] = useState(''),
    [busy, lock] = useState(false)
  const home = '/' + client.slug
  async function load() {
    const { data, error } = await sb().rpc('assigned_items')
    if (error) {
      set(undefined)
      notify('Dostęp do projektu zmienił się. Odśwież stronę lub zaloguj się ponownie.')
      return
    }
    set(data)
  }
  useEffect(() => {
    void load()
    const refresh = () => void load()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [client.id, brief])
  async function perform(fn: () => Promise<void>) {
    lock(true)
    notify('')
    try {
      await fn()
    } catch (e) {
      notify((e as Error).message || 'Nie udało się wykonać operacji.')
    } finally {
      lock(false)
    }
  }
  async function act(action: string, id: string, value: string) {
    const { error } = await sb().rpc('assigned_action', { p_action: action, p_id: id, p_value: value })
    if (error) throw error
    await load()
    notify(action === 'upload' ? 'Przesłano plik.' : 'Zapisano.')
  }
  const can = (k: string) => data?.rights.includes(k)
  const form = data?.briefs?.find((b) => b.slug === brief)
  const phaseTwo = form?.schema.onboarding?.unlockedAt
  const formSchema = phaseTwo && form ? { ...form.schema, sections: form.schema.sections.slice(1) } : form?.schema
  if (form && formSchema && can('fill:' + form.id) && form.status !== 'submitted') {
    return (
      <>
        <Link className="btn btn-ghost" to={home}>
          Wróć do projektu
        </Link>
        <BriefForm
          key={form.id + hash}
          initialSection={
            form.schema.onboarding && hash === '#zespol'
              ? form.schema.sections.find((s) => s.questions.some((q) => q.type === 'repeater'))?.id
              : undefined
          }
          urgent={!!form.schema.onboarding}
          mode={preview ? 'preview' : 'fill'}
          data={{ ...form, schema: formSchema, own_title: true, client_name: client.company || client.name }}
          backHref={home}
          account={<AccountBar email={email} />}
          saver={
            preview
              ? undefined
              : { id: (client.user_id || email) + '-' + form.id, save: (a, s) => api.saveMyBrief(form.id, a, s) }
          }
        />
      </>
    )
  }
  const start = data?.briefs?.find((b) => b.schema.onboarding)
  const guide = start?.schema.onboarding
  const locked = !!guide?.pending?.length
  const offer = data?.docs?.find((d) => d.id === guide?.offer)
  const otherDocs = data?.docs?.filter((d) => d !== offer) ?? []
  function fileButton(f?: Item) {
    if (!f) return null
    if (f.path)
      return (
        <button
          disabled={busy}
          className="btn btn-sm"
          onClick={() =>
            perform(async () => {
              const { data, error } = await sb().storage.from('client-files').download(f.path!)
              if (error) throw error
              const a = document.createElement('a')
              a.href = URL.createObjectURL(data)
              a.download = f.title
              a.click()
              setTimeout(() => URL.revokeObjectURL(a.href), 60000)
            })
          }
        >
          Pobierz: {f.title}
        </button>
      )
    if (f.url && /^https?:\/\//i.test(f.url))
      return (
        <a target="_blank" rel="noopener noreferrer" href={f.url}>
          {f.title}
        </a>
      )
    return null
  }
  const list = (title: string, items: Item[] | null, kind: string) =>
    items?.length ? (
      <section id={kind} className="card">
        <h2>{title}</h2>
        {items.map((i, n) => (
          <article key={i.id || n} style={{ paddingBlock: 12, borderTop: '1px solid #ddd' }}>
            <h3>{i.title}</h3>
            {i.status && (
              <p>{i.status === 'current' ? 'W trakcie' : i.status === 'done' ? 'Zakończono' : 'Planowane'}</p>
            )}
            {i.due && <p>Termin: {new Date(i.due + 'T12:00:00').toLocaleDateString('pl-PL', { dateStyle: 'long' })}</p>}
            {kind === 'plan' && guide?.stages[i.title] && <p>{guide.stages[i.title]}</p>}
            {i.text &&
              (kind === 'doc' ? <div dangerouslySetInnerHTML={{ __html: renderMarkdown(i.text) }} /> : <p>{i.text}</p>)}
            {i.file && fileButton(data?.files?.find((f) => f.id === i.file))}
            {kind === 'task' && (
              <label>
                <input
                  type="checkbox"
                  checked={i.done}
                  disabled={preview || busy || !can('done:' + i.id)}
                  onChange={() => perform(() => act('done', i.id, i.done ? 'no' : 'yes'))}
                />{' '}
                Wykonane
              </label>
            )}
            {kind === 'review' && (
              <>
                {fileButton({ ...i, title: 'Otwórz podgląd' })}
                {i.comments?.map((t, j) => (
                  <p key={j}>{t}</p>
                ))}
                {!preview && can('comment:' + i.id) && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      const el = e.currentTarget
                      const body = String(new FormData(el).get('body')).trim()
                      if (body)
                        void perform(async () => {
                          await act('comment', i.id, body)
                          el.reset()
                        })
                    }}
                  >
                    <textarea name="body" aria-label="Komentarz" required maxLength={5000} />
                    <button disabled={busy} className="btn">
                      Dodaj komentarz
                    </button>
                  </form>
                )}
              </>
            )}
          </article>
        ))}
      </section>
    ) : null
  const media = data?.files?.filter((f) => can('file:' + f.id))
  const surveys = (
    <>
      {' '}
      {!!data?.briefs?.length && (
        <section id="ankiety" className="card">
          <h2>
            {guide ? (locked ? 'Etap 1 z 2 · Decyzje i rozliczenia' : 'Etap 2 z 2 · Zapowiedź i zespół') : 'Ankiety'}
          </h2>
          {start && start.status !== 'submitted' && (
            <p>
              {locked
                ? 'Proszę przeczytać ofertę i obie umowy, przekazać decyzję i wybrać sposób fakturowania. Dane zespołu zostaną odblokowane po podpisaniu umów i uzgodnieniu warunków powierzenia.'
                : 'Proszę przygotować kontakt na stronę oraz imiona, nazwiska, adresy e-mail i zakres obowiązków członków zespołu.'}{' '}
              Proszę nie wpisywać haseł.
            </p>
          )}
          {locked && start?.status === 'submitted' && (
            <p>Decyzje przekazane. Po podpisaniu obu umów oraz uzgodnieniu dostawców i zabezpieczeń otworzę etap 2.</p>
          )}
          {start && guide?.unlockedAt && start.status !== 'submitted' && (
            <details>
              <summary>Decyzje z pierwszego etapu</summary>
              <div style={{ whiteSpace: 'pre-wrap' }}>
                {briefToMarkdown('Decyzje', { sections: start.schema.sections.slice(0, 1) }, start.answers, {
                  includeEmpty: true,
                })}
              </div>
            </details>
          )}
          {data.briefs.map((b) =>
            can('fill:' + b.id) && b.status !== 'submitted' ? (
              <p key={b.id}>
                <Link className={b === start ? 'btn btn-primary' : undefined} to={home + '/' + b.slug}>
                  {b === start ? '' : b.title + ' · '}{' '}
                  {b.status === 'in_progress' ? 'Kontynuuj ankietę' : 'Rozpocznij ankietę'}
                </Link>
              </p>
            ) : (
              <details key={b.id} open={b.slug === brief}>
                <summary>
                  {b.title} · {b.status === 'submitted' ? 'Wysłano. Zobacz odpowiedzi' : 'Podgląd'}
                </summary>
                <div style={{ whiteSpace: 'pre-wrap' }}>
                  {briefToMarkdown(b.title, b.schema, b.answers, { includeEmpty: true })}
                </div>
              </details>
            ),
          )}
        </section>
      )}
    </>
  )
  const materials = (
    <>
      {' '}
      {(!!media?.length || can('upload')) && (
        <section className="card">
          <h2>Materiały</h2>
          {media?.map((f) => (
            <p key={f.id}>{fileButton(f)}</p>
          ))}
          {!preview && can('upload') && (
            <label>
              Prześlij plik do projektu
              <input
                type="file"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  void perform(async () => {
                    if (f.name.length > 255) throw new Error('Skróć nazwę pliku.')
                    const id = crypto.randomUUID()
                    const { error } = await sb()
                      .storage.from('client-files')
                      .upload([client.id, 'media', client.user_id, id].join('/'), f)
                    if (error) throw error
                    await act('upload', id, f.name)
                  })
                }}
              />
            </label>
          )}
        </section>
      )}
    </>
  )
  if (data && guide && start) {
    const sections: Array<[string, string]> = [['', 'Pulpit']]
    if (offer) sections.push(['projekt', guide.project], ['oferta', 'Oferta i kosztorys'])
    if (data.plan?.length) sections.push(['plan', 'Harmonogram'])
    sections.push(['ankiety', 'Ankiety'], ['doc', 'Umowy i dokumenty'])
    if (offer) sections.push(['rozliczenia', 'Rozliczenia'])
    sections.push(
      ['zespol', 'Zespół i uprawnienia'],
      ['media', 'Materiały i podglądy'],
      ['wiadomosci', 'Wiadomości'],
      ['konto', 'Moje konto'],
    )
    if (!can('chat'))
      sections.splice(
        sections.findIndex(([key]) => key === 'wiadomosci'),
        1,
      )
    const tab = sections.find(([key]) => key === hash.slice(1))?.[0] ?? ''
    const sent = start.status === 'submitted'
    const progress = surveyProgress(
      guide.unlockedAt ? { sections: start.schema.sections.slice(1) } : start.schema,
      start.answers ?? {},
    )
    const chapters = offer?.text?.split(/^## /m).filter(Boolean) ?? []
    const excerpt = (body: string) => (
      <div className="owner-copy" dangerouslySetInnerHTML={{ __html: renderMarkdown(body) }} />
    )
    const people = start.schema.sections.flatMap((s) => s.questions).find((q) => q.type === 'repeater')
    const rows = people && start.answers?.[people.id]
    const deadlines = (
      <section className="card stack">
        <h2>Zapowiedź na WordPressie</h2>
        {guide.dates.map((date) => (
          <p key={date}>{date}</p>
        ))}
      </section>
    )
    return (
      <ClientChrome client={client} email={email} sections={sections}>
        <div className="ws owner-space">
          {message && <div role="status">{message}</div>}
          {tab === '' && (
            <>
              <section className="card stack">
                <div className="eyebrow">{guide.project}</div>
                <h2 style={{ fontSize: 'clamp(26px,4vw,42px)' }}>{guide.greeting}</h2>
                <p>
                  Witam w przestrzeni projektowej {guide.project}. Przygotowałam dla Pani ofertę, harmonogram i jedną
                  ankietę.
                </p>
                <div className="owner-status">
                  <strong>
                    {locked ? 'Etap 1 z 2' : 'Etap 2 z 2'} ·{' '}
                    {sent ? 'Odpowiedzi wysłane' : progress.done ? 'W trakcie' : 'Pilne'}
                  </strong>
                  <span>
                    Uzupełnione pytania: {progress.done} z {progress.total}
                  </span>
                  <progress max={progress.total || 1} value={progress.done} />
                </div>
                {!sent && (
                  <ol style={{ lineHeight: 1.65, paddingLeft: 22 }}>
                    <li>Zapoznanie się z koncepcją i ofertą.</li>
                    <li>Decyzja o zakresie i kosztach, wybór sposobu fakturowania lub zgłoszenie uwag.</li>
                    <li>Podpisanie obu umów oraz uzgodnienie dostawców i zabezpieczeń.</li>
                    <li>Po odblokowaniu etapu 2 przekazanie informacji do WordPressa, danych zespołu i uprawnień.</li>
                  </ol>
                )}
                <p>
                  {locked
                    ? sent
                      ? 'Dziękuję za decyzje. Po podpisaniu umów i uzgodnieniu zasad przetwarzania danych otworzę drugą część ankiety.'
                      : 'Na początek proszę wypełnić etap 1 bez danych pracowników i plików. Proszę zapoznać się z projektami w zakładce '
                    : sent
                      ? 'Dziękuję. Przejmuję koordynację prac ze wskazanymi osobami.'
                      : 'Proszę dokończyć ankietę. Pierwsze decyzje są zapisane.'}
                  {locked && !sent && <a href="#doc">Umowy i dokumenty</a>}
                </p>
                <div className="row">
                  {offer && (
                    <a className="btn btn-primary" href="#oferta">
                      Krok 1. Oferta
                    </a>
                  )}
                  <a className="btn" href="#ankiety">
                    Ankieta
                  </a>
                  {!!data?.plan?.length && (
                    <a className="btn" href="#plan">
                      Harmonogram
                    </a>
                  )}
                </div>
              </section>

              {deadlines}
              {list('Zadania', data.tasks, 'task')}
            </>
          )}
          {tab === 'projekt' && offer && (
            <section className="card stack">
              <h2>Koncepcja projektu</h2>
              {excerpt((chapters[0] ?? '').split('### ')[0].split('\n').slice(1).join('\n'))}
              <div className="owner-story">
                {chapters[0]
                  ?.split('### ')
                  .slice(1, 4)
                  .map((part, i) => (
                    <article key={part}>
                      <strong>0{i + 1}</strong>
                      {excerpt('### ' + part)}
                    </article>
                  ))}
              </div>
              {chapters[2] && excerpt('## ' + chapters[2])}
              <div>
                <a className="btn btn-primary" href="#oferta">
                  Oferta i kosztorys
                </a>
              </div>
            </section>
          )}
          {tab === 'oferta' && (
            <>
              {offer && (
                <section className="card stack">
                  <h2>1. Koncepcja i oferta</h2>
                  <p>{start.schema.sections[0]?.description}</p>
                  <h3>Terminy zapowiedzi na WordPressie</h3>
                  {guide.dates.map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                  {offer.text && (
                    <>
                      <details>
                        <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Czytaj pełną ofertę</summary>
                        <div
                          style={{ lineHeight: 1.65 }}
                          dangerouslySetInnerHTML={{
                            __html: renderMarkdown(offer.text.replace('na stronie 2', 'w części „Tym razem o nas”')),
                          }}
                        />
                      </details>
                      <div>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() =>
                            perform(async () => (await import('./offerPdf')).offerPdf(offer.title, offer.text!))
                          }
                        >
                          Pobierz ofertę PDF
                        </button>
                      </div>
                    </>
                  )}
                  {offer.file && fileButton(data?.files?.find((f) => f.id === offer.file))}
                  <div className="row">
                    <a className="btn btn-primary" href="#ankiety">
                      {sent ? 'Zobacz odpowiedzi' : 'Przejdź do ankiety'}
                    </a>
                    <a href="#rozliczenia">Rozliczenia</a>
                  </div>
                </section>
              )}
            </>
          )}
          {tab === 'plan' && (
            <>
              {deadlines}
              {list('Harmonogram projektu', data.plan, 'plan')}
            </>
          )}
          {tab === 'ankiety' && surveys}
          {tab === 'doc' && (
            <>
              <section className="card stack">
                <h2>Umowy i dokumenty</h2>
                {offer && <a href="#oferta">{offer.title} · podgląd i PDF</a>}
                {!otherDocs.length && (
                  <p>
                    Umowę o wykonanie strony i umowę powierzenia przekażę osobno do podpisu. Wysłanie ankiety nie
                    zastępuje podpisania umów.
                  </p>
                )}
              </section>
              {otherDocs.length > 0 && (
                <p>
                  Projekty umów są do uzgodnienia. Otwarcie lub pobranie dokumentu nie oznacza jego akceptacji.{' '}
                  {can('chat') && <a href="#wiadomosci">Przekaż uwagi w wiadomości</a>}
                </p>
              )}
              {otherDocs.map((d) => (
                <section key={d.id} className="card stack">
                  <h3>{d.title}</h3>
                  {d.text && (
                    <>
                      <details>
                        <summary>Czytaj dokument</summary>
                        {excerpt(d.text)}
                      </details>
                      <div>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => perform(async () => (await import('./offerPdf')).offerPdf(d.title, d.text!))}
                        >
                          Pobierz PDF
                        </button>
                      </div>
                    </>
                  )}
                  {d.file && fileButton(data.files?.find((f) => f.id === d.file))}
                </section>
              ))}
            </>
          )}
          {tab === 'rozliczenia' && offer && (
            <section className="card stack">
              <h2>Rozliczenia</h2>
              <p>{start.schema.sections[0]?.description}</p>
              {chapters
                .find((c) => c.startsWith('Plan i budżet'))
                ?.split('### ')
                .slice(1, 4)
                .map((c) => (
                  <article key={c}>{excerpt('### ' + c)}</article>
                ))}
              <p>
                Sposób fakturowania nie zmienia harmonogramu trzech wpłat. Numer rachunku znajduje się w § 5 umowy
                głównej.
              </p>
              <p>
                Preferencja fakturowania:{' '}
                {typeof start.answers?.billing_preference === 'string'
                  ? start.answers.billing_preference
                  : 'do wskazania w etapie 1'}
              </p>
              <a href="#ankiety">Dane do faktury w ankiecie</a>
            </section>
          )}
          {tab === 'zespol' && (
            <section className="card stack">
              <h2>Zespół i uprawnienia</h2>
              <p>
                {locked
                  ? 'Dane zespołu można przekazać dopiero po podpisaniu obu umów, uzgodnieniu dostawców i zabezpieczeń oraz odblokowaniu etapu 2 przez NAFU.'
                  : 'Proszę podać imię, nazwisko, służbowy e-mail, zakres współpracy i uprawnienia każdej osoby. W ostatniej części ustalimy dostęp osoby odpowiedzialnej za oprawę wizualną.'}
              </p>
              <p>
                Wskazanie osoby nie tworzy konta. Uprawnienia nadaję osobno po ustaleniu zakresu. Oferta i rozliczenia
                pozostają domyślnie prywatne.
              </p>
              {Array.isArray(rows) &&
                rows.map(
                  (row, i) =>
                    typeof row === 'object' && (
                      <article key={i}>
                        <h3>
                          {row.f0} {row.f1}
                        </h3>
                        {people?.fields?.slice(2).map(
                          (f) =>
                            row[f.id] && (
                              <p key={f.id}>
                                <strong>{f.label}</strong>
                                <br />
                                {row[f.id]}
                              </p>
                            ),
                        )}
                      </article>
                    ),
                )}
              <div>
                {!locked && !sent && can('fill:' + start.id) ? (
                  <Link className="btn btn-primary" to={home + '/' + start.slug + '#zespol'}>
                    Przejdź do danych zespołu
                  </Link>
                ) : (
                  <a href="#ankiety">Zobacz ankietę</a>
                )}
              </div>
            </section>
          )}
          {tab === 'media' && (
            <>
              <section className="card stack">
                <h2>Materiały i podglądy</h2>
                {!media?.length && !data.reviews?.length && (
                  <p>
                    Nie ma jeszcze udostępnionych materiałów ani podglądów. Najpierw z zespołem wybierzemy realizacje z
                    archiwum. Moodboard i zdjęcia z nowej sesji dołączą później.
                  </p>
                )}
                <a href="#plan">Etapy projektu</a>
              </section>
              {materials}
              {list('Podglądy', data.reviews, 'review')}
            </>
          )}
          {tab === 'wiadomosci' && can('chat') && (
            <>
              <h2>Wiadomości</h2>
              {locked && (
                <p>
                  Do czasu uzgodnienia powierzenia proszę ograniczyć rozmowę do spraw umownych. Proszę nie przesyłać
                  danych zespołu, plików ani haseł.
                </p>
              )}
              <Messages clientId={client.id} isAdmin={false} scoped noFiles={locked} preview={preview} />
            </>
          )}
          {tab === 'konto' && (
            <section className="card stack">
              <h2>Moje konto</h2>
              <h3>{client.name}</h3>
              <span>
                {client.company} · {email}
              </span>
              <p>Hasło można zmienić przyciskiem „Zmień hasło” w nagłówku.</p>
              <h3>Zakres dostępu</h3>
              <ul>
                {can('chat') && <li>Wiadomości projektu i załączniki</li>}
                {data.plan?.length ? <li>Harmonogram projektu</li> : null}
                {data.docs?.map((d) => (
                  <li key={d.id}>{d.title} · odczyt</li>
                ))}
                {data.briefs?.map((b) => (
                  <li key={b.id}>
                    {b.title} ·{' '}
                    {b.status === 'submitted' ? 'wysłano' : can('fill:' + b.id) ? 'odczyt i wypełnianie' : 'odczyt'}
                  </li>
                ))}
              </ul>
              <a href="#zespol">Ustalenia dotyczące zespołu</a>
            </section>
          )}
        </div>
      </ClientChrome>
    )
  }
  return (
    <main className="wrap perm stack" style={{ paddingBlock: 32 }}>
      <div
        className="row brand-band"
        style={{ padding: 16, borderRadius: 16, flexWrap: 'wrap', justifyContent: 'space-between' }}
      >
        <Link to={home}>
          <img src="/brand/logo-outline.webp" alt="NAFU Design" className="logo" />
        </Link>
        <AccountBar email={email} />
      </div>
      {data && (
        <div>
          <small>Udostępnione dla Ciebie</small>
          <h1>{client.company || client.name}</h1>
        </div>
      )}
      <div role="status">{message}</div>
      {!data && !message && <Loading />}
      {data && (
        <>
          {!data.rights.length && <p>To konto nie ma jeszcze przypisanych materiałów. Skontaktuj się z NAFU Design.</p>}
          {!!otherDocs.length && !!data.briefs?.length && (
            <nav className="row" aria-label="Przejdź do sekcji">
              <a className="btn btn-sm" href="#doc">
                Dokumenty
              </a>
              <a className="btn btn-sm" href="#ankiety">
                Ankiety
              </a>
              {!!data.plan?.length && (
                <a className="btn btn-sm" href="#plan">
                  Harmonogram
                </a>
              )}
            </nav>
          )}
          {list('Zadania', data.tasks, 'task')}
          {can('chat') && (
            <section>
              <h2>Wiadomości</h2>
              <Messages clientId={client.id} isAdmin={false} scoped preview={preview} />
            </section>
          )}
          {surveys}
          {list('Podglądy', data.reviews, 'review')}
          {list('Dokumenty', otherDocs, 'doc')}
          {!!otherDocs.length && !!data.briefs?.length && <a href="#ankiety">Wróć do ankiet</a>}
          {list('Harmonogram', data.plan, 'plan')}
          {materials}
        </>
      )}
    </main>
  )
}
