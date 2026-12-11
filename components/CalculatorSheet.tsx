'use client'

import { useState } from 'react'
import { Delete } from 'lucide-react'

// 入力文字は数字と四則演算子・小数点のみに絞っているので、Function() での評価も安全
function evaluate(expr: string): number | null {
  if (!expr) return 0
  const cleaned = expr.replace(/[+\-*/.]+$/, '') // 末尾の演算子は無視して計算する
  if (!cleaned) return 0
  try {
    // eslint-disable-next-line no-new-func
    const result = Function(`"use strict"; return (${cleaned})`)()
    return Number.isFinite(result) ? result : null
  } catch {
    return null
  }
}

const KEYS: { label: string; value: string; span?: number; variant?: 'op' | 'clear' }[] = [
  { label: 'C', value: 'C', variant: 'clear' },
  { label: '±', value: '±', variant: 'op' },
  { label: '⌫', value: '⌫', variant: 'op' },
  { label: '÷', value: '/', variant: 'op' },
  { label: '7', value: '7' },
  { label: '8', value: '8' },
  { label: '9', value: '9' },
  { label: '×', value: '*', variant: 'op' },
  { label: '4', value: '4' },
  { label: '5', value: '5' },
  { label: '6', value: '6' },
  { label: '−', value: '-', variant: 'op' },
  { label: '1', value: '1' },
  { label: '2', value: '2' },
  { label: '3', value: '3' },
  { label: '+', value: '+', variant: 'op' },
  { label: '0', value: '0', span: 2 },
  { label: '.', value: '.' },
  { label: '=', value: '=', variant: 'op' },
]

export function CalculatorSheet({ initialValue, title = '金額を入力', onConfirm, onClose }: {
  initialValue: string
  title?: string
  onConfirm: (value: number) => void
  onClose: () => void
}) {
  const [expr, setExpr] = useState(initialValue && initialValue !== '0' ? initialValue : '')

  const press = (value: string) => {
    if (value === 'C') { setExpr(''); return }
    if (value === '⌫') { setExpr(prev => prev.slice(0, -1)); return }
    if (value === '±') {
      setExpr(prev => prev.startsWith('-') ? prev.slice(1) : (prev ? `-${prev}` : '-'))
      return
    }
    if (value === '=') {
      const result = evaluate(expr)
      if (result !== null) setExpr(String(Math.round(result)))
      return
    }
    if (['+', '-', '*', '/'].includes(value)) {
      setExpr(prev => (prev === '' && value !== '-') ? prev : prev.replace(/[+\-*/]+$/, '') + value)
      return
    }
    if (value === '.') {
      // 現在の項（最後の演算子より後ろ）に既に小数点があれば追加しない
      const lastTerm = expr.split(/[+\-*/]/).pop() ?? ''
      if (lastTerm.includes('.')) return
      setExpr(prev => prev + value)
      return
    }
    setExpr(prev => prev + value)
  }

  const handleConfirm = () => {
    const result = evaluate(expr) ?? 0
    onConfirm(Math.round(result))
    onClose()
  }

  const displayValue = !expr ? '0' : (/^-?\d+$/.test(expr) ? Number(expr).toLocaleString() : expr)

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center"
      style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg md:max-w-2xl rounded-t-3xl p-4"
        style={{ backgroundColor: 'var(--bg2)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3 px-1">
          <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{title}</p>
          <button onClick={onClose} className="text-xs" style={{ color: 'var(--text3)' }}>キャンセル</button>
        </div>

        <div className="rounded-2xl border px-4 py-4 mb-3 text-right"
          style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
          <span className="text-2xl font-bold tabular-nums" style={{ color: 'var(--text)' }}>
            {displayValue.startsWith('-') ? `-¥${displayValue.slice(1)}` : `¥${displayValue}`}
          </span>
        </div>

        <div className="grid grid-cols-4 gap-2 mb-3">
          {KEYS.map((k, i) => (
            <button
              key={i}
              type="button"
              onClick={() => press(k.value)}
              className="rounded-xl text-lg font-medium py-3.5 active:opacity-70 transition-opacity"
              style={{
                gridColumn: k.span ? `span ${k.span} / span ${k.span}` : undefined,
                backgroundColor: k.variant === 'clear' ? 'var(--bg)' : k.variant === 'op' ? 'var(--accent)' : 'var(--bg)',
                color: k.variant === 'op' ? '#fff' : 'var(--text)',
                border: k.variant ? 'none' : '1px solid var(--border)',
              }}
            >
              {k.label === '⌫' ? <Delete size={18} className="mx-auto" /> : k.label}
            </button>
          ))}
        </div>

        <button
          onClick={handleConfirm}
          className="w-full text-white rounded-2xl py-3.5 text-sm font-bold"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          確定
        </button>
      </div>
    </div>
  )
}
