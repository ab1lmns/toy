import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useRef, useState } from 'react'

export type Room = {
  id: string
  code: string
  status: 'lobby' | 'open' | 'results'
  question: string
  options: string[]
  guest_count: number
  vote_count: number
  results: number[] | null
}

export type GuestSeat = { room_id: string; guest_no: number }

export function connect(role: 'host' | 'guest') {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) return null
  try {
    return createClient(url, key, {
      auth: { storageKey: `toi-quiz-${new URL(url).host}-${role}` },
    })
  } catch {
    return null
  }
}

const messages: Record<string, string> = {
  room_not_found: 'Комната не найдена. Проверьте код или попросите у ведущего новую ссылку.',
  room_full: 'В комнате уже 10 гостей.',
  guest_required: 'Откройте гостевую ссылку, чтобы присоединиться.',
  host_required: 'Войдите под учётной записью ведущего.',
  invalid_option: 'Выберите один из предложенных вариантов.',
  invalid_transition: 'Состояние раунда уже изменилось. Проверьте текущий экран.',
  invalid_credentials: 'Проверьте почту и пароль ведущего.',
  email_not_confirmed: 'Сначала подтвердите почту ведущего в Supabase.',
  weak_password: 'Выберите более надёжный пароль.',
  user_already_exists: 'Аккаунт с этой почтой уже есть. Нажмите «Войти».',
  signup_disabled: 'Включите Allow new users to sign up в настройках Supabase.',
  anonymous_provider_disabled: 'В проекте Supabase нужно включить Anonymous Sign-Ins.',
  over_request_rate_limit: 'Слишком много запросов. Попробуйте немного позже.',
}

export function errorMessage(error: unknown) {
  const details = error as { code?: string; message?: string } | null
  if (details?.code && messages[details.code]) return messages[details.code]
  if (details?.message && messages[details.message]) return messages[details.message]
  if (details?.code === 'PGRST202' || details?.code === 'PGRST205') {
    return 'Примените SQL-миграцию в проекте Supabase и попробуйте снова.'
  }
  return 'Не удалось связаться с игрой. Проверьте подключение и настройки Supabase, затем попробуйте снова.'
}

let channelNumber = 0

export function useRoom(client: SupabaseClient, roomId: string | null, guest = false) {
  const [snapshot, setSnapshot] = useState<{ room: Room; voted: boolean | null } | null>(null)
  const [error, setError] = useState('')
  const refreshNow = useRef<() => void>(() => {})

  useEffect(() => {
    if (!roomId) return
    let active = true
    let reading = false
    let queued = false
    let hasRoom = false
    let failures = 0
    let pending: AbortController | null = null

    async function refresh() {
      if (!active) return
      if (reading) {
        queued = true
        return
      }

      reading = true
      const request = new AbortController()
      pending = request
      const timeout = window.setTimeout(() => request.abort(), 6000)
      try {
        const { data: room, error: roomError } = await client.from('rooms')
          .select('id,code,status,question,options,guest_count,vote_count,results')
          .eq('id', roomId).abortSignal(request.signal).single<Room>()
        if (roomError) throw roomError
        if (!active) return

        hasRoom = true
        setSnapshot((previous) => ({
          room,
          voted: previous?.room.id === room.id ? previous.voted : null,
        }))

        if (guest && room.status !== 'lobby') {
          const { data: vote, error: voteError } = await client.from('votes')
            .select('option_no').eq('room_id', roomId).abortSignal(request.signal).maybeSingle()
          if (voteError) throw voteError
          if (active) setSnapshot({ room, voted: vote !== null })
        }

        if (active) {
          failures = 0
          setError('')
        }
      } catch (err) {
        failures += 1
        if (active && (!hasRoom || failures >= 2)) {
          setError(guest ? 'Связь с комнатой прервалась. Пробуем подключиться снова…' : errorMessage(err))
        }
      } finally {
        window.clearTimeout(timeout)
        pending = null
        reading = false
        if (queued) {
          queued = false
          void refresh()
        }
      }
    }

    const channel = client.channel(`room:${roomId}:${++channelNumber}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}`,
      }, refresh)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void refresh()
      })

    // Refresh after reconnects, and catch up if a device misses a Realtime event.
    refreshNow.current = refresh
    void refresh()
    const interval = window.setInterval(refresh, 8000)
    function onVisible() {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      pending?.abort()
      refreshNow.current = () => {}
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', onVisible)
      void client.removeChannel(channel)
    }
  }, [client, roomId, guest])

  return {
    snapshot: snapshot?.room.id === roomId ? snapshot : null,
    error,
    retry: () => refreshNow.current(),
  }
}
