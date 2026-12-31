'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Landmark, CreditCard } from 'lucide-react'
import { DATA_CHANGED_EVENT } from '@/lib/events'
import { monthEndStr } from '@/lib/date'
import { useHousehold } from '@/lib/household'

type CalendarEvent = {
  day: number
  name: string
  amount: number
  kind: 'bank' | 'credit'
  debitAccount?: string
}

type DayItem = { txnId: string; description: string; amount: number; type: 'income' | 'expense' }

type DayEntry = {
  date: string // YYYY-MM-DD
  memo: string
  income: number
  expense: number
  items: DayItem[]
}

// date.toISOString()はUTCに変換されるため、日本時間などUTCより進んだタイムゾーンでは
// ローカル日付の0時が前日にずれてしまう。ローカルの年月日をそのまま文字列化する
const toDateStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// カレンダーでも四捨五入や「万」表記にせず、正確な円単位の数字をそのまま表示する
const formatCalendarAmount = (amount: number) => amount.toLocaleString('ja-JP')

// 狭いセルでも正確な金額がはみ出さないよう、桁数が多いほど少し小さくする
const calendarAmountFontSize = (amount: number) => {
  const length = formatCalendarAmount(amount).length + 1 // 符号の分
  if (length <= 6) return 10
  if (length <= 8) return 9
  return 8
}

