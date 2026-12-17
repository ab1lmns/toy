export function SetupNotice() {
  return (
    <div className="notice">
      <strong>Подключите Supabase</strong>
      <p>Создайте <code>.env.local</code> по образцу <code>.env.example</code>, укажите URL и публичный ключ, примените SQL из <code>supabase/migrations</code> и перезапустите Vite.</p>
    </div>
  )
}
