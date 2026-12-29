'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { DATA_CHANGED_EVENT } from '@/lib/events'
import { fetchAllRows } from '@/lib/fetchAll'
import { fetchUnpaidDetails } from '@/lib/creditUnpaid'
import { Bell, CreditCard as CreditCardIcon, Landmark } from 'lucide-react'

type CreditCard = { id: string; name: string; account_id: string; closing_day: number | null; payment_day: number | null; debit_pm_id?: string | null }
type BankAccount = { id: string; name: string; account_id: string }
type PendingDetail = { key: string; txnId: string; date: string; description: string; amount: number; totalAmount?: number }

const fmt = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`
const fmtFull = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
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

const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// 指定年の日本の祝日（固定祝日・ハッピーマンデー・春分秋分）をYYYY-MM-DD形式のSetで返す
function getBaseHolidays(year: number): Set<string> {
  const set = new Set<string>()
  const add = (m: number, d: number) => set.add(dateKey(new Date(year, m - 1, d)))

  add(1, 1)
  add(2, 11)
  if (year >= 2020) add(2, 23)
  add(4, 29)
  add(5, 3)
  add(5, 4)
  add(5, 5)
  add(8, 11)
  add(11, 3)
  add(11, 23)

  const nthMonday = (month: number, n: number) => {
    const dow = new Date(year, month - 1, 1).getDay()
    return 1 + ((8 - dow) % 7) + (n - 1) * 7
  }
  add(1, nthMonday(1, 2))
  add(7, nthMonday(7, 3))
  add(9, nthMonday(9, 3))
  add(10, nthMonday(10, 2))

  add(3, Math.floor(20.8431 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4))
  add(9, Math.floor(23.2488 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4))

  return set
}

function getHolidays(year: number): Set<string> {
  const base = getBaseHolidays(year)
  const result = new Set(base)

  base.forEach(k => {
    const d = new Date(k + 'T00:00:00')
    if (d.getDay() !== 0) return
    let next = addDays(d, 1)
    while (result.has(dateKey(next))) next = addDays(next, 1)
    result.add(dateKey(next))
  })

  for (let d = new Date(year, 0, 1); d.getFullYear() === year; d = addDays(d, 1)) {
    if (d.getDay() === 0 || result.has(dateKey(d))) continue
    if (result.has(dateKey(addDays(d, -1))) && result.has(dateKey(addDays(d, 1)))) result.add(dateKey(d))
  }

  return result
}

function isBankHoliday(date: Date): boolean {
  const m = date.getMonth() + 1
  const d = date.getDate()
  if ((m === 12 && d === 31) || (m === 1 && d <= 3)) return true
  return getHolidays(date.getFullYear()).has(dateKey(date))
}

function rollToBusinessDay(date: Date): Date {
  let d = date
  while (d.getDay() === 0 || d.getDay() === 6 || isBankHoliday(d)) {
    d = addDays(d, 1)
  }
  return d
}

function getNextPaymentDate(paymentDay: number) {
  const today = new Date()
  const y = today.getFullYear()
  const m = today.getMonth()
  const todayDateOnly = new Date(y, m, today.getDate())
  const thisMonthPayment = clampedDate(y, m, paymentDay)
  const paymentDate = rollToBusinessDay(todayDateOnly > thisMonthPayment ? clampedDate(y, m + 1, paymentDay) : thisMonthPayment)
  return {
    paymentLabel: fmtFull(paymentDate),
    paymentDateStr: toDateStr(paymentDate),
  }
}

function getPendingCycle(closingDay: number, paymentDay: number) {
  const today = new Date()
  const y = today.getFullYear()
  const m = today.getMonth()
  const todayDateOnly = new Date(y, m, today.getDate())
  const closingThisMonth = clampedDate(y, m, closingDay)

  const cycleEnd = todayDateOnly >= closingThisMonth ? closingThisMonth : clampedDate(y, m - 1, closingDay)
  const cycleStart = addDays(clampedDate(cycleEnd.getFullYear(), cycleEnd.getMonth() - 1, closingDay), 1)
  const { paymentLabel, paymentDateStr } = getNextPaymentDate(paymentDay)

  return {
    periodLabel: `${fmt(cycleStart)} 〜 ${fmt(cycleEnd)}`,
    paymentLabel,
    cycleStartStr: toDateStr(cycleStart),
    cycleEndStr: toDateStr(cycleEnd),
    paymentDateStr,
  }
}

function getOpenCycle(closingDay: number, paymentDay: number) {
  const today = new Date()
  const y = today.getFullYear()
  const m = today.getMonth()
  const todayDateOnly = new Date(y, m, today.getDate())
  const closingThisMonth = clampedDate(y, m, closingDay)

  let cycleStart: Date, cycleEnd: Date, paymentDate: Date

  if (todayDateOnly < closingThisMonth) {
    cycleEnd = closingThisMonth
    cycleStart = addDays(clampedDate(y, m - 1, closingDay), 1)
    paymentDate = clampedDate(y, m + 1, paymentDay)
  } else {
    cycleStart = addDays(closingThisMonth, 1)
    cycleEnd = clampedDate(y, m + 1, closingDay)
    paymentDate = clampedDate(y, m + 2, paymentDay)
  }
  paymentDate = rollToBusinessDay(paymentDate)

  return {
    periodLabel: `${fmt(cycleStart)} 〜 ${fmt(cycleEnd)}`,
    paymentLabel: fmtFull(paymentDate),
    cycleStartStr: toDateStr(cycleStart),
    cycleEndStr: toDateStr(cycleEnd),
    paymentDateStr: toDateStr(paymentDate),
  }
}

function DetailList({ details, detailLoading, onDetailClick }: {
  details: PendingDetail[]
  detailLoading: boolean
  onDetailClick: (txnId: string) => void
}) {
  return (
    <div style={{ backgroundColor: 'var(--bg2)', borderTop: '1px solid var(--border)' }}>
      {detailLoading ? (
        <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>読み込み中...</p>
      ) : details.length === 0 ? (
        <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>明細なし</p>
      ) : details.map(d => (
        <div key={d.key} onClick={() => onDetailClick(d.txnId)}
          className="flex justify-between items-center gap-3 px-4 py-3 min-h-[52px] border-t cursor-pointer active:opacity-70"
          style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <p className="text-[13px] font-semibold truncate" style={{ color: 'var(--text)' }}>{d.description || '（内容なし）'}</p>
            <p className="text-[11px] tabular-nums" style={{ color: 'var(--text3)' }}>{d.date}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-bold tabular-nums" style={{ color: 'var(--text)' }}>¥{(d.totalAmount ?? d.amount).toLocaleString()}</p>
            {d.totalAmount !== undefined && d.amount !== d.totalAmount && (
              <p className="text-[11px] tabular-nums" style={{ color: 'var(--text3)' }}>未払い残り ¥{d.amount.toLocaleString()}</p>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function CardCycleInfo({ pending, open, card, pendingCycleBalances, openCycleBalances, latestCycleOnlyBalances,
  pendingExpanded, onTogglePending, pendingDetails, pendingDetailLoading,
  openExpanded, onToggleOpen, openDetails, openDetailLoading,
  onDetailClick }: {
  pending: ReturnType<typeof getPendingCycle>
  open: ReturnType<typeof getOpenCycle>
  card: CreditCard
  pendingCycleBalances: Record<string, number>
  openCycleBalances: Record<string, number>
  latestCycleOnlyBalances: Record<string, number>
  pendingExpanded: boolean
  onTogglePending: () => void
  pendingDetails: PendingDetail[]
  pendingDetailLoading: boolean
  openExpanded: boolean
  onToggleOpen: () => void
  openDetails: PendingDetail[]
  openDetailLoading: boolean
  onDetailClick: (txnId: string) => void
}) {
  const pendingAmt = pendingCycleBalances[card.id] ?? 0
  const openAmt = openCycleBalances[card.id] ?? 0
  const latestOnlyAmt = latestCycleOnlyBalances[card.id] ?? 0
  const carryOverAmt = Math.max(0, pendingAmt - latestOnlyAmt)
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl border overflow-hidden" style={{ borderColor: pendingAmt > 0 ? '#f3b8b8' : 'var(--border)' }}>
        <div
          onClick={pendingAmt > 0 ? onTogglePending : undefined}
          className="px-4 py-3.5"
          style={{ backgroundColor: pendingAmt > 0 ? 'color-mix(in srgb, #dc2626 6%, var(--bg2))' : 'var(--bg3)', cursor: pendingAmt > 0 ? 'pointer' : 'default' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: pendingAmt > 0 ? '#b91c1c' : 'var(--text3)' }}>
              <Bell size={14} />次回引き落とし予定（締まっている未払い分）
            </span>
            {pendingAmt > 0 && <span className="text-[11px] shrink-0" style={{ color: 'var(--text3)' }}>{pendingExpanded ? '▲' : '▼'}</span>}
          </div>
          <p className="text-[26px] leading-tight font-extrabold tabular-nums tracking-tight mt-1" style={{ color: pendingAmt > 0 ? '#b91c1c' : 'var(--text3)' }}>
            ¥{pendingAmt.toLocaleString()}
          </p>
          <span className="text-xs tabular-nums" style={{ color: 'var(--text3)' }}>
            対象期間：{pending.periodLabel}の利用分 → {pending.paymentLabel}に引き落とし予定
          </span>
          {carryOverAmt > 0 && (
            <p className="text-xs mt-1" style={{ color: '#92400e' }}>
              ⚠ 前回までの未払い分 ¥{carryOverAmt.toLocaleString()} を含みます
            </p>
          )}
        </div>
        {pendingExpanded && <DetailList details={pendingDetails} detailLoading={pendingDetailLoading} onDetailClick={onDetailClick} />}
      </div>
      <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div
          onClick={openAmt !== 0 ? onToggleOpen : undefined}
          className="px-4 py-3.5"
          style={{ cursor: openAmt !== 0 ? 'pointer' : 'default' }}
        >
          <div className="flex justify-between items-center gap-2">
            <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--text3)' }}>
              まだ締まっていない利用分（{open.periodLabel}）
            </span>
            {openAmt !== 0 && <span className="text-[11px] shrink-0" style={{ color: 'var(--text3)' }}>{openExpanded ? '▲' : '▼'}</span>}
          </div>
          <p className="text-lg leading-tight font-bold tabular-nums mt-0.5" style={{ color: 'var(--text2)' }}>¥{openAmt.toLocaleString()}</p>
          <span className="text-xs tabular-nums" style={{ color: 'var(--text3)' }}>→ {open.paymentLabel}に引き落とし予定</span>
        </div>
        {openExpanded && <DetailList details={openDetails} detailLoading={openDetailLoading} onDetailClick={onDetailClick} />}
      </div>
      <div className="text-[11px] tabular-nums px-1" style={{ color: 'var(--text3)' }}>
        毎月{card.closing_day}日締め / 翌月{card.payment_day}日払い
      </div>
    </div>
  )
}

// ホーム画面埋め込み・単独ページ両方から使う、クレカ引き落とし状況の一覧（読み取り専用・登録フォームは含まない）
export function CreditCardSummaryList({ highlightCardId }: { highlightCardId?: string }) {
  const router = useRouter()
  const [cards, setCards] = useState<CreditCard[]>([])
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([])
  const [balances, setBalances] = useState<Record<string, number>>({})
  const [pendingCycleBalances, setPendingCycleBalances] = useState<Record<string, number>>({})
  const [openCycleBalances, setOpenCycleBalances] = useState<Record<string, number>>({})
  const [latestCycleOnlyBalances, setLatestCycleOnlyBalances] = useState<Record<string, number>>({})
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [detailsByKey, setDetailsByKey] = useState<Record<string, PendingDetail[]>>({})
  const [detailLoadingKey, setDetailLoadingKey] = useState<string | null>(null)

  const toggleDetail = async (key: string, accountId: string, startDate: string, endDate: string) => {
    if (expandedKey === key) { setExpandedKey(null); return }
    setExpandedKey(key)
    if (detailsByKey[key]) return
    setDetailLoadingKey(key)
    // 引き落とし予定の明細は、支払い済みを除いた「未払い分だけ」を出す
    if (key.endsWith(':pending')) {
      const unpaid = await fetchUnpaidDetails(accountId, endDate)
      setDetailsByKey(prev => ({ ...prev, [key]: unpaid }))
      setDetailLoadingKey(null)
      return
    }
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, transactions!inner(id, date, description)')
      .eq('account_id', accountId)
      .gte('transactions.date', startDate)
      .lte('transactions.date', endDate)
      .order('transactions(date)', { ascending: false })
    if (data) {
      const map: Record<string, PendingDetail> = {}
      const order: string[] = []
      data.forEach((e: any) => {
        const txnId = e.transactions?.id ?? ''
        const mapKey = `${e.transactions?.date}|||${e.transactions?.description}`
        if (!map[mapKey]) { map[mapKey] = { key: mapKey, txnId, date: e.transactions?.date ?? '', description: e.transactions?.description ?? '', amount: 0 }; order.push(mapKey) }
        // 値引きのマイナス明細と返金（借方）を含めた取引合計にする。引き落とし自体は利用分ではないので除く
        if (!(e.transactions?.description ?? '').includes('引き落とし')) {
          map[mapKey].amount += (e.credit_amount ?? 0) - (e.debit_amount ?? 0)
        }
      })
      setDetailsByKey(prev => ({ ...prev, [key]: order.map(k => map[k]).filter(d => d.amount !== 0) }))
    }
    setDetailLoadingKey(null)
  }

  const fetchData = async () => {
    const { data: pms } = await supabase.from('payment_methods').select('*, accounts(id, name)').order('created_at')
    if (!pms) return

    const creditCards: CreditCard[] = pms.filter((p: any) => p.kind === 'credit_card').map((p: any) => ({
      id: p.id, name: p.name, account_id: p.accounts?.id,
      closing_day: p.closing_day, payment_day: p.payment_day, debit_pm_id: p.debit_pm_id,
    }))
    setCards(creditCards)
    setBankAccounts(pms.filter((p: any) => ['bank', 'emoney', 'cash', 'other'].includes(p.kind)).map((p: any) => ({
      id: p.id, name: p.name, account_id: p.accounts?.id,
    })))

    const entries = await fetchAllRows(() => supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, account_id, transactions!inner(date, description)')
      .order('id'))

    if (entries) {
      const today = new Date()
      const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      const totalBal: Record<string, number> = {}
      const pendingBal: Record<string, number> = {}
      const openBal: Record<string, number> = {}
      const latestCycleOnlyBal: Record<string, number> = {}

      creditCards.forEach(card => {
        if (!card.account_id) return
        const cardEntries = entries.filter((e: any) => e.account_id === card.account_id && (e.transactions?.date ?? '') <= todayStr)

        const cr = cardEntries.reduce((s: number, e: any) => s + (e.credit_amount ?? 0), 0)
        const dr = cardEntries.reduce((s: number, e: any) => s + (e.debit_amount ?? 0), 0)
        totalBal[card.id] = Math.max(0, cr - dr)

        if (card.closing_day && card.payment_day) {
          const open = getOpenCycle(card.closing_day, card.payment_day)
          const openEntries = cardEntries.filter((e: any) => {
            const d = e.transactions?.date ?? ''
            return d >= open.cycleStartStr && d <= open.cycleEndStr && !(e.transactions?.description ?? '').includes('引き落とし')
          })
          openBal[card.id] = openEntries.reduce((s: number, e: any) => s + (e.credit_amount ?? 0) - (e.debit_amount ?? 0), 0)

          // 「引き落とし予定」は、未払い合計から現在進行中（まだ締まっていない）サイクル分を除いた金額にする。
          // 直近1サイクルだけを見て計算すると、引き落とし登録を忘れたまま次のサイクルに入ったときに
          // 「次回分の金額」にすり替わって、前のサイクルの未払い分が画面から消えてしまうため、
          // 締まっている分はすべて合算して表示する（繰り越しがあれば自動的に含まれる）
          pendingBal[card.id] = Math.max(0, totalBal[card.id] - openBal[card.id])

          // 繰り越しがあるかどうかの表示判定用に、直近1サイクル分だけの金額も別途計算しておく
          const pending = getPendingCycle(card.closing_day, card.payment_day)
          const latestCycleEntries = cardEntries.filter((e: any) => {
            const d = e.transactions?.date ?? ''
            return d >= pending.cycleStartStr && d <= pending.cycleEndStr && !(e.transactions?.description ?? '').includes('引き落とし')
          })
          latestCycleOnlyBal[card.id] = latestCycleEntries.reduce((s: number, e: any) => s + (e.credit_amount ?? 0) - (e.debit_amount ?? 0), 0)
        }
      })
      setBalances(totalBal)
      setPendingCycleBalances(pendingBal)
      setOpenCycleBalances(openBal)
      setLatestCycleOnlyBalances(latestCycleOnlyBal)
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) fetchData()
    })
  }, [])

  // 他の画面でクレカの取引を入力・削除してから戻ってきたときに古い残高のままにならないようにする
  useEffect(() => {
    const refresh = () => fetchData()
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

  if (cards.length === 0) return null

  return (
    <div className="flex flex-col gap-4">
      {cards.map(card => {
        const pending = card.closing_day && card.payment_day ? getPendingCycle(card.closing_day, card.payment_day) : null
        const open = card.closing_day && card.payment_day ? getOpenCycle(card.closing_day, card.payment_day) : null
        const debitBankName = card.debit_pm_id ? (bankAccounts.find(b => b.id === card.debit_pm_id)?.name ?? null) : null
        return (
          <div key={card.id} id={`card-${card.id}`} className="card-surface rounded-[20px] border p-5"
            style={card.id === highlightCardId ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent)' } : undefined}>
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}>
                  <CreditCardIcon size={18} />
                </span>
                <div className="min-w-0">
                  <p className="font-bold text-[15px] truncate" style={{ color: 'var(--text)' }}>{card.name}</p>
                  {debitBankName && <p className="text-xs flex items-center gap-1 truncate" style={{ color: 'var(--text3)' }}><Landmark size={11} />{debitBankName}</p>}
                </div>
              </div>
              <span className="text-right shrink-0">
                <span className="block text-[11px] font-semibold" style={{ color: 'var(--text3)' }}>未払い合計</span>
                <span className="block text-[22px] leading-tight font-extrabold tabular-nums tracking-tight" style={{ color: 'var(--text)' }}>¥{(balances[card.id] ?? 0).toLocaleString()}</span>
              </span>
            </div>
            {/* 引き落とし予定は繰り越し分も合算して表示しているため、明細も直近1サイクルだけでなく
                未払いが始まった可能性のある期間すべて（開始日は十分古い日付）から取得する */}
            {pending && open ? (
              <CardCycleInfo
                pending={pending}
                open={open}
                card={card}
                pendingCycleBalances={pendingCycleBalances}
                openCycleBalances={openCycleBalances}
                latestCycleOnlyBalances={latestCycleOnlyBalances}
                pendingExpanded={expandedKey === `${card.id}:pending`}
                onTogglePending={() => toggleDetail(`${card.id}:pending`, card.account_id, '2000-01-01', pending.cycleEndStr)}
                pendingDetails={detailsByKey[`${card.id}:pending`] ?? []}
                pendingDetailLoading={detailLoadingKey === `${card.id}:pending`}
                openExpanded={expandedKey === `${card.id}:open`}
                onToggleOpen={() => toggleDetail(`${card.id}:open`, card.account_id, open.cycleStartStr, open.cycleEndStr)}
                openDetails={detailsByKey[`${card.id}:open`] ?? []}
                openDetailLoading={detailLoadingKey === `${card.id}:open`}
                onDetailClick={(txnId) => router.push(`/dashboard/transactions/${txnId}?from=credit-payment&card=${card.id}`)}
              />
            ) : (
              <p className="text-xs" style={{ color: 'var(--text3)' }}>設定から締め日・引き落とし日を設定してください</p>
            )}
          </div>
        )
      })}
    </div>
  )
}
