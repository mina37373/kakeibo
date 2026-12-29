'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page } from '@/components/ui'
import { useTheme } from '@/lib/theme'
import { CreditCard, Bell, Landmark, Settings } from 'lucide-react'
import { CalendarWidget } from '@/components/CalendarWidget'
import { CreditCardSummaryList } from '@/components/CreditCardSummary'
import { DATA_CHANGED_EVENT } from '@/lib/events'
import { monthEndStr } from '@/lib/date'
import { fetchAllRows } from '@/lib/fetchAll'

type RecurringAlert = { id: string; name: string; amount: number; day_of_month: number; daysUntil: number; kind: 'recurring' | 'credit'; bankName?: string }
type CreditAlert = { id: string; name: string; paymentDay: number; daysUntil: number; estimatedAmount: number; bankName?: string }
type ExpenseSlice = { name: string; amount: number }

// date.toISOString()はUTCに変換されるため、日本時間などUTCより進んだタイムゾーンでは
// ローカル日付の0時が前日にずれてしまう。ローカルの年月日をそのまま文字列化する
const toDateStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// 締め日=31（月末）のようなケースで、その月に存在しない日付にならないよう最終日にクランプする
function clampedDate(y: number, m: number, day: number): Date {
  const lastDay = new Date(y, m + 1, 0).getDate()
  return new Date(y, m, Math.min(day, lastDay))
}

function addDays(date: Date, n: number): Date {
  const d = new Date(date)
  d.setDate(d.getDate() + n)
  return d
}

// テーマのアクセントカラーを起点に、被りのない色パレットを必要な数だけ生成する（analytics/page.tsxと同じ考え方）
function buildPalette(accent: string, n: number): string[] {
  const base = ['#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316', '#84cc16', '#6366f1', '#14b8a6', '#e11d48', '#0ea5e9', '#a855f7', '#22c55e', '#eab308', '#f43f5e', '#3b82f6', '#d946ef']
  const filtered = base.filter(c => c.toLowerCase() !== accent.toLowerCase())
  const colors: string[] = [accent]
  for (let i = 0; colors.length < n; i++) colors.push(filtered[i % filtered.length])
  return colors
}

