'use client'

import { useRouter } from 'next/navigation'

export function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen" style={{ color: 'var(--text)' }}>
      {children}
    </div>
  )
}

export function Header({ title, backPath, onBack, right }: { title: string; backPath?: string; onBack?: () => void; right?: React.ReactNode }) {
  const router = useRouter()
  // 「戻る」は基本的に実際に来た画面へ戻る（ブラウザ履歴のback）。backPathは、直接このURLを開いた場合など
  // アプリ内に戻り先の履歴が無いときだけのフォールバックとして使う
  // （window.history.state.idx はNext.jsのApp Routerクライアントが履歴の位置を保持している値）
  const handleBack = () => {
    if (onBack) { onBack(); return }
    if (!backPath) return
    const idx = typeof window !== 'undefined' ? (window.history.state as any)?.idx : undefined
    if (typeof idx === 'number' && idx > 0) router.back()
    else router.push(backPath)
  }
  return (
    <header
      className="px-4 py-2.5 flex items-center gap-2 border-b sticky top-0 z-10 backdrop-blur-md"
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg) 86%, transparent)', borderColor: 'var(--border)' }}
    >
      {(backPath || onBack) && (
        <button onClick={handleBack} aria-label="戻る" className="text-lg w-11 h-11 shrink-0 flex items-center justify-center rounded-full border active:opacity-60"
          style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)', color: 'var(--text2)' }}>←</button>
      )}
      <h1 className="text-[17px] font-bold tracking-[0.01em] flex-1 min-w-0 truncate" style={{ color: 'var(--text)' }}>{title}</h1>
      {right && <div className="shrink-0">{right}</div>}
    </header>
  )
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`card-surface rounded-[20px] border p-5 ${className}`}
    >
      {children}
    </div>
  )
}

export function Btn({
  children, onClick, variant = 'primary', size = 'md', disabled, type, className = ''
}: {
  children: React.ReactNode
  onClick?: () => void
  variant?: 'primary' | 'ghost' | 'danger' | 'success'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  type?: 'button' | 'submit'
  className?: string
}) {
  const bg = variant === 'primary' ? 'var(--accent)' : variant === 'danger' ? '#ef4444' : variant === 'success' ? '#22c55e' : 'var(--bg3)'
  const py = size === 'sm' ? 'min-h-[44px] px-4 text-[13px]' : size === 'lg' ? 'min-h-[56px] px-6 text-[15px]' : 'min-h-[50px] px-5 text-sm'
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full font-semibold transition active:scale-[0.98] disabled:opacity-50 ${variant === 'ghost' ? 'border' : 'shadow-sm'} ${py} ${className}`}
      style={{ backgroundColor: bg, borderColor: 'var(--border)', color: variant === 'ghost' ? 'var(--text)' : '#fff' }}
    >
      {children}
    </button>
  )
}

export function Input({
  label, value, onChange, type = 'text', placeholder, required, rows
}: {
  label?: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
  required?: boolean
  rows?: number
}) {
  return (
    <div>
      {label && <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>{label}</label>}
      {rows ? (
        <textarea
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          rows={rows}
          className="field w-full px-4 py-3 min-h-[52px] text-sm placeholder:opacity-55"
        />
      ) : (
        <input
          type={type}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          required={required}
          className="field w-full px-4 py-3 min-h-[52px] text-sm placeholder:opacity-55"
        />
      )}
    </div>
  )
}

export function Select({
  label, value, onChange, children
}: {
  label?: string
  value: string
  onChange: (v: string) => void
  children: React.ReactNode
}) {
  return (
    <div>
      {label && <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>{label}</label>}
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="field w-full px-4 py-3 min-h-[52px] text-sm"
      >
        {children}
      </select>
    </div>
  )
}
