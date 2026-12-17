import { useEffect, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import { errorMessage, type Room, useRoom } from './game'
import { round } from './round'
import { SetupNotice } from './SetupNotice'

export function HostIntro({ client }: { client?: SupabaseClient }) {
  const [busy, setBusy] = useState<'login' | 'signup' | null>(null)
  const [error, setError] = useState('')

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!client || busy) return
    const { submitter } = event.nativeEvent as SubmitEvent
    const register = submitter instanceof HTMLButtonElement && submitter.value === 'signup'
    const fields = new FormData(event.currentTarget)
    const credentials = {
      email: String(fields.get('email')).trim(),
      password: String(fields.get('password')),
    }
    setBusy(register ? 'signup' : 'login')
    setError('')
    try {
      if (register) {
        const { data, error: authError } = await client.auth.signUp(credentials)
        if (authError) throw authError
        if (!data.session) {
          setError('Для регистрации без подтверждения выключите Confirm email в настройках Supabase.')
        }
      } else {
        const { error: authError } = await client.auth.signInWithPassword(credentials)
        if (authError) throw authError
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="intro-grid">
      <section className="intro">
        <div className="eyebrow">Голосование для 1–10 гостей</div>
        <h1>Той<span>-квиз</span></h1>
        <p>Один вопрос на весь зал. Гости отвечают с телефонов, а итоги появляются на большом экране.</p>
        <div className="ornament" aria-hidden="true"><span>✦</span></div>
      </section>
      <section className="panel login-panel">
        <h2>Вход ведущего</h2>
        <form onSubmit={submitCredentials}>
          <label>Почта<input name="email" type="email" autoComplete="username" placeholder="name@example.com" required disabled={!client || busy !== null} /></label>
          <label>Пароль<input name="password" type="password" autoComplete="current-password" required disabled={!client || busy !== null} /></label>
          <div className="login-actions">
            <button className="primary" type="submit" disabled={!client || busy !== null}>{busy === 'login' ? 'Входим…' : 'Войти'}</button>
            <button className="secondary" type="submit" value="signup" disabled={!client || busy !== null}>{busy === 'signup' ? 'Регистрируем…' : 'Зарегистрироваться'}</button>
          </div>
        </form>
        {error && <p role="alert" className="error">{error}</p>}
        {!client && <SetupNotice />}
      </section>
    </main>
  )
}

export function Host({ client }: { client: SupabaseClient }) {
  const [userId, setUserId] = useState<string | null | undefined>()
  useEffect(() => {
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user?.id ?? null)
    })
    return () => subscription.unsubscribe()
  }, [client])

  if (userId === undefined) return <main className="panel narrow"><h1>Загружаем панель…</h1></main>
  if (!userId) return <HostIntro client={client} />
  return <HostPanel key={userId} client={client} userId={userId} />
}

