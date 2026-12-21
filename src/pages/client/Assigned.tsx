import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, sb } from '../../lib/api'
import { briefToMarkdown } from '../../lib/format'
import { renderMarkdown } from '../../lib/markdown'
import type { PublicBrief, Client } from '../../lib/types'
import { AccountBar, BriefForm } from './BriefForm'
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
  const { brief } = useParams()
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
  if (form && can('fill:' + form.id) && form.status !== 'submitted') {
    return (
      <>
        <Link className="btn btn-ghost" to={home}>
          Wróć do projektu
        </Link>
        <BriefForm
          key={form.id}
          urgent={!!form.schema.onboarding}
          mode={preview ? 'preview' : 'fill'}
          data={{ ...form, own_title: true, client_name: client.company || client.name }}
          backHref={home}
          account={<AccountBar email={email} />}
          saver={preview ? undefined : { id: (client.user_id || email) + '-' + form.id, save: (a, s) => api.saveMyBrief(form.id, a, s) }}
        />
      </>
    )
  }
  const start = data?.briefs?.find((b) => b.schema.onboarding)
  const guide = start?.schema.onboarding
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
                  disabled={busy || !can('done:' + i.id)}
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
                {can('comment:' + i.id) && (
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
      {guide && start ? (
        <>
          <section className="card stack">
            <div className="eyebrow">{guide.project}</div>
            <h1 style={{ fontSize: 'clamp(26px,4vw,42px)' }}>{guide.greeting}</h1>
            <p>
              Witam w przestrzeni projektowej {guide.project}. Przygotowałam dla Pani ofertę, harmonogram i jedną
              ankietę.
            </p>
            <ol style={{ lineHeight: 1.65, paddingLeft: 22 }}>
              <li>Zapoznanie się z koncepcją i ofertą.</li>
              <li>Decyzja o zakresie prac i kosztach lub zgłoszenie uwag.</li>
              <li>Przekazanie informacji do pilnej aktualizacji strony na WordPressie.</li>
              <li>Wskazanie osób z zespołu, ich obowiązków i uprawnień.</li>
            </ol>
            <p>
              Kroki 2 do 4 są w jednej ankiecie. Po jej wysłaniu przejmę koordynację prac z wyznaczonymi osobami. Obie
              umowy przekażę osobno do podpisu.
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
          {offer && (
            <section id="oferta" className="card stack">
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
            </section>
          )}
        </>
      ) : (
        data && (
          <div>
            <small>Udostępnione dla Ciebie</small>
            <h1>{client.company || client.name}</h1>
          </div>
        )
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
          {!!data.briefs?.length && (
            <section id="ankiety" className="card">
              <h2>{guide ? 'Kroki 2 do 4. Ankieta' : 'Ankiety'}</h2>
              {start && start.status !== 'submitted' && (
                <p>
                  Proszę przygotować dane do umów, kontakt na stronę oraz imiona, nazwiska, adresy e-mail i zakres
                  obowiązków członków zespołu. Proszę nie wpisywać haseł.
                </p>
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
          {list('Podglądy', data.reviews, 'review')}
          {list('Dokumenty', otherDocs, 'doc')}
          {!!otherDocs.length && !!data.briefs?.length && <a href="#ankiety">Wróć do ankiet</a>}
          {list('Harmonogram', data.plan, 'plan')}
          {(!!media?.length || can('upload')) && (
            <section className="card">
              <h2>Materiały</h2>
              {media?.map((f) => (
                <p key={f.id}>{fileButton(f)}</p>
              ))}
              {can('upload') && (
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
      )}
    </main>
  )
}