export default function DashboardPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [monthTotal, setMonthTotal] = useState(0)
  const [monthIncome, setMonthIncome] = useState(0)
  const [recurringAlerts, setRecurringAlerts] = useState<RecurringAlert[]>([])
  const [creditAlerts, setCreditAlerts] = useState<CreditAlert[]>([])
  const [expenseBreakdown, setExpenseBreakdown] = useState<ExpenseSlice[]>([])
  const { themeId } = useTheme()
  const [accentColor, setAccentColor] = useState('#3b82f6')

  useEffect(() => {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    if (color) setAccentColor(color)
  }, [themeId])

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else { setEmail(session.user.email ?? ''); fetchMonthTotal(); fetchRecurringAlerts(); fetchCreditAlerts(); fetchExpenseBreakdown() }
    })
  }, [router])

  // 他の画面で取引を入力してからホームに戻ってきたとき（アプリの切り替えから復帰したときも含む）に
  // 収支の数字が古いままにならないよう、画面に戻るたびに再取得する
  useEffect(() => {
    const refresh = () => { fetchMonthTotal(); fetchRecurringAlerts(); fetchCreditAlerts(); fetchExpenseBreakdown() }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(DATA_CHANGED_EVENT, refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(DATA_CHANGED_EVENT, refresh)
    }
  }, [])

  const fetchExpenseBreakdown = async () => {
    const month = toDateStr(new Date()).slice(0, 7)
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, accounts(name, type), transactions!inner(date)')
      .gte('transactions.date', `${month}-01`)
      .lte('transactions.date', monthEndStr(month))
    if (data) {
      const map: Record<string, number> = {}
      for (const e of data as any[]) {
        if (e.accounts?.type === 'expense' && e.debit_amount !== 0) {
          map[e.accounts.name] = (map[e.accounts.name] ?? 0) + e.debit_amount
        }
      }
      const arr = Object.entries(map).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount)
      setExpenseBreakdown(arr)
    }
  }

  const fetchRecurringAlerts = async () => {
    const todayFull = new Date()
    const todayDate = todayFull.getDate()
    // 今月に該当日がもう無い場合は来月の日数分ずれる。ここも月によって28〜31日と幅があるため、
    // 単純に31日決め打ちにすると月によって1〜3日ずれてしまう
    const daysInThisMonth = new Date(todayFull.getFullYear(), todayFull.getMonth() + 1, 0).getDate()
    const alertDays = Number(localStorage.getItem('alert_recurring_days') ?? 7)
    const { data: pms } = await supabase.from('payment_methods').select('id, name, kind')
    const bankIds = new Set((pms ?? []).filter((p: any) => p.kind === 'bank').map((p: any) => p.id))
    const bankNameMap: Record<string, string> = {}
    for (const p of pms ?? []) bankNameMap[p.id] = p.name
    const { data } = await supabase.from('recurring_transactions')
      .select('id, name, amount, day_of_month, payment_method_id').eq('is_active', true)
    if (data) {
      const alerts = data
        .filter((r: any) => bankIds.has(r.payment_method_id))
        .map((r: any) => ({
          ...r,
          daysUntil: r.day_of_month >= todayDate ? r.day_of_month - todayDate : daysInThisMonth - todayDate + r.day_of_month,
          kind: 'recurring' as const,
          bankName: bankNameMap[r.payment_method_id],
        }))
        .filter((r: any) => r.daysUntil <= alertDays)
        .sort((a: any, b: any) => a.daysUntil - b.daysUntil)
      setRecurringAlerts(alerts)
    }
  }

  const fetchCreditAlerts = async () => {
    const today = new Date()
    const todayDate = today.getDate()
    const daysInThisMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
    const alertDays = Number(localStorage.getItem('alert_credit_days') ?? 7)
    const { data: pms } = await supabase.from('payment_methods').select('id, name, kind, closing_day, payment_day, debit_pm_id, accounts(id)')
    const bankNameMap: Record<string, string> = {}
    for (const p of pms ?? []) bankNameMap[p.id] = p.name
    const cards = (pms ?? []).filter((p: any) => p.kind === 'credit_card' && p.closing_day && p.payment_day)
    const alerts: CreditAlert[] = []
    for (const card of cards) {
      const daysUntil = card.payment_day >= todayDate ? card.payment_day - todayDate : daysInThisMonth - todayDate + card.payment_day
      if (daysUntil > alertDays) continue
      // 金額はクレカ引き落とし一覧の「次回引き落とし予定（締まっている未払い分）」と同じ定義にする:
      // 未払い合計（今日までの全期間）から、まだ締まっていない利用分を除いた金額。
      // 直近1サイクルの利用額だけだと、繰り越し・返金・値引きが反映されず一覧と食い違うため
      const cardAccountId = (card as any).accounts?.id
      const entries = await fetchAllRows(() => supabase
        .from('journal_entries')
        .select('debit_amount, credit_amount, transactions!inner(date, description)')
        .eq('account_id', cardAccountId)
        .order('id'))
      const todayStr = toDateStr(today)
      const past = entries.filter((e: any) => (e.transactions?.date ?? '') <= todayStr)
      const totalUnpaid = Math.max(0, past.reduce((sum: number, e: any) => sum + (e.credit_amount ?? 0) - (e.debit_amount ?? 0), 0))
      // まだ締まっていない利用分の期間
      const todayDateOnly = new Date(today.getFullYear(), today.getMonth(), today.getDate())
      const closingThisMonth = clampedDate(today.getFullYear(), today.getMonth(), card.closing_day)
      const openStart = todayDateOnly < closingThisMonth
        ? addDays(clampedDate(today.getFullYear(), today.getMonth() - 1, card.closing_day), 1)
        : addDays(closingThisMonth, 1)
      const openEnd = todayDateOnly < closingThisMonth
        ? closingThisMonth
        : clampedDate(today.getFullYear(), today.getMonth() + 1, card.closing_day)
      const openAmt = past
        .filter((e: any) => {
          const d = e.transactions?.date ?? ''
          return d >= toDateStr(openStart) && d <= toDateStr(openEnd) && !(e.transactions?.description ?? '').includes('引き落とし')
        })
        .reduce((sum: number, e: any) => sum + (e.credit_amount ?? 0) - (e.debit_amount ?? 0), 0)
      const estimated = Math.max(0, totalUnpaid - openAmt)
      const bankName = card.debit_pm_id ? bankNameMap[card.debit_pm_id] : undefined
      alerts.push({ id: card.id, name: card.name, paymentDay: card.payment_day, daysUntil, estimatedAmount: estimated, bankName })
    }
    setCreditAlerts(alerts.sort((a, b) => a.daysUntil - b.daysUntil))
  }

  const fetchMonthTotal = async () => {
    const month = toDateStr(new Date()).slice(0, 7)
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, accounts(type), transactions!inner(date)')
      .gte('transactions.date', `${month}-01`)
      .lte('transactions.date', monthEndStr(month))
    if (data) {
      const exp = data.filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0).reduce((s: number, e: any) => s + e.debit_amount, 0)
      const inc = data.filter((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0).reduce((s: number, e: any) => s + e.credit_amount, 0)
      setMonthTotal(exp); setMonthIncome(inc)
    }
  }

  const handleLogout = async () => {
    await supabase.auth.signOut()
    router.push('/login')
  }

  const balance = monthIncome - monthTotal
  const now = new Date()
  const monthLabel = `${now.getFullYear()}年${now.getMonth() + 1}月`

  return (
    <Page>
      <div className="max-w-lg md:max-w-2xl mx-auto px-5 pt-10 pb-8">
        <div className="flex items-center justify-between mb-7">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push('/dashboard/settings')}
              className="w-11 h-11 rounded-2xl border flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <Settings size={18} style={{ color: 'var(--text2)' }} />
            </button>
            <div>
              <p className="text-[11px] tracking-wide" style={{ color: 'var(--text3)' }}>{email}</p>
              <h1 className="text-[22px] leading-tight font-extrabold tracking-[0.01em] mt-0.5" style={{ color: 'var(--text)' }}>家計簿</h1>
            </div>
          </div>
          <button onClick={handleLogout} className="text-xs font-semibold border rounded-full px-4 min-h-[44px]" style={{ color: 'var(--text3)', borderColor: 'var(--border)', backgroundColor: 'var(--bg2)' }}>
            ログアウト
          </button>
        </div>

        {/* 引き落とし・クレカアラート */}
      {(recurringAlerts.length > 0 || creditAlerts.length > 0) && (
        <div className="pb-4">
          <p className="text-[13px] font-bold mb-2.5 px-1 flex items-center gap-2" style={{ color: 'var(--text2)' }}>
            <span className="w-1 h-4 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />まもなく引き落とし
          </p>
          <div className="flex flex-col gap-2.5">
          {recurringAlerts.map(r => {
            const urgentDays = Number(localStorage.getItem('alert_recurring_urgent') ?? 1)
            const urgent = r.daysUntil <= urgentDays
            const label = r.daysUntil === 0 ? '今日が引き落とし日' : r.daysUntil === 1 ? '明日が引き落とし日（残高確認！）' : `${r.daysUntil}日後に引き落とし`
            return (
              <button key={r.id} onClick={() => router.push(`/dashboard/recurring?highlight=${r.id}`)}
                className="w-full text-left rounded-[20px] border px-4 py-3.5 flex items-center gap-3"
                style={{ backgroundColor: urgent ? '#fef3c7' : 'var(--bg2)', borderColor: urgent ? '#f59e0b' : 'var(--border)' }}>
                <span className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: urgent ? '#fde68a' : 'var(--accent-soft)' }}>
                  {urgent ? <Bell size={18} color="#92400e" /> : <Landmark size={18} color="var(--accent)" />}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold" style={{ color: urgent ? '#92400e' : 'var(--text2)' }}>{label}</p>
                  <p className="text-sm truncate" style={{ color: urgent ? '#78350f' : 'var(--text)' }}>
                    {r.name}{r.amount > 0 ? `　¥${r.amount.toLocaleString()}` : '　（金額変動）'}
                  </p>
                  {r.bankName && (
                    <p className="text-xs truncate flex items-center gap-1" style={{ color: urgent ? '#92400e' : 'var(--text3)' }}>
                      <Landmark size={11} />{r.bankName}から
                    </p>
                  )}
                </div>
                <span className="text-xs" style={{ color: urgent ? '#92400e' : 'var(--text3)' }}>›</span>
              </button>
            )
          })}
          {creditAlerts.map(c => {
            const urgentDays = Number(localStorage.getItem('alert_credit_urgent') ?? 1)
            const urgent = c.daysUntil <= urgentDays
            const label = c.daysUntil === 0 ? '今日がクレカ引き落とし日' : c.daysUntil === 1 ? '明日がクレカ引き落とし日（残高確認！）' : `${c.daysUntil}日後にクレカ引き落とし`
            return (
              <button key={c.id} onClick={() => router.push(`/dashboard/credit-payment?card=${c.id}`)}
                className="w-full text-left rounded-[20px] border px-4 py-3.5 flex items-center gap-3"
                style={{ backgroundColor: urgent ? '#fef3c7' : 'var(--bg2)', borderColor: urgent ? '#f59e0b' : 'var(--border)' }}>
                <span className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: urgent ? '#fde68a' : 'var(--accent-soft)' }}>
                  <CreditCard size={18} color={urgent ? '#92400e' : 'var(--accent)'} />
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold" style={{ color: urgent ? '#92400e' : 'var(--accent)' }}>{label}</p>
                  <p className="text-sm truncate" style={{ color: urgent ? '#78350f' : 'var(--text)' }}>
                    {c.name}　{c.estimatedAmount > 0 ? `¥${c.estimatedAmount.toLocaleString()}（締まっている未払い分）` : '締まっている未払い分はありません'}
                  </p>
                  {c.bankName && (
                    <p className="text-xs truncate flex items-center gap-1" style={{ color: urgent ? '#92400e' : 'var(--accent)' }}>
                      <Landmark size={11} />{c.bankName}から引き落とし
                    </p>
                  )}
                </div>
                <span className="text-xs" style={{ color: urgent ? '#92400e' : 'var(--accent)' }}>›</span>
              </button>
            )
          })}
          </div>
        </div>
      )}

      {/* 今月の収支・カレンダー・クレカ引き落とし */}
        <div className="mb-3 px-1">
          <p className="text-[15px] font-bold flex items-center gap-2" style={{ color: 'var(--text)' }}>
            <span className="w-1 h-4 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />お金の動き
          </p>
        </div>

        {/* 収支カード */}
        <div className="card-surface w-full rounded-[20px] border p-5">
          <div className="flex items-center justify-between mb-4">
            <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{monthLabel}の収支</p>
            <button onClick={() => router.push('/dashboard/analytics')} aria-label="集計・グラフを見る"
              className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-lg" style={{ color: 'var(--text3)' }}>›</button>
          </div>
          <div className="flex items-center gap-4">
            <div className="flex-1 min-w-0 flex flex-col">
              <div className="flex items-baseline justify-between gap-2 py-1">
                <p className="text-xs font-semibold flex items-center gap-1.5 shrink-0" style={{ color: 'var(--text3)' }}>
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#15803d' }} />収入
                </p>
                <p className="text-base font-bold tabular-nums" style={{ color: '#15803d' }}>¥{monthIncome.toLocaleString()}</p>
              </div>
              <div className="flex items-baseline justify-between gap-2 py-1">
                <p className="text-xs font-semibold flex items-center gap-1.5 shrink-0" style={{ color: 'var(--text3)' }}>
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: '#dc2626' }} />支出
                </p>
                <p className="text-base font-bold tabular-nums" style={{ color: 'var(--text)' }}>¥{monthTotal.toLocaleString()}</p>
              </div>
              <div className="mt-3 pt-3 border-t" style={{ borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--text3)' }}>収支</p>
                <p className="text-[27px] leading-tight font-extrabold tabular-nums tracking-tight" style={{ color: balance >= 0 ? 'var(--accent)' : '#dc2626' }}>
                  {balance >= 0 ? '+' : ''}¥{balance.toLocaleString()}
                </p>
              </div>
            </div>
            <button onClick={() => router.push('/dashboard/analytics')} className="shrink-0" aria-label="支出カテゴリの内訳を見る">
              {(() => {
                const width = 130, height = 130, cx = 65, cy = 65, r = 44, stroke = 18
                const c = 2 * Math.PI * r
                const palette = buildPalette(accentColor, Math.max(expenseBreakdown.length, 1))
                let cumulative = 0
                return (
                  <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
                    <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--bg3)" strokeWidth={stroke} />
                    {monthTotal > 0 && expenseBreakdown.map((slice, i) => {
                      const segLen = Math.max(0, (slice.amount / monthTotal) * c)
                      const startLen = cumulative
                      cumulative += segLen
                      return (
                        <circle key={slice.name} cx={cx} cy={cy} r={r} fill="none" stroke={palette[i]} strokeWidth={stroke}
                          strokeDasharray={`${segLen} ${c - segLen}`} strokeDashoffset={-startLen}
                          transform={`rotate(-90 ${cx} ${cy})`} />
                      )
                    })}
                  </svg>
                )
              })()}
            </button>
          </div>
          {monthTotal > 0 && expenseBreakdown.length > 0 && (
            <ul className="mt-5 pt-4 border-t grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2" style={{ borderColor: 'var(--border)' }}>
              {expenseBreakdown.map((slice, i) => {
                const palette = buildPalette(accentColor, Math.max(expenseBreakdown.length, 1))
                return (
                  <li key={slice.name} className="flex items-center gap-2 text-[13px] min-w-0">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: palette[i] }} />
                    <span className="flex-1 min-w-0 break-words" style={{ color: 'var(--text2)' }}>{slice.name}</span>
                    <span className="shrink-0 font-semibold tabular-nums" style={{ color: 'var(--text)' }}>¥{slice.amount.toLocaleString()}</span>
                    <span className="shrink-0 w-10 text-right tabular-nums" style={{ color: 'var(--text3)' }}>{(slice.amount / monthTotal * 100).toFixed(1)}%</span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* カレンダー */}
        <div className="mt-5">
          <CalendarWidget defaultTab="balance" />
        </div>

        {/* クレカ引き落とし一覧 */}
        <div className="mt-7">
          <div className="flex items-center justify-between mb-3 px-1">
            <p className="text-[15px] font-bold flex items-center gap-2" style={{ color: 'var(--text)' }}>
              <span className="w-1 h-4 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent)' }} />クレカ引き落とし
            </p>
            <button onClick={() => router.push('/dashboard/credit-payment')} className="text-xs font-semibold min-h-[44px] px-2 -mr-2" style={{ color: 'var(--accent)' }}>家計簿に記録する ›</button>
          </div>
          <CreditCardSummaryList />
        </div>
      </div>
    </Page>
  )
}
