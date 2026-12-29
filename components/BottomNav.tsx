'use client'

import { useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Home, Plus, Receipt, PieChart, BarChart3, ScanText, RefreshCw, CreditCard, X } from 'lucide-react'

const TABS = [
  { icon: Home, label: 'ホーム', path: '/dashboard' },
  { icon: Plus, label: '入力', path: '/dashboard/new/receipt' },
  { icon: Receipt, label: '取引履歴', path: '/dashboard/transactions' },
  { icon: PieChart, label: '資産・収支', path: '/dashboard/pl' },
  { icon: BarChart3, label: '集計・グラフ', path: '/dashboard/analytics' },
] as const

const INPUT_MENU = [
  { icon: ScanText, label: '仕訳入力', path: '/dashboard/new/receipt' },
  { icon: RefreshCw, label: '定期支払い', path: '/dashboard/recurring' },
  { icon: CreditCard, label: 'クレカ引き落とし', path: '/dashboard/credit-payment' },
] as const

export function BottomNav() {
  const pathname = usePathname()
  const router = useRouter()
  const [showInputMenu, setShowInputMenu] = useState(false)

  // 主要簿・財務諸表はタブ切り替えでペアのページも行き来するので、ペア先にいる間もアクティブ表示にする
  const TAB_ALIASES: Record<string, string[]> = {
    '/dashboard/transactions': ['/dashboard/ledger'],
    '/dashboard/pl': ['/dashboard/balance-sheet'],
  }
  const isActive = (path: string) => {
    if (path === '/dashboard') return pathname === '/dashboard'
    if (pathname.startsWith(path)) return true
    return (TAB_ALIASES[path] ?? []).some(alias => pathname.startsWith(alias))
  }

  return (
    <>
      {/* 浮遊する下部ナビ: 画面端から少し浮かせた丸いバー。選択中はピルで示す */}
      <nav
        className="no-print fixed bottom-0 left-0 right-0 z-20 px-3"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 10px)' }}
      >
        <div
          className="max-w-lg md:max-w-2xl mx-auto flex w-full rounded-[26px] border px-1.5 py-1.5 backdrop-blur-md"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg2) 92%, transparent)',
            borderColor: 'var(--border)',
            boxShadow: 'var(--shadow-float)',
          }}
        >
          {TABS.map(tab => {
            const active = isActive(tab.path)
            const isInput = tab.path === '/dashboard/new/receipt'
            const Icon = tab.icon
            return (
              <button
                key={tab.path}
                onClick={() => isInput ? setShowInputMenu(true) : router.push(tab.path)}
                aria-current={active && !isInput ? 'page' : undefined}
                className="flex-1 flex flex-col items-center justify-center gap-1 min-h-[60px] py-1.5 rounded-[20px] active:opacity-70"
              >
                <span
                  className="flex items-center justify-center rounded-full transition-colors"
                  style={{
                    width: isInput ? 44 : 52,
                    height: isInput ? 36 : 30,
                    backgroundColor: isInput ? 'var(--accent)' : active ? 'var(--accent-soft)' : 'transparent',
                    color: isInput ? '#fff' : active ? 'var(--accent)' : 'var(--text3)',
                    boxShadow: isInput
                      ? '0 6px 14px color-mix(in srgb, var(--accent) 38%, transparent)'
                      : 'none',
                  }}
                >
                  <Icon size={isInput ? 20 : 19} strokeWidth={active || isInput ? 2.4 : 2} />
                </span>
                <span
                  className="text-[11px] leading-none"
                  style={{
                    color: active || isInput ? 'var(--accent)' : 'var(--text3)',
                    fontWeight: active || isInput ? 700 : 500,
                  }}
                >
                  {tab.label}
                </span>
              </button>
            )
          })}
        </div>
      </nav>

      {showInputMenu && (
        <div
          className="no-print backdrop-enter fixed inset-0 z-30 flex items-end justify-center px-3"
          style={{ backgroundColor: 'rgba(30, 40, 30, 0.42)', backdropFilter: 'blur(2px)' }}
          onClick={() => setShowInputMenu(false)}
        >
          <div
            className="sheet-enter w-full max-w-lg md:max-w-2xl rounded-[28px] border p-5 mb-3"
            style={{
              backgroundColor: 'var(--bg2)',
              borderColor: 'var(--border)',
              boxShadow: 'var(--shadow-float)',
              paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.25rem)',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="mx-auto mb-4 h-1.5 w-10 rounded-full" style={{ backgroundColor: 'var(--bg3)' }} />
            <div className="flex items-center justify-between mb-4 px-1">
              <p className="text-base font-bold" style={{ color: 'var(--text)' }}>何を入力しますか？</p>
              <button onClick={() => setShowInputMenu(false)} aria-label="閉じる"
                className="w-11 h-11 rounded-full flex items-center justify-center shrink-0"
                style={{ color: 'var(--text3)', backgroundColor: 'var(--bg3)' }}>
                <X size={18} />
              </button>
            </div>
            <div className="flex flex-col gap-2.5">
              {INPUT_MENU.map(item => {
                const Icon = item.icon
                return (
                  <button
                    key={item.path}
                    onClick={() => { setShowInputMenu(false); router.push(item.path) }}
                    className="w-full px-4 py-3.5 min-h-[64px] flex items-center gap-3.5 rounded-2xl border text-left active:opacity-70 transition-opacity"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--accent-softer)' }}
                  >
                    <span
                      className="flex items-center justify-center rounded-2xl shrink-0"
                      style={{ width: 44, height: 44, backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      <Icon size={20} />
                    </span>
                    <span className="flex-1 min-w-0 text-[15px] font-semibold" style={{ color: 'var(--text)' }}>{item.label}</span>
                    <span className="text-base shrink-0" style={{ color: 'var(--text3)' }}>›</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
