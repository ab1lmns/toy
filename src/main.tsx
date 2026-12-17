import { createRoot } from 'react-dom/client'
import { Guest, GuestPreview } from './Guest'
import { Host, HostIntro } from './Host'
import { connect } from './game'
import './styles.css'

const path = window.location.pathname.replace(/\/+$/, '') || '/'
const code = /^\/join\/([0-9a-f]{8})$/i.exec(path)?.[1].toUpperCase()
const client = path === '/' ? connect('host') : code ? connect('guest') : null

function App() {
  return (
    <div className="shell">
      <header className="site-header">
        <a className="brand" href="/"><span className="brand-mark" aria-hidden="true">✦</span> Той-квиз</a>
        {(code || path === '/') && <span className="header-label">{code ? 'Экран гостя' : 'Экран ведущего'}</span>}
      </header>
      {code ? (
        client ? <Guest client={client} code={code} /> : <GuestPreview code={code} />
      ) : path === '/' ? (
        client ? <Host client={client} /> : <HostIntro />
      ) : (
        <main className="guest-layout panel">
          <h1>Ссылка на комнату неполная</h1>
          <p>Отсканируйте QR на экране ведущего или попросите ссылку ещё раз.</p>
          <a href="/">На главную</a>
        </main>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
