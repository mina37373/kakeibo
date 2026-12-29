'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Plus, Receipt, PieChart, CreditCard, RefreshCw, Calendar, BarChart3, Wallet, TrendingUp, Settings, FileText, LogOut } from 'lucide-react'

const MENU_GROUPS = [
  {
    label: '入力・確認',
    items: [
      { icon: Plus, label: '収支を入力', path: '/dashboard/new/receipt', accent: true },
      { icon: Receipt, label: '取引履歴', path: '/dashboard/transactions' },
      { icon: PieChart, label: '資産・収支', path: '/dashboard/pl' },
      { icon: CreditCard, label: 'クレカ', path: '/dashboard/credit-payment' },
      { icon: RefreshCw, label: '定期支払い', path: '/dashboard/recurring' },
      { icon: Calendar, label: 'カレンダー', path: '/dashboard/calendar' },
    ],
  },
  {
    label: '分析・レポート',
    items: [
      { icon: BarChart3, label: '集計・グラフ', path: '/dashboard/analytics' },
      { icon: FileText, label: '月次レポート', path: '/dashboard/monthly-report' },
      { icon: Wallet, label: '予算管理', path: '/dashboard/budget' },
      { icon: TrendingUp, label: '投資管理', path: '/dashboard/investments' },
    ],
  },
  {
    label: 'その他',
    items: [
      { icon: Settings, label: '設定', path: '/dashboard/settings' },
    ],
  },
] as const

export function Sidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const [email, setEmail] = useState('')

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) setEmail(session.user.email ?? '')
    })
  }, [])

  // 主要簿・財務諸表はタブ切り替えでペアのページも行き来するので、ペア先にいる間もアクティブ表示にする
  const TAB_ALIASES: Record<string, string[]> = {
    '/dashboard/transactions': ['/dashboard/ledger'],
    '/dashboard/pl': ['/dashboard/balance-sheet'],
  }
  const isActive = (path: string) => {
    const base = path.split('?')[0]
    if (base === '/dashboard') return pathname === '/dashboard'
    if (pathname.startsWith(base)) return true
    return (TAB_ALIASES[base] ?? []).some(alias => pathname.startsWith(alias))
  }

  const handleLogout = async () => {
    await supabase.auth.signOut()
    router.push('/login')
  }

  return (
    <aside
      className="sidebar no-print hidden md:flex fixed left-0 top-0 bottom-0 z-20 w-60 flex-col"
      style={{ backgroundColor: 'var(--bg2)', borderRight: '1px solid var(--border)' }}
    >
      {/* ロゴ */}
      <button onClick={() => router.push('/dashboard')} title="家計簿トップ" aria-label="家計簿トップ"
        className="sidebar-logo flex items-center gap-2.5 px-5 pt-6 pb-4 text-left">
        <img src="/icon-192.png" alt="" className="w-8 h-8 rounded-lg shrink-0" />
        <span className="sidebar-logo-text font-bold text-base" style={{ color: 'var(--text)' }}>家計簿</span>
      </button>

      {/* メインCTA */}
      <div className="sidebar-cta-wrap px-4 mb-2">
        <button onClick={() => router.push('/dashboard/new/receipt')} title="収支を入力" aria-label="収支を入力"
          className="sidebar-cta w-full rounded-xl min-h-[48px] py-3 text-sm font-bold flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90"
          style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>
          <Plus size={16} strokeWidth={2.5} /><span className="sidebar-cta-label">収支を入力</span>
        </button>
      </div>

      {/* ナビ */}
      <nav className="sidebar-nav flex-1 overflow-y-auto px-3 flex flex-col gap-5 pb-4">
        {MENU_GROUPS.map(group => (
          <div key={group.label}>
            <p className="sidebar-group-label text-[11px] font-semibold px-2 mb-1.5 tracking-wide" style={{ color: 'var(--text3)' }}>{group.label}</p>
            <div className="flex flex-col gap-0.5">
              {group.items.filter(item => !('accent' in item && item.accent)).map(item => {
                const active = isActive(item.path)
                const Icon = item.icon
                return (
                  <button key={item.path} onClick={() => router.push(item.path)} title={item.label} aria-label={item.label} aria-current={active ? 'page' : undefined}
                    className="sidebar-item flex items-center gap-2.5 px-2.5 min-h-[44px] py-2.5 rounded-xl text-sm text-left transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg3)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text2)',
                      fontWeight: active ? 600 : 500,
                      boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
                    }}>
                    <Icon size={16} className="shrink-0" strokeWidth={2} />
                    <span className="sidebar-item-label truncate">{item.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* フッター：ユーザー情報 */}
      <div className="sidebar-footer px-4 py-3 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
        <span className="sidebar-email text-xs truncate min-w-0" style={{ color: 'var(--text3)' }}>{email}</span>
        <button onClick={handleLogout} title="ログアウト" aria-label="ログアウト"
          className="sidebar-logout text-xs border rounded-lg px-3 min-h-[44px] shrink-0 flex items-center justify-center gap-1.5"
          style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}>
          <LogOut size={15} className="sidebar-logout-icon hidden shrink-0" strokeWidth={2} />
          <span className="sidebar-logout-label">ログアウト</span>
        </button>
      </div>
    </aside>
  )
}