export function CalendarWidget({ defaultTab = 'withdrawal', detailFrom = 'dashboard' }: { defaultTab?: 'withdrawal' | 'balance'; detailFrom?: string }) {
  const router = useRouter()
  const { householdId } = useHousehold()
  const [tab, setTab] = useState<'withdrawal' | 'balance'>(defaultTab)
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [dayEntries, setDayEntries] = useState<Record<string, DayEntry>>({})
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const today = new Date()
  const [year, setYear] = useState(today.getFullYear())
  const [month, setMonth] = useState(today.getMonth()) // 0-indexed

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) { fetchEvents(); fetchDayEntries() }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month, householdId])

  // 他の画面で取引を入力してからこの画面に戻ってきたとき（アプリの切り替えから復帰したときも含む）に
  // 表示が古いままにならないよう、画面に戻るたびに再取得する
  useEffect(() => {
    const refresh = () => { fetchEvents(); fetchDayEntries() }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(DATA_CHANGED_EVENT, refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(DATA_CHANGED_EVENT, refresh)
    }
  }, [year, month])

  const fetchEvents = async () => {
    if (!householdId) return
    const allEvents: CalendarEvent[] = []

    const { data: pms } = await supabase.from('payment_methods').select('id, name, kind, closing_day, payment_day, debit_pm_id, accounts(id)').eq('household_id', householdId)
    const pmNameMap: Record<string, string> = {}
    const pmKindMap: Record<string, string> = {}
    for (const pm of pms ?? []) { pmNameMap[pm.id] = pm.name; pmKindMap[pm.id] = pm.kind }

    const bankIds = new Set(Object.entries(pmKindMap).filter(([, k]) => k === 'bank').map(([id]) => id))

    // 定期支払い（銀行のみ）
    const { data: recs } = await supabase.from('recurring_transactions')
      .select('id, name, amount, day_of_month, payment_method_id').eq('is_active', true).eq('household_id', householdId)
    for (const r of recs ?? []) {
      if (!bankIds.has(r.payment_method_id)) continue
      const debitAccount = pmNameMap[r.payment_method_id]
      allEvents.push({ day: r.day_of_month, name: r.name, amount: r.amount, kind: 'bank', debitAccount })
    }

    for (const pm of pms ?? []) {
      if (pm.kind === 'credit_card' && pm.payment_day) {
        // この画面のyear/month（＝支払日が来る月）に引き落とされるのは、その前月に締まったサイクルの利用額
        // （締め日10日・支払日2日なら、9月2日の引き落としは7/11〜8/10の利用分）
        const prevClosing = new Date(year, month - 2, (pm.closing_day ?? 25) + 1)
        const thisClosing = new Date(year, month - 1, pm.closing_day ?? 25)
        const from = toDateStr(prevClosing)
        const to = toDateStr(thisClosing)
        const cardAccountId = (pm as any).accounts?.id
        const { data: entries } = await supabase
          .from('journal_entries')
          .select('credit_amount, transactions!inner(date)')
          .eq('account_id', cardAccountId)
          .gte('transactions.date', from)
          .lte('transactions.date', to)
        const estimated = (entries ?? []).reduce((s: number, e: any) => s + (e.credit_amount ?? 0), 0)
        const debitAccount = pm.debit_pm_id ? pmNameMap[pm.debit_pm_id] : undefined
        allEvents.push({ day: pm.payment_day, name: pm.name, amount: estimated, kind: 'credit', debitAccount })
      }
    }

    setEvents(allEvents)
  }

  const fetchDayEntries = async () => {
    const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`
    const from = `${monthStr}-01`
    const to = monthEndStr(monthStr)
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, accounts(type), transactions!inner(id, date, memo, description)')
      .gte('transactions.date', from)
      .lte('transactions.date', to)

    const map: Record<string, DayEntry> = {}
    const itemsByDateTxn: Record<string, Record<string, DayItem>> = {}
    for (const e of data ?? []) {
      const txn = e.transactions as any
      const date: string = txn?.date
      if (!date) continue
      if (!map[date]) map[date] = { date, memo: txn?.memo ?? '', income: 0, expense: 0, items: [] }
      const type = (e.accounts as any)?.type
      // 給与など「収入」取引に所得税・社会保険料などの控除（費用科目）が同居することがあるため、
      // 同じ取引でも収入側・費用側は別の明細行として集計する（同じキーにすると符号違いの金額が
      // 合算されて意味のない金額になってしまう）
      const addItem = (amount: number, itemType: 'income' | 'expense') => {
        const bucketKey = `${txn.id}:${itemType}`
        if (!itemsByDateTxn[date]) itemsByDateTxn[date] = {}
        if (!itemsByDateTxn[date][bucketKey]) {
          itemsByDateTxn[date][bucketKey] = { txnId: txn.id, description: txn.description || '（内容なし）', amount: 0, type: itemType }
        }
        itemsByDateTxn[date][bucketKey].amount += amount
      }
      if (type === 'income' && e.credit_amount > 0) { map[date].income += e.credit_amount; addItem(e.credit_amount, 'income') }
      if (type === 'expense' && e.debit_amount !== 0) { map[date].expense += e.debit_amount; addItem(e.debit_amount, 'expense') }
    }
    for (const date of Object.keys(map)) {
      map[date].items = Object.values(itemsByDateTxn[date] ?? {})
    }
    setDayEntries(map)
  }

  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const firstDayOfWeek = new Date(year, month, 1).getDay()
  const weeks: (number | null)[][] = []
  let week: (number | null)[] = Array(firstDayOfWeek).fill(null)
  for (let d = 1; d <= daysInMonth; d++) {
    week.push(d)
    if (week.length === 7) { weeks.push(week); week = [] }
  }
  if (week.length > 0) weeks.push([...week, ...Array(7 - week.length).fill(null)])

  const eventsOnDay = (day: number) => events.filter(e => e.day === day)
  const entryOnDay = (day: number) => {
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    return dayEntries[dateStr] ?? null
  }
  const selectedEvents = selectedDay !== null ? eventsOnDay(selectedDay) : []
  const selectedEntry = selectedDay !== null ? entryOnDay(selectedDay) : null

  const prevMonth = () => { setSelectedDay(null); if (month === 0) { setYear(y => y - 1); setMonth(11) } else setMonth(m => m - 1) }
  const nextMonth = () => { setSelectedDay(null); if (month === 11) { setYear(y => y + 1); setMonth(0) } else setMonth(m => m + 1) }

  const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']

  return (
    <div className="flex flex-col gap-4">
      {/* タブ */}
      <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
        {([['withdrawal', '引き落とし予定'], ['balance', '収支']] as const).map(([key, label]) => (
          <button key={key} onClick={() => { setTab(key); setSelectedDay(null) }}
            className="flex-1 min-h-[48px] py-3 text-sm font-medium transition-colors"
            style={{
              backgroundColor: tab === key ? 'var(--accent)' : 'var(--bg2)',
              color: tab === key ? '#fff' : 'var(--text2)',
            }}>{label}</button>
        ))}
      </div>

      {/* 月ナビ */}
      <div className="flex items-center justify-between px-1">
        <button onClick={prevMonth} className="w-11 h-11 rounded-xl flex items-center justify-center text-lg active:opacity-60"
          style={{ backgroundColor: 'var(--bg2)', color: 'var(--text)' }}>‹</button>
        <p className="text-base font-bold" style={{ color: 'var(--text)' }}>{year}年{month + 1}月</p>
        <button onClick={nextMonth} className="w-11 h-11 rounded-xl flex items-center justify-center text-lg active:opacity-60"
          style={{ backgroundColor: 'var(--bg2)', color: 'var(--text)' }}>›</button>
      </div>

      {/* カレンダー */}
      <div className="rounded-2xl border overflow-hidden" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
        <div className="grid grid-cols-7 border-b" style={{ borderColor: 'var(--border)' }}>
          {DAY_LABELS.map((d, i) => (
            <div key={d} className="py-2 text-center text-xs font-medium"
              style={{ color: i === 0 ? '#f87171' : i === 6 ? '#60a5fa' : 'var(--text3)' }}>{d}</div>
          ))}
        </div>
        {weeks.map((week, wi) => (
          <div key={wi} className="grid grid-cols-7 border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
            {week.map((day, di) => {
              const isToday = day === today.getDate() && month === today.getMonth() && year === today.getFullYear()
              const isSelected = day === selectedDay

              if (tab === 'withdrawal') {
                const dayEvents = day ? eventsOnDay(day) : []
                const hasBankEvent = dayEvents.some(e => e.kind === 'bank')
                const hasCreditEvent = dayEvents.some(e => e.kind === 'credit')
                return (
                  <button key={di} type="button"
                    onClick={() => day && setSelectedDay(isSelected ? null : day)}
                    disabled={!day}
                    className="py-2 flex flex-col items-center gap-0.5 min-h-[56px] transition-colors"
                    style={{ backgroundColor: isSelected ? 'var(--accent)' : 'transparent', opacity: day ? 1 : 0 }}>
                    {day && (
                      <>
                        <span className="text-xs font-medium w-6 h-6 flex items-center justify-center rounded-full"
                          style={{
                            color: isSelected ? '#fff' : isToday ? 'var(--accent)' : di === 0 ? '#f87171' : di === 6 ? '#60a5fa' : 'var(--text)',
                            backgroundColor: isToday && !isSelected ? 'var(--bg3)' : 'transparent',
                            fontWeight: isToday ? 'bold' : 'normal',
                          }}>{day}</span>
                        <div className="flex gap-0.5 justify-center" style={{ color: 'var(--text3)' }}>
                          {hasBankEvent && <Landmark size={10} />}
                          {hasCreditEvent && <CreditCard size={10} />}
                        </div>
                      </>
                    )}
                  </button>
                )
              } else {
                const entry = day ? entryOnDay(day) : null
                const net = (entry?.income ?? 0) - (entry?.expense ?? 0)
                return (
                  <button key={di} type="button"
                    onClick={() => day && setSelectedDay(isSelected ? null : day)}
                    disabled={!day}
                    className="py-1.5 px-0 min-w-0 flex flex-col items-center gap-0.5 min-h-[64px] transition-colors"
                    style={{ backgroundColor: isSelected ? 'var(--accent)' : 'transparent', opacity: day ? 1 : 0 }}>
                    {day && (
                      <>
                        <span className="text-xs font-medium w-6 h-6 flex items-center justify-center rounded-full"
                          style={{
                            color: isSelected ? '#fff' : isToday ? 'var(--accent)' : di === 0 ? '#f87171' : di === 6 ? '#60a5fa' : 'var(--text)',
                            backgroundColor: isToday && !isSelected ? 'var(--bg3)' : 'transparent',
                            fontWeight: isToday ? 'bold' : 'normal',
                          }}>{day}</span>
                        {entry && (
                          <div className="flex flex-col items-center leading-none gap-0.5 w-full px-0.5">
                            {entry.income > 0 && (
                              <span className="leading-tight font-semibold tabular-nums whitespace-nowrap w-full text-center" style={{ color: isSelected ? '#fff' : 'var(--accent)', fontSize: calendarAmountFontSize(entry.income), letterSpacing: '-0.02em' }}>
                                +{formatCalendarAmount(entry.income)}
                              </span>
                            )}
                            {entry.expense > 0 && (
                              <span className="leading-tight font-semibold tabular-nums whitespace-nowrap w-full text-center" style={{ color: isSelected ? '#fca5a5' : '#f87171', fontSize: calendarAmountFontSize(entry.expense), letterSpacing: '-0.02em' }}>
                                -{formatCalendarAmount(entry.expense)}
                              </span>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </button>
                )
              }
            })}
          </div>
        ))}
      </div>

      {/* 凡例 */}
      {tab === 'withdrawal' && (
        <div className="flex gap-4 px-1">
          <span className="text-xs flex items-center gap-1" style={{ color: 'var(--text3)' }}><Landmark size={12} />銀行引き落とし</span>
          <span className="text-xs flex items-center gap-1" style={{ color: 'var(--text3)' }}><CreditCard size={12} />クレカ引き落とし</span>
        </div>
      )}
      {tab === 'balance' && (
        <div className="flex gap-4 px-1">
          <span className="text-xs font-medium" style={{ color: 'var(--accent)' }}>+収入</span>
          <span className="text-xs font-medium" style={{ color: '#f87171' }}>-支出</span>
          <span className="text-xs" style={{ color: 'var(--text3)' }}>金額は円単位</span>
        </div>
      )}

      {/* 選択日の詳細 - 引き落とし */}
      {tab === 'withdrawal' && selectedDay !== null && (
        <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--accent)' }}>
          <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{month + 1}月{selectedDay}日の引き落とし予定</p>
          {selectedEvents.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text3)' }}>この日の予定はありません</p>
          ) : (
            <>
              {selectedEvents.map((e, i) => (
                <div key={i} className="flex items-center gap-3 rounded-xl border px-3 py-3"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--text2)' }}>{e.kind === 'bank' ? <Landmark size={18} /> : <CreditCard size={18} />}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs" style={{ color: 'var(--text3)' }}>{e.kind === 'bank' ? '銀行引き落とし' : 'クレカ引き落とし'}</p>
                    <p className="text-sm font-medium truncate" style={{ color: 'var(--text)' }}>{e.name}</p>
                    {e.debitAccount && <p className="text-xs truncate" style={{ color: 'var(--text3)' }}>口座: {e.debitAccount}</p>}
                  </div>
                  <p className="text-sm font-bold shrink-0" style={{ color: 'var(--text)' }}>
                    {e.amount > 0 ? `¥${e.amount.toLocaleString()}` : '金額変動'}
                  </p>
                </div>
              ))}
              <div className="flex justify-between pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                <span className="text-xs font-medium" style={{ color: 'var(--text3)' }}>合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>
                  ¥{selectedEvents.reduce((s, e) => s + e.amount, 0).toLocaleString()}
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {/* 選択日の詳細 - 収支 */}
      {tab === 'balance' && selectedDay !== null && (
        <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--accent)' }}>
          <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{month + 1}月{selectedDay}日の収支</p>
          {!selectedEntry ? (
            <p className="text-sm" style={{ color: 'var(--text3)' }}>この日の記録はありません</p>
          ) : (
            <>
              {selectedEntry.income > 0 && (
                <div className="flex justify-between items-center rounded-xl border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <span className="text-sm" style={{ color: 'var(--text3)' }}>収入</span>
                  <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>+¥{selectedEntry.income.toLocaleString()}</span>
                </div>
              )}
              {selectedEntry.expense > 0 && (
                <div className="flex justify-between items-center rounded-xl border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <span className="text-sm" style={{ color: 'var(--text3)' }}>支出</span>
                  <span className="text-sm font-bold" style={{ color: '#f87171' }}>-¥{selectedEntry.expense.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                <span className="text-xs font-medium" style={{ color: 'var(--text3)' }}>収支</span>
                <span className="text-sm font-bold" style={{ color: selectedEntry.income - selectedEntry.expense >= 0 ? 'var(--accent)' : '#f87171' }}>
                  {selectedEntry.income - selectedEntry.expense >= 0 ? '+' : ''}¥{(selectedEntry.income - selectedEntry.expense).toLocaleString()}
                </span>
              </div>

              {/* 明細（タップで取引詳細へ） */}
              <div className="flex flex-col gap-1.5 pt-1">
                {selectedEntry.items.map(item => (
                  <button key={item.txnId + item.type} type="button"
                    onClick={() => router.push(`/dashboard/transactions/${item.txnId}?from=${detailFrom}`)}
                    className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left active:opacity-70"
                    style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                    <span className="text-xs truncate" style={{ color: 'var(--text)' }}>{item.description}</span>
                    <span className="text-xs font-medium shrink-0" style={{ color: item.type === 'income' ? 'var(--accent)' : '#f87171' }}>
                      {item.type === 'income' ? '+' : '-'}¥{item.amount.toLocaleString()}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