function HostPanel({ client, userId }: { client: SupabaseClient; userId: string }) {
  const [roomId, setRoomId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [lookupError, setLookupError] = useState('')
  const [actionError, setActionError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLookupError('')
    void (async () => {
      try {
        const { data, error } = await client.from('rooms').select('id')
          .eq('host_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle()
        if (error) throw error
        if (active) setRoomId(data?.id ?? null)
      } catch (err) {
        if (active) setLookupError(errorMessage(err))
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [client, userId, attempt])

  async function createRoom() {
    setBusy(true)
    setActionError('')
    try {
      const { data, error } = await client.rpc('create_room', {
        p_question: round.question, p_options: [...round.options],
      })
      if (error) throw error
      setRoomId(data as string)
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    setActionError('')
    const { error } = await client.auth.signOut({ scope: 'local' })
    if (error) setActionError(errorMessage(error))
  }

  return (
    <main>
      <div className="toolbar"><button className="secondary" onClick={signOut}>Выйти</button></div>
      {actionError && <p className="error" role="alert">{actionError}</p>}
      {roomId ? (
        <HostRoom key={roomId} client={client} roomId={roomId} onCreate={createRoom} busy={busy} />
      ) : (
        <section className="panel narrow">
          <h1>{loading ? 'Загружаем панель…' : 'Панель ведущего'}</h1>
          {lookupError ? (
            <>
              <p className="error" role="alert">{lookupError}</p>
              <button className="secondary" onClick={() => setAttempt(attempt + 1)}>Попробовать снова</button>
            </>
          ) : !loading && (
            <>
              <p>Создайте комнату, чтобы вывести QR-код для гостей.</p>
              <button className="primary" disabled={busy} onClick={createRoom}>{busy ? 'Создаём…' : 'Создать комнату'}</button>
            </>
          )}
        </section>
      )}
    </main>
  )
}

const titles = {
  lobby: 'Ждём гостей',
  open: 'Идёт голосование',
  results: 'Итоги голосования',
}

function HostRoom({ client, roomId, onCreate, busy }: {
  client: SupabaseClient
  roomId: string
  onCreate: () => void
  busy: boolean
}) {
  const { snapshot, error, retry } = useRoom(client, roomId)
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const room = snapshot?.room

  async function changeStatus(status: 'open' | 'results') {
    setSaving(true)
    setActionError('')
    try {
      const { error: rpcError } = await client.rpc('set_round_status', {
        p_room_id: roomId, p_status: status,
      })
      if (rpcError) throw rpcError
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      retry()
      setSaving(false)
    }
  }

  if (!room) return (
    <section className="panel narrow">
      <h1>Загружаем комнату…</h1>
      {error && <><p className="error" role="alert">{error}</p><button className="secondary" onClick={retry}>Обновить</button></>}
    </section>
  )

  return (
    <>
      <div className="stage-title">
        <h1>{titles[room.status]}</h1>
        {room.status === 'lobby' && <button className="primary" disabled={saving} onClick={() => changeStatus('open')}>Начать голосование</button>}
        {room.status === 'open' && <button className="primary" disabled={saving} onClick={() => changeStatus('results')}>Показать итоги</button>}
        {room.status === 'results' && <button className="secondary" disabled={busy} onClick={onCreate}>{busy ? 'Создаём…' : 'Новая комната'}</button>}
      </div>
      {(error || actionError) && <p className="error" role="alert">{actionError || error}</p>}
      <div className="stage-grid">
        <JoinCard code={room.code} />
        <div className="stage-side">
          {room.status === 'open' && (
            <section className="panel">
              <h2>{room.question}</h2>
              <div className="vote-count" aria-live="polite"><strong>{room.vote_count}</strong> из {room.guest_count} проголосовали</div>
            </section>
          )}
          {room.status === 'results' && <Results room={room} />}
          <section className="panel">
            <div className="section-heading">
              <h2>Гости</h2>
              <span className="guest-count" aria-live="polite">{room.guest_count} / 10</span>
            </div>
            {room.guest_count ? (
              <ul className="guests">
                {Array.from({ length: room.guest_count }, (_, index) => <li key={index}>Гость {index + 1}</li>)}
              </ul>
            ) : <p>Гости появятся здесь после входа по QR-коду.</p>}
          </section>
        </div>
      </div>
    </>
  )
}

function JoinCard({ code }: { code: string }) {
  const link = new URL(`/join/${code}`, window.location.origin).href
  const [qr, setQr] = useState('')
  const [qrError, setQrError] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')

  useEffect(() => {
    let active = true
    QRCode.toDataURL(link, { width: 420, margin: 4, errorCorrectionLevel: 'M' })
      .then((image) => { if (active) setQr(image) })
      .catch(() => { if (active) setQrError(true) })
    return () => { active = false }
  }, [link])

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
      setCopy('copied')
    } catch {
      // The Clipboard API may be unavailable on a local HTTP address.
      const field = document.createElement('textarea')
      field.value = link
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
      document.body.append(field)
      const button = document.activeElement
      field.select()
      try {
        setCopy(document.execCommand('copy') ? 'copied' : 'manual')
      } catch {
        setCopy('manual')
      } finally {
        field.remove()
        if (button instanceof HTMLElement) button.focus()
      }
    }
  }

  return (
    <section className="panel join-panel">
      <h2>Вход для гостей</h2>
      {qr ? <img className="qr" alt="QR-код для входа в комнату" src={qr} width="420" height="420" />
        : <p className="qr-placeholder">{qrError ? 'QR-код недоступен. Используйте ссылку ниже.' : 'Готовим QR-код…'}</p>}
      <div className="code-label">Код комнаты</div>
      <strong className="room-code">{code}</strong>
      <button className="secondary" onClick={copyLink}>Скопировать ссылку</button>
      {copy === 'copied' && <span className="copy-status" role="status">Ссылка скопирована</span>}
      {(copy === 'manual' || qrError) && (
        <input aria-label="Ссылка для гостей" readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
      )}
    </section>
  )
}

const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 })

function Results({ room }: { room: Room }) {
  return (
    <section className="panel results">
      <h2>{room.question}</h2>
      {room.vote_count === 0 ? <p>Пока нет голосов</p> : (
        <ul>
          {room.options.map((option, index) => {
            const count = room.results?.[index] ?? 0
            const share = count / room.vote_count
            return (
              <li key={index}>
                <div className="result-label">
                  <strong>{option}</strong>
                  <span>{count} из {room.vote_count} · {percent.format(share)}</span>
                </div>
                <div className="result-track" aria-hidden="true">
                  <div style={{ width: `${share * 100}%` }} />
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
