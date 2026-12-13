'use client'

import { useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Home, Plus, Receipt, PieChart, BarChart3, ScanText, RefreshCw, CreditCard, X } from 'lucide-react'

const TABS = [
  { icon: Home, label: 'ホーム', path: '/dashboard' },
  { icon: Plus, label: '入力', path: '/dashboard/new/receipt' },
  { icon: Receipt, label: '取引履歴', path: '/dashboard/transactions' },
  { icon: PieChart, label: '資産・収支', path: '/dashboard/pl' },
  { icon: BarChart3, label: 'レポート', path: '/dashboard/analytics' },
] as const

const INPUT_MENU = [
  { icon: ScanText, label: 'レシートを入力', path: '/dashboard/new/receipt' },
  { icon: RefreshCw, label: '定期支払を入力', path: '/dashboard/recurring' },
  { icon: CreditCard, label: 'クレカ引き落としを入力', path: '/dashboard/credit-payment' },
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
      <nav
        className="no-print fixed bottom-0 left-0 right-0 z-20 flex"
        style={{
          backgroundColor: 'var(--bg2)',
          borderTop: '1px solid var(--border)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <div className="max-w-lg md:max-w-2xl mx-auto flex w-full">
          {TABS.map(tab => {
            const active = isActive(tab.path)
            const isInput = tab.path === '/dashboard/new/receipt'
            const Icon = tab.icon
            return (
              <button
                key={tab.path}
                onClick={() => isInput ? setShowInputMenu(true) : router.push(tab.path)}
                className="flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[64px] py-2.5 active:opacity-70"
              >
                <span
                  className="flex items-center justify-center rounded-full transition-colors"
                  style={{
                    width: isInput ? 34 : 26,
                    height: isInput ? 34 : 26,
                    backgroundColor: isInput ? 'var(--accent)' : active ? 'var(--bg3)' : 'transparent',
                    color: isInput ? '#fff' : active ? 'var(--accent)' : 'var(--text3)',
                  }}
                >
                  <Icon size={isInput ? 19 : 16} strokeWidth={2} />
                </span>
                <span
                  className="text-[11px] font-medium"
                  style={{ color: active ? 'var(--accent)' : 'var(--text3)' }}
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
          className="no-print fixed inset-0 z-30 flex items-end justify-center"
          style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
          onClick={() => setShowInputMenu(false)}
        >
          <div
            className="w-full max-w-lg md:max-w-2xl rounded-t-3xl p-4"
            style={{ backgroundColor: 'var(--bg2)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 px-1">
              <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>何を入力しますか？</p>
              <button onClick={() => setShowInputMenu(false)} style={{ color: 'var(--text3)' }}>
                <X size={18} />
              </button>
            </div>
            <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              {INPUT_MENU.map((item, i) => {
                const Icon = item.icon
                return (
                  <button
                    key={item.path}
                    onClick={() => { setShowInputMenu(false); router.push(item.path) }}
                    className="w-full px-4 py-4 min-h-[56px] flex items-center gap-3 active:opacity-70 transition-opacity"
                    style={{ borderTop: i > 0 ? '1px solid var(--border)' : 'none' }}
                  >
                    <span
                      className="flex items-center justify-center rounded-full shrink-0"
                      style={{ width: 36, height: 36, backgroundColor: 'var(--bg3)', color: 'var(--accent)' }}
                    >
                      <Icon size={17} />
                    </span>
                    <div className="flex-1 min-w-0 text-left">
                      <p className="text-sm font-medium" style={{ color: 'var(--text)' }}>{item.label}</p>
                    </div>
                    <span className="text-sm" style={{ color: 'var(--text3)' }}>›</span>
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
