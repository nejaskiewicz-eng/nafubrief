import { useEffect, useState } from 'react'
import { api, sb } from '../../lib/api'
import { isDemo } from '../../lib/supabase'
import type { Client } from '../../lib/types'

type Member = { id: string; email: string; main: boolean; rights: string[] | null }
type Option = { k: string; label: string }
type Model = { members: Member[]; options: Option[] }
const groups = [
  ['plan', 'Przebieg projektu'],
  ['chat','Wiadomości'],
  ['task', 'Zadania', 'done', 'Oznaczanie wykonania'],
  ['brief', 'Ankiety z odpowiedziami', 'fill', 'Edycja i wysłanie'],
  ['review', 'Podglądy z komentarzami', 'comment', 'Dodawanie komentarzy'],
  ['upload', 'Przesyłanie materiałów'],
  ['file', 'Wybrane media'],
  ['doc', 'Dokumenty i załączniki'],
]
export default function Permissions({ client }: { client: Client }) {
  const [model, set] = useState<Model>(),
    [id, select] = useState(''),
    [rights, change] = useState<string[]>([]),
    [full, setFull] = useState(false)
  const [busy, lock] = useState(false),
    [message, notify] = useState(''),
    [email, mail] = useState(''),
    [pass, password] = useState('')
  function choose(m?: Member) {
    select(m?.id || '')
    change(m?.rights || [])
    setFull(m?.rights === null)
    notify('')
  }
  async function refresh(user?: string, save = false, newEmail?: string) {
    const { data, error } = await sb().rpc('account_permissions', {
      p_client: client.id,
      ...(save
        ? { p_user: user, p_rights: full ? null : rights.filter((k) => model?.options.some((o) => o.k === k)) }
        : {}),
    })
    if (error) throw error
    const result = data as Model
    set(result)
    choose(result.members.find((m) => m.id === user || m.email === newEmail) || result.members[0])
  }
  async function run(fn: () => Promise<void>) {
    lock(true)
    notify('')
    try {
      await fn()
    } catch (e) {
      notify((e as Error).message || 'Nie udało się zapisać ustawień.')
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    if (!isDemo) void run(() => refresh())
  }, [client.id])
  if (isDemo) return <p>Uprawnienia wymagają połączenia z bazą.</p>
  const active = model?.members.find((m) => m.id === id)
  function toggle(k: string, other: string, write: boolean) {
    const keys = new Set(rights)
    if (keys.has(k)) {
      keys.delete(k)
      if (!write) keys.delete(other)
    } else {
      keys.add(k)
      if (write) keys.add(other)
    }
    change([...keys])
    notify('')
  }
  return (
    <div className="perm stack">
      <section className="card">
        <h2>Uprawnienia kont</h2>
        <p>
          Wybierz login i zaznacz dostępne elementy. Konto z ograniczeniami widzi tylko przypisane zasoby. Bez zaznaczeń
          dostęp do danych projektu jest wstrzymany.
        </p>
        <p className="muted">
          Podgląd ankiety zawiera odpowiedzi. Publiczne linki do samych pytań oraz wcześniej pobrane kopie są niezależne
          od tych ustawień.
        </p>
        {!client.user_id && (
          <p>Możesz ustawić uprawnienia przed utworzeniem głównego konta w zakładce „Ankiety i dostęp”.</p>
        )}
        {model && (
          <fieldset disabled={busy}>
            <div className="row">
              {model.members.map((m) => (
                <button
                  type="button"
                  className={'btn ' + (id === m.id ? '' : 'btn-ghost')}
                  key={m.id}
                  aria-pressed={id === m.id}
                  onClick={() => choose(m)}
                >
                  {m.email} · {m.main ? 'Główne' : 'Zespół'}
                </button>
              ))}
            </div>
            {active && (
              <>
                <h3>{active.email}</h3>
                <label>
                  <input
                    type="checkbox"
                    checked={full}
                    onChange={() => {
                      setFull(!full)
                      notify('')
                    }}
                  />{' '}
                  Pełny dostęp klienta
                </label>
                {full ? (
                  <p>
                    Obejmuje całą strefę klienta, w tym umowy, finanse, wiadomości, dostępy i zatwierdzanie. Odznacz,
                    aby ograniczyć konto.
                  </p>
                ) : (
                  <>
                    <p className="muted">
                      Bez dostępu do haseł, spraw i zatwierdzania. Włączenie wiadomości udostępnia całą rozmowę projektu i jej załączniki. Nowe elementy wymagają
                      osobnego nadania dostępu. Zmiany dotyczą wspólnych danych projektu.
                    </p>
                    {groups.map(([prefix, title, write, action]) => {
                      const items = model.options.filter((o) => o.k.split(':')[0] === prefix)
                      return (
                        <section key={prefix}>
                          <h4>{title}</h4>
                          {!items.length && <small>Brak dostępnych elementów.</small>}
                          {items.map(({ k, label }) => {
                            const edit = write + ':' + k.split(':')[1]
                            return (
                              <div className="perm-item" key={k}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={rights.includes(k)}
                                    onChange={() => toggle(k, edit, false)}
                                  />
                                  {label}
                                </label>
                                {write && model.options.some((o) => o.k === edit) && (
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={rights.includes(edit)}
                                      onChange={() => toggle(edit, k, true)}
                                    />
                                    {action}
                                  </label>
                                )}
                              </div>
                            )
                          })}
                        </section>
                      )
                    })}
                    <p>
                      Przesyłanie plików nie daje dostępu do innych materiałów. Wybrane dokumenty i podglądy obejmują
                      powiązane pliki.
                    </p>
                  </>
                )}
                <div className="row">
                  <button
                    className="btn"
                    onClick={() => {
                      if (
                        !window.confirm(
                          'Zapisać dla ' +
                            active.email +
                            '? ' +
                            (full
                              ? 'Pełny dostęp do strefy klienta.'
                              : rights.length
                                ? 'Dostęp tylko do wybranych zasobów.'
                                : 'Dostęp do danych zostanie wstrzymany.'),
                        )
                      )
                        return
                      void run(async () => {
                        await refresh(id, true)
                        notify('Zapisano uprawnienia dla ' + active.email)
                      })
                    }}
                  >
                    Zapisz uprawnienia
                  </button>
                  <button className="btn btn-ghost" onClick={() => choose(active)}>
                    Cofnij zmiany
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      change([])
                      setFull(false)
                      notify('Aby wstrzymać dostęp, zapisz uprawnienia.')
                    }}
                  >
                    Wyczyść uprawnienia
                  </button>
                </div>
              </>
            )}
          </fieldset>
        )}
      </section>
      <div role="status">{message}</div>
      {client.user_id && model && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await api.clientAccess('team', client.id, email, pass)
              password('')
              mail('')
              await refresh(undefined, false, email.trim().toLowerCase())
              notify('Utworzono konto bez uprawnień. Zaznacz zasoby i zapisz. Nie wysłano wiadomości.')
            })
          }}
        >
          <h3>Dodaj konto zespołu</h3>
          <p>
            Nowa osoba nie otrzyma danych projektu do chwili nadania uprawnień. Przekaż hasło osobnym kanałem. Przy
            pierwszym logowaniu wymagane jest nowe hasło.
          </p>
          <div className="row">
            <label>
              E-mail{' '}
              <input type="email" autoComplete="off" required value={email} onChange={(e) => mail(e.target.value)} />
            </label>
            <label>
              Hasło tymczasowe{' '}
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                required
                value={pass}
                onChange={(e) => password(e.target.value)}
              />
            </label>
            <button disabled={busy} className="btn">
              Utwórz konto
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
