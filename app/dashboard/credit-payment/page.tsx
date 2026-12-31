'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { useHousehold } from '@/lib/household'
import { notifyDataChanged } from '@/lib/events'
import { fetchAllRows } from '@/lib/fetchAll'
import { fetchUnpaidDetails } from '@/lib/creditUnpaid'
import { Bell, CreditCard as CreditCardIcon, Landmark } from 'lucide-react'

type CreditCard = { id: string; name: string; account_id: string; closing_day: number | null; payment_day: number | null; debit_pm_id?: string | null }
type BankAccount = { id: string; name: string; account_id: string }

const fmt = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`
const fmtFull = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
// date.toISOString()はUTCに変換されるため、日本時間などUTCより進んだタイムゾーンでは
// ローカル日付の0時が前日にずれてしまう。ローカルの年月日をそのまま文字列化する
const toDateStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// 締め日=31（月末）のようなケースで、その月に存在しない日付にならないよう最終日にクランプする
// （素の new Date(y, m, 31) は2月なら自動的に3月にずれてしまうため）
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

  add(1, 1)    // 元日
  add(2, 11)   // 建国記念の日
  if (year >= 2020) add(2, 23) // 天皇誕生日
  add(4, 29)   // 昭和の日
  add(5, 3)    // 憲法記念日
  add(5, 4)    // みどりの日
  add(5, 5)    // こどもの日
  add(8, 11)   // 山の日
  add(11, 3)   // 文化の日
  add(11, 23)  // 勤労感謝の日

  // ハッピーマンデー（第n月曜日）
  const nthMonday = (month: number, n: number) => {
    const dow = new Date(year, month - 1, 1).getDay()
    return 1 + ((8 - dow) % 7) + (n - 1) * 7
  }
  add(1, nthMonday(1, 2))   // 成人の日
  add(7, nthMonday(7, 3))   // 海の日
  add(9, nthMonday(9, 3))   // 敬老の日
  add(10, nthMonday(10, 2)) // スポーツの日

  // 春分の日・秋分の日（近似式、1980〜2099年で有効）
  add(3, Math.floor(20.8431 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4))
  add(9, Math.floor(23.2488 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4))

  return set
}

// 振替休日（祝日が日曜なら後の最初の非祝日を休日に）・国民の休日（祝日に前後を挟まれた平日）を加味した祝日セット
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

// 銀行休業日か（土日・祝日・振替休日・年末年始12/31〜1/3）
function isBankHoliday(date: Date): boolean {
  const m = date.getMonth() + 1
  const d = date.getDate()
  if ((m === 12 && d === 31) || (m === 1 && d <= 3)) return true
  return getHolidays(date.getFullYear()).has(dateKey(date))
}

// 引き落とし日が土日・祝日・年末年始の場合、実際に銀行が営業している翌営業日にずらす
function rollToBusinessDay(date: Date): Date {
  let d = date
  while (d.getDay() === 0 || d.getDay() === 6 || isBankHoliday(d)) {
    d = addDays(d, 1)
  }
  return d
}

// 直近の引き落とし予定日（今日以降で最も近いpaymentDay）。家計簿に記録して未払いが減れば、
// 今日の日付が締め日を過ぎている場合は自動的に翌月分の日付になる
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

// 直近で締まった、まだ支払っていないサイクル（＝次回の引き落とし対象になる期間）を計算
function getPendingCycle(closingDay: number, paymentDay: number) {
  const today = new Date()
  const y = today.getFullYear()
  const m = today.getMonth()
  const todayDateOnly = new Date(y, m, today.getDate())
  const closingThisMonth = clampedDate(y, m, closingDay)

  // 今月の締め日を過ぎている、またはちょうど締め日なら今月の締めが対象、まだなら先月の締めが対象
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

// 現在進行中（まだ締まっていない）サイクル。引き落としは次回引き落としのさらに次になる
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

type PendingDetail = { key: string; txnId: string; date: string; description: string; amount: number; totalAmount?: number }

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
          className="flex justify-between items-center px-3 py-2 border-t cursor-pointer active:opacity-70"
          style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <p className="text-xs font-medium truncate" style={{ color: 'var(--text)' }}>{d.description || '（内容なし）'}</p>
            <p className="text-xs" style={{ color: 'var(--text3)' }}>{d.date}</p>
          </div>
          <div className="shrink-0 ml-2 text-right">
            <p className="text-xs font-medium" style={{ color: 'var(--text2)' }}>¥{(d.totalAmount ?? d.amount).toLocaleString()}</p>
            {d.totalAmount !== undefined && d.amount !== d.totalAmount && (
              <p className="text-[10px]" style={{ color: 'var(--text3)' }}>未払い残り ¥{d.amount.toLocaleString()}</p>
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
      <div className="rounded-xl border overflow-hidden" style={{ borderColor: pendingAmt > 0 ? '#f87171' : 'var(--border)' }}>
        <div
          onClick={pendingAmt > 0 ? onTogglePending : undefined}
          className="p-3"
          style={{ backgroundColor: 'var(--bg3)', cursor: pendingAmt > 0 ? 'pointer' : 'default' }}
        >
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-semibold flex items-center gap-1" style={{ color: pendingAmt > 0 ? '#f87171' : 'var(--text3)' }}>
              <Bell size={13} />次回引き落とし予定（締まっている未払い分）
              {pendingAmt > 0 && <span className="text-[10px]">{pendingExpanded ? '▲' : '▼'}</span>}
            </span>
            <span className="text-base font-bold" style={{ color: pendingAmt > 0 ? '#f87171' : 'var(--text3)' }}>
              ¥{pendingAmt.toLocaleString()}
            </span>
          </div>
          <span className="text-xs" style={{ color: 'var(--text3)' }}>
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
      <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div
          onClick={openAmt !== 0 ? onToggleOpen : undefined}
          className="p-3"
          style={{ cursor: openAmt !== 0 ? 'pointer' : 'default' }}
        >
          <div className="flex justify-between items-center">
            <span className="text-xs flex items-center gap-1" style={{ color: 'var(--text3)' }}>
              まだ締まっていない利用分（{open.periodLabel}）
              {openAmt !== 0 && <span className="text-[10px]">{openExpanded ? '▲' : '▼'}</span>}
            </span>
            <span className="text-sm font-medium" style={{ color: 'var(--text2)' }}>¥{openAmt.toLocaleString()}</span>
          </div>
          <span className="text-xs" style={{ color: 'var(--text3)' }}>→ {open.paymentLabel}に引き落とし予定</span>
        </div>
        {openExpanded && <DetailList details={openDetails} detailLoading={openDetailLoading} onDetailClick={onDetailClick} />}
      </div>
      <div className="text-xs" style={{ color: 'var(--text3)' }}>
        毎月{card.closing_day}日締め / 翌月{card.payment_day}日払い
      </div>
    </div>
  )
}

export default function CreditPaymentPage() {
  return <Suspense><CreditPaymentContent /></Suspense>
}

function CreditPaymentContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const highlightCardId = searchParams.get('card')
  const { householdId } = useHousehold()
  const [cards, setCards] = useState<CreditCard[]>([])
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([])
  const [balances, setBalances] = useState<Record<string, number>>({})
  const [pendingCycleBalances, setPendingCycleBalances] = useState<Record<string, number>>({}) // 次回引き落とし対象（繰り越し含む未払い全部）
  const [openCycleBalances, setOpenCycleBalances] = useState<Record<string, number>>({}) // 現在進行中のサイクル
  const [latestCycleOnlyBalances, setLatestCycleOnlyBalances] = useState<Record<string, number>>({}) // 直近1サイクルだけの金額（繰り越しの有無を判定する比較用）
  const [selectedCardId, setSelectedCardId] = useState('')
  const [selectedBankPmId, setSelectedBankPmId] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState<{ cardName: string; amount: number; date: string } | null>(null)
  const [formError, setFormError] = useState('')
  // 同じカード・同じ引き落とし日で既に家計簿に記録済みの金額（未来日分は未払い表示に反映されないため見落としやすい）
  const [duplicateAmount, setDuplicateAmount] = useState<number | null>(null)
  // キーは `${cardId}:pending` / `${cardId}:open` の形式（同じカードでも次回引き落とし予定とまだ締まっていない利用分を別々に開閉できるように）
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [detailsByKey, setDetailsByKey] = useState<Record<string, PendingDetail[]>>({})
  const [detailLoadingKey, setDetailLoadingKey] = useState<string | null>(null)

  const toggleDetail = async (key: string, accountId: string, startDate: string, endDate: string) => {
    if (expandedKey === key) { setExpandedKey(null); return }
    setExpandedKey(key)
    if (detailsByKey[key]) return // 取得済みならキャッシュを使う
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

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchData()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, householdId])

  // 記録フォームでカードを選ぶと、金額・引き落とし日・引き落とし口座を自動セットする
  const selectCard = (cardId: string) => {
    setSelectedCardId(cardId)
    const card = cards.find(c => c.id === cardId)
    // 次回引き落とし対象サイクルの金額を自動入力（締め日・支払日が未設定なら未払い合計を使う）
    setAmount(String((card?.closing_day && card?.payment_day ? pendingCycleBalances[cardId] : balances[cardId]) ?? ''))
    // 直近の引き落とし予定日を自動セット（実際に払った日と違う場合は変更してください）
    if (card?.payment_day) {
      setDate(getNextPaymentDate(card.payment_day).paymentDateStr)
    } else {
      setDate(toDateStr(new Date()))
    }
    // 引き落とし口座を自動セット
    if (card?.debit_pm_id) setSelectedBankPmId(card.debit_pm_id)
  }

  // ホーム画面の通知から ?card=<id> 付きで来た場合、そのカードを記録フォームに自動セットし、
  // 明細も自動で開いてすぐ登録できるようにする
  // （残高計算（dataReady）が終わる前に実行すると金額が0円で入ってしまうため、両方揃うまで待つ）
  const [autoExpanded, setAutoExpanded] = useState(false)
  const [dataReady, setDataReady] = useState(false)
  useEffect(() => {
    if (autoExpanded || !highlightCardId || cards.length === 0 || !dataReady) return
    const card = cards.find(c => c.id === highlightCardId)
    if (card && card.closing_day && card.payment_day) {
      selectCard(card.id)
      const pending = getPendingCycle(card.closing_day, card.payment_day)
      toggleDetail(`${card.id}:pending`, card.account_id, pending.cycleStartStr, pending.cycleEndStr)
      setAutoExpanded(true)
      setTimeout(() => {
        document.getElementById(`card-${card.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 100)
    }
  }, [cards, highlightCardId, autoExpanded, dataReady])

  const fetchData = async () => {
    if (!householdId) return
    const { data: pms } = await supabase.from('payment_methods').select('*, accounts(id, name)').eq('household_id', householdId).order('created_at')
    if (!pms) return

    const creditCards: CreditCard[] = pms.filter((p: any) => p.kind === 'credit_card').map((p: any) => ({
      id: p.id, name: p.name, account_id: p.accounts?.id,
      closing_day: p.closing_day, payment_day: p.payment_day, debit_pm_id: p.debit_pm_id,
    }))
    setCards(creditCards)
    setBankAccounts(pms.filter((p: any) => ['bank', 'emoney', 'cash', 'other'].includes(p.kind)).map((p: any) => ({
      id: p.id, name: p.name, account_id: p.accounts?.id,
    })))

    // 全仕訳を取得して残高計算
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
        // 未来日付で登録された引き落とし予定は、その日が来るまで残高に反映しない（貸借対照表と一致させる）
        const cardEntries = entries.filter((e: any) => e.account_id === card.account_id && (e.transactions?.date ?? '') <= todayStr)

        // 累計残高（全期間: 未払い合計）
        const cr = cardEntries.reduce((s: number, e: any) => s + (e.credit_amount ?? 0), 0)
        const dr = cardEntries.reduce((s: number, e: any) => s + (e.debit_amount ?? 0), 0)
        totalBal[card.id] = Math.max(0, cr - dr)

        if (card.closing_day && card.payment_day) {
          // 現在進行中（まだ締まっていない）サイクルの利用額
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
      setDataReady(true)
    }
  }

  const selectedCard = cards.find(c => c.id === selectedCardId)
  const selectedBankPm = bankAccounts.find(b => b.id === selectedBankPmId)
  const cycle = selectedCard?.closing_day && selectedCard?.payment_day
    ? getPendingCycle(selectedCard.closing_day, selectedCard.payment_day) : null

  // 同じカードの引き落としが同じ日付で既に記録されているか調べる。
  // 判定は「そのカード科目への借方（未払いの減少）＋摘要に『引き落とし』を含む」で行う
  // （この画面で記録したものと、同じ摘要で手入力したものが対象。摘要を変えた手入力は拾えない）
  const checkDuplicate = async (card: CreditCard, dateStr: string): Promise<number | null> => {
    if (!card.account_id || !dateStr) return null
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, transactions!inner(date, description)')
      .eq('account_id', card.account_id)
      .eq('transactions.date', dateStr)
      .gt('debit_amount', 0)
    const found = (data ?? []).filter((e: any) => (e.transactions?.description ?? '').includes('引き落とし'))
    if (found.length === 0) return null
    return found.reduce((sum: number, e: any) => sum + (e.debit_amount ?? 0), 0)
  }

  useEffect(() => {
    if (!selectedCard || !date) { setDuplicateAmount(null); return }
    let cancelled = false
    checkDuplicate(selectedCard, date).then(amt => { if (!cancelled) setDuplicateAmount(amt) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCardId, date, success])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedCard || !selectedBankPm || !amount || !date) return
    setFormError('')
    setLoading(true)
    try {
      // 送信直前にもう一度確認する（表示中の警告を見落とした場合の二重登録防止）
      const dup = await checkDuplicate(selectedCard, date)
      if (dup !== null) {
        const ok = confirm(`${selectedCard.name}の引き落としは、${date}分として既に ¥${dup.toLocaleString()} が家計簿に記録されています。このまま記録すると二重登録になります。それでも記録しますか？`)
        if (!ok) return
      }
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { setFormError('ログインが切れているようです。ログインし直してください。'); return }

      const payAmt = Number(amount)
      const { data: txn, error: txnError } = await supabase.from('transactions')
        .insert({ date, description: `${selectedCard.name} 引き落とし`, created_by: session.user.id, household_id: householdId })
        .select().single()
      if (txnError || !txn) { setFormError('記録できませんでした。通信状況を確認して、もう一度お試しください。'); return }

      const { error: entryError } = await supabase.from('journal_entries').insert([
        { transaction_id: txn.id, account_id: selectedCard.account_id, debit_amount: payAmt, credit_amount: 0 },
        { transaction_id: txn.id, account_id: selectedBankPm.account_id, debit_amount: 0, credit_amount: payAmt },
      ])
      if (entryError) { setFormError('記録が途中で失敗しました。取引履歴を確認してください。'); fetchData(); return }

      setSuccess({ cardName: selectedCard.name, amount: payAmt, date })
      setAmount('')
      fetchData()
      notifyDataChanged()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Page>
      <Header title="クレカ引き落とし" backPath="/dashboard" />
      <main className="max-w-lg md:max-w-3xl mx-auto p-4 flex flex-col gap-4">

        {success && (
          <div className="rounded-2xl border p-4 text-center" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--accent)' }}>
            <p className="font-medium" style={{ color: 'var(--accent)' }}>✓ {success.cardName} ¥{success.amount.toLocaleString()} を家計簿に記録しました</p>
            <p className="text-xs mt-1" style={{ color: 'var(--text3)' }}>
              {success.date > toDateStr(new Date())
                ? `${success.date}までは未払い表示のままです（その日になると未払いから差し引かれます）。同じ分をもう一度記録しないでください。`
                : '未払い合計から差し引かれました。'}
            </p>
            <button onClick={() => setSuccess(null)} className="text-xs mt-1" style={{ color: 'var(--text3)' }}>閉じる</button>
          </div>
        )}

        {/* クレカ引き落としを家計簿に記録するフォーム */}
        {cards.length > 0 && (
          <form onSubmit={handleSubmit} className="rounded-2xl border p-4 flex flex-col gap-4 md:max-w-lg md:mx-auto w-full"
            style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            <div>
              <p className="text-xs font-medium" style={{ color: 'var(--text2)' }}>クレカ引き落としを家計簿に記録する</p>
              <p className="text-xs mt-1" style={{ color: 'var(--text3)' }}>実際に銀行から引き落とす操作ではありません。引き落としの予定・結果を家計簿に記録するだけです。</p>
            </div>
            {formError && <p className="text-xs rounded-xl border px-3 py-2" style={{ color: '#ef4444', borderColor: '#ef4444' }}>{formError}</p>}
            {duplicateAmount !== null && (
              <p className="text-xs rounded-xl border px-3 py-2" style={{ color: '#92400e', borderColor: '#f59e0b', backgroundColor: '#fef3c7' }}>
                ⚠ このカード・この引き落とし日分は、既に ¥{duplicateAmount.toLocaleString()} が家計簿に記録されています。二重登録にならないよう確認してください。
              </p>
            )}

            <div>
              <label className="block text-xs mb-1.5" style={{ color: 'var(--text3)' }}>クレジットカード <span style={{ color: '#ef4444' }}>*必須</span></label>
              <select value={selectedCardId} onChange={e => selectCard(e.target.value)}
                className="w-full rounded-xl border px-3 py-2.5 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}>
                <option value="">選択してください</option>
                {cards.map(c => <option key={c.id} value={c.id}>{c.name}（未払 ¥{(balances[c.id] ?? 0).toLocaleString()}）</option>)}
              </select>
            </div>

            {cycle && (
              <div className="rounded-xl p-3 text-xs flex flex-col gap-1" style={{ backgroundColor: 'var(--bg3)' }}>
                <p style={{ color: 'var(--text2)' }}>対象期間：{cycle.periodLabel}</p>
                <p style={{ color: 'var(--text3)' }}>引き落とし予定：{cycle.paymentLabel}</p>
              </div>
            )}

            <div>
              <label className="block text-xs mb-1.5" style={{ color: 'var(--text3)' }}>引き落とし日 <span style={{ color: '#ef4444' }}>*必須</span></label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)}
                className="w-full min-w-0 rounded-xl border px-3 py-2.5 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)', boxSizing: 'border-box' }} />
            </div>

            <div>
              <label className="block text-xs mb-1.5" style={{ color: 'var(--text3)' }}>引き落とし口座 <span style={{ color: '#ef4444' }}>*必須</span></label>
              <select value={selectedBankPmId} onChange={e => setSelectedBankPmId(e.target.value)}
                className="w-full rounded-xl border px-3 py-2.5 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}>
                <option value="">選択してください</option>
                {bankAccounts.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>

            <div>
              <label className="block text-xs mb-1.5" style={{ color: 'var(--text3)' }}>金額 <span style={{ color: '#ef4444' }}>*必須</span></label>
              <div className="flex items-center gap-2 rounded-xl border px-3 py-2.5"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <span style={{ color: 'var(--text3)' }}>¥</span>
                <input type="text" inputMode="numeric" value={amount ? Number(amount).toLocaleString() : ''} onChange={e => setAmount(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="0" className="flex-1 bg-transparent outline-none text-sm"
                  style={{ color: 'var(--text)' }} />
              </div>
            </div>

            <button type="submit" disabled={loading || !selectedCardId || !selectedBankPmId || !amount || !date}
              className="w-full text-white rounded-2xl py-4 text-sm font-bold disabled:opacity-40"
              style={{ backgroundColor: 'var(--accent)' }}>
              {loading ? '記録中...' : '家計簿に記録する'}
            </button>
          </form>
        )}

        {/* カードごとの締め情報 */}
        <div className="flex flex-col gap-4 md:grid md:grid-cols-2 md:items-start">
        {cards.map(card => {
          const pending = card.closing_day && card.payment_day
            ? getPendingCycle(card.closing_day, card.payment_day) : null
          const open = card.closing_day && card.payment_day
            ? getOpenCycle(card.closing_day, card.payment_day) : null
          const debitBankName = card.debit_pm_id
            ? (bankAccounts.find(b => b.id === card.debit_pm_id)?.name ?? null) : null
          return (
            <div key={card.id} id={`card-${card.id}`} className="rounded-2xl border p-4"
              style={{ backgroundColor: 'var(--bg2)', borderColor: card.id === highlightCardId ? 'var(--accent)' : 'var(--border)' }}>
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="font-medium text-sm flex items-center gap-1.5" style={{ color: 'var(--text)' }}><CreditCardIcon size={15} />{card.name}</p>
                  {debitBankName && <p className="text-xs flex items-center gap-1" style={{ color: 'var(--text3)' }}><Landmark size={11} />{debitBankName}</p>}
                </div>
                <span className="text-right shrink-0">
                  <span className="block text-[10px]" style={{ color: 'var(--text3)' }}>未払い合計</span>
                  <span className="text-lg font-bold" style={{ color: 'var(--text)' }}>¥{(balances[card.id] ?? 0).toLocaleString()}</span>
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

        {cards.length === 0 && (
          <div className="rounded-2xl border p-6 text-center" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            <p className="text-sm" style={{ color: 'var(--text3)' }}>クレジットカードがありません</p>
            <p className="text-xs mt-1" style={{ color: 'var(--text3)' }}>設定 → 支払い方法 から追加してください</p>
          </div>
        )}
      </main>
    </Page>
  )
}
