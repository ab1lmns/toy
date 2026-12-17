import { useEffect, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { errorMessage, type GuestSeat, useRoom } from './game'
import { SetupNotice } from './SetupNotice'
import { round } from './round'

function AnswerButtons({ options, disabled, onChoose }: {
  options: readonly string[]
  disabled: boolean
  onChoose?: (option: number) => void
}) {
  return (
    <div className="answers">
      {options.map((option, index) => (
        <button className="answer" type="button" key={index} disabled={disabled} onClick={() => onChoose?.(index + 1)}>
          <span>{option}</span><span aria-hidden="true">↗</span>
        </button>
      ))}
    </div>
  )
}

export function GuestPreview({ code }: { code: string }) {
  return (
    <main className="panel guest-layout">
      <div className="eyebrow">Комната {code}</div>
      <h1>{round.question}</h1>
      <AnswerButtons options={round.options} disabled />
      <SetupNotice />
    </main>
  )
}

export function Guest({ client, code }: { client: SupabaseClient; code: string }) {
  const [seat, setSeat] = useState<GuestSeat | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true

    async function join() {
      setError('')
      try {
        const { data: { session }, error: sessionError } = await client.auth.getSession()
        if (sessionError) throw sessionError
        if (!session) {
          const { error: authError } = await client.auth.signInAnonymously()
          if (authError) throw authError
        }
        const { data, error: joinError } = await client.rpc('join_room', { p_code: code }).single()
        if (joinError) throw joinError
        if (active) setSeat(data as GuestSeat)
      } catch (err) {
        if (active) setError(errorMessage(err))
      }
    }

    void join()
    return () => { active = false }
  }, [client, code, attempt])

  if (seat) return <GuestRound client={client} seat={seat} code={code} />

  return (
    <main className="panel guest-layout">
      <div className="eyebrow">Комната {code}</div>
      <h1>{error ? 'Не удалось войти' : 'Подключаемся к комнате…'}</h1>
      {error && (
        <>
          <p role="alert" className="error">{error}</p>
          <button className="primary" onClick={() => setAttempt(attempt + 1)}>Попробовать снова</button>
        </>
      )}
    </main>
  )
}

function GuestRound({ client, seat, code }: {
  client: SupabaseClient
  seat: GuestSeat
  code: string
}) {
  const { snapshot, error, retry } = useRoom(client, seat.room_id, true)
  const [sending, setSending] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [voteError, setVoteError] = useState('')

  async function vote(option: number) {
    setSending(true)
    setVoteError('')
    try {
      const { error: submitError } = await client.rpc('cast_vote', {
        p_room_id: seat.room_id, p_option_no: option,
      })
      if (submitError) throw submitError
      setConfirmed(true)
    } catch (err) {
      setVoteError(errorMessage(err))
      retry()
    } finally {
      setSending(false)
    }
  }

  const room = snapshot?.room
  const voted = confirmed || snapshot?.voted

  return (
    <main className="panel guest-layout">
      <div className="eyebrow">Гость {seat.guest_no} · Комната {code}</div>
      {!room ? (
        <h1>Загружаем раунд…</h1>
      ) : room.status === 'lobby' ? (
        <div aria-live="polite">
          <h1>Вы в игре!</h1>
          <p>Вопрос появится здесь, когда ведущий начнёт голосование.</p>
        </div>
      ) : (
        <>
          <h1>{room.question}</h1>
          {voted ? (
            <div className="success" role="status"><span aria-hidden="true">✓</span> Голос принят</div>
          ) : room.status === 'open' ? (
            snapshot?.voted === null
              ? <p role="status">Проверяем, голосовали ли вы…</p>
              : <AnswerButtons options={room.options} disabled={sending} onChoose={vote} />
          ) : (
            <p role="status">Голосование завершено.</p>
          )}
          {room.status === 'results' && <p>Итоги на экране ведущего.</p>}
        </>
      )}
      {voteError && !voted && <p className="error" role="alert">{voteError}</p>}
      {error && (
        <>
          <p role="status">{error}</p>
          <button className="secondary" onClick={retry}>Подключиться снова</button>
        </>
      )}
    </main>
  )
}
