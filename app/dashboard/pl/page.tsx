'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useHousehold } from '@/lib/household'
import { Page, Header } from '@/components/ui'
import { downloadCSV } from '@/lib/csv'
import { periodLabel, shiftMonthStr } from '@/lib/date'
import { Download, Printer } from 'lucide-react'

type CategoryRow = { accountId: string; name: string; amount: number }
type DetailLine = { memo: string; amount: number }
type DetailEntry = { txnId: string; date: string; description: string; total: number; lines: DetailLine[] }

export default function PLPage() {
  const router = useRouter()
  const { householdId } = useHousehold()
  const today = new Date()
  const firstOfMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const [startDate, setStartDate] = useState(firstOfMonth)
  const [endDate, setEndDate] = useState(todayStr)
  // 収支の対象期間。年金が2か月に1回の世帯でも見やすいよう1か月／2か月を切り替える。
  // 開始日を手で変えたら null（自由な期間）になる
  const [span, setSpan] = useState<1 | 2 | null>(1)
  const applySpan = (sp: 1 | 2, end: string = endDate) => {
    setSpan(sp)
    setStartDate(`${shiftMonthStr(end.slice(0, 7), -(sp - 1))}-01`)
  }
  const [incomeRows, setIncomeRows] = useState<CategoryRow[]>([])
  const [expenseRows, setExpenseRows] = useState<CategoryRow[]>([])
  const [costTypeByAccount, setCostTypeByAccount] = useState<Record<string, string>>({})
  const [incomeTypeByAccount, setIncomeTypeByAccount] = useState<Record<string, string>>({})
  const [totalIncome, setTotalIncome] = useState(0)
  const [totalExpense, setTotalExpense] = useState(0)
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState<string | null>(null)
  const [details, setDetails] = useState<DetailEntry[]>([])
  const [detailLoading, setDetailLoading] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchPL()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, startDate, endDate, householdId])

  const fetchPL = async () => {
    if (!householdId) return
    setLoading(true)
    setOpenId(null)

    // 設定画面で科目ごとに指定された固定費/生活費/特別費、定期収入/臨時収入の区分をそのまま使う
    const { data: expAccs } = await supabase
      .from('accounts')
      .select('id, cost_type')
      .eq('type', 'expense')
      .eq('household_id', householdId)
    const map: Record<string, string> = {}
    ;(expAccs ?? []).forEach((a: any) => { map[a.id] = a.cost_type ?? '生活費' })
    setCostTypeByAccount(map)

    const { data: incAccs } = await supabase
      .from('accounts')
      .select('id, income_type')
      .eq('type', 'income')
      .eq('household_id', householdId)
    const incMap2: Record<string, string> = {}
    ;(incAccs ?? []).forEach((a: any) => { incMap2[a.id] = a.income_type ?? '定期収入' })
    setIncomeTypeByAccount(incMap2)

    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, account_id, accounts(id, name, type), transactions!inner(date)')
      .gte('transactions.date', startDate)
      .lte('transactions.date', endDate)

    if (data) {
      const incMap: Record<string, { name: string; amount: number; accountId: string }> = {}
      const expMap: Record<string, { name: string; amount: number; accountId: string }> = {}
      let incTotal = 0, expTotal = 0

      data.forEach((e: any) => {
        const type = e.accounts?.type
        const name = e.accounts?.name ?? '不明'
        const accountId = e.account_id
        if (type === 'income' && e.credit_amount > 0) {
          if (!incMap[accountId]) incMap[accountId] = { name, amount: 0, accountId }
          incMap[accountId].amount += e.credit_amount
          incTotal += e.credit_amount
        }
        if (type === 'expense' && e.debit_amount !== 0) {
          if (!expMap[accountId]) expMap[accountId] = { name, amount: 0, accountId }
          expMap[accountId].amount += e.debit_amount
          expTotal += e.debit_amount
        }
      })

      setIncomeRows(Object.values(incMap).map(v => ({ accountId: v.accountId, name: v.name, amount: v.amount })).sort((a, b) => b.amount - a.amount))
      setExpenseRows(Object.values(expMap).map(v => ({ accountId: v.accountId, name: v.name, amount: v.amount })).sort((a, b) => b.amount - a.amount))
      setTotalIncome(incTotal)
      setTotalExpense(expTotal)
    }
    setLoading(false)
  }

  const [expandedTxn, setExpandedTxn] = useState<string | null>(null)

  const toggleDetail = async (accountId: string, type: 'income' | 'expense') => {
    if (openId === accountId) { setOpenId(null); setExpandedTxn(null); return }
    setOpenId(accountId)
    setDetails([])
    setDetailLoading(true)
    setExpandedTxn(null)
    const amtField = type === 'income' ? 'credit_amount' : 'debit_amount'
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, memo, transactions!inner(id, date, description, memo)')
      .eq('account_id', accountId)
      .gte('transactions.date', startDate)
      .lte('transactions.date', endDate)
      .order('transactions(date)', { ascending: false })
    if (data) {
      // 同一取引（txnId）でグループ化
      const grouped: Record<string, DetailEntry> = {}
      data.filter((e: any) => (e[amtField] ?? 0) !== 0).forEach((e: any) => {
        const txnId = e.transactions?.id
        if (!grouped[txnId]) {
          grouped[txnId] = {
            txnId,
            date: e.transactions?.date ?? '',
            description: e.transactions?.description ?? '',
            total: 0,
            lines: [],
          }
        }
        grouped[txnId].total += e[amtField] ?? 0
        const lineMemo = e.memo || e.transactions?.memo || ''
        grouped[txnId].lines.push({ memo: lineMemo, amount: e[amtField] ?? 0 })
      })
      setDetails(Object.values(grouped))
    }
    setDetailLoading(false)
  }

  const net = totalIncome - totalExpense
  const regularIncomeRows = incomeRows.filter(r => (incomeTypeByAccount[r.accountId] ?? '定期収入') === '定期収入')
  const specialIncomeRows = incomeRows.filter(r => incomeTypeByAccount[r.accountId] === '臨時収入')
  const totalRegularIncome = regularIncomeRows.reduce((s, r) => s + r.amount, 0)
  const totalSpecialIncome = specialIncomeRows.reduce((s, r) => s + r.amount, 0)
  const fixedExpenseRows = expenseRows.filter(r => costTypeByAccount[r.accountId] === '固定費')
  const livingExpenseRows = expenseRows.filter(r => (costTypeByAccount[r.accountId] ?? '生活費') === '生活費')
  const specialExpenseRows = expenseRows.filter(r => costTypeByAccount[r.accountId] === '特別費')
  const totalFixed = fixedExpenseRows.reduce((s, r) => s + r.amount, 0)
  const totalLiving = livingExpenseRows.reduce((s, r) => s + r.amount, 0)
  const totalSpecial = specialExpenseRows.reduce((s, r) => s + r.amount, 0)

  const renderRows = (rows: CategoryRow[], type: 'income' | 'expense') =>
    rows.map(row => (
      <div key={row.accountId}>
        <div
          onClick={() => toggleDetail(row.accountId, type)}
          className="flex justify-between items-center px-4 py-2.5 border-b cursor-pointer active:opacity-70"
          style={{ borderColor: 'var(--border)' }}
        >
          <span className="text-sm flex items-center gap-1.5" style={{ color: 'var(--text2)' }}>
            {row.name}
            <span className="no-print text-xs" style={{ color: 'var(--text3)' }}>{openId === row.accountId ? '▲' : '▼'}</span>
          </span>
          <span className="text-sm font-medium" style={{ color: 'var(--text)' }}>¥{row.amount.toLocaleString()}</span>
        </div>
        {openId === row.accountId && (
          <div style={{ backgroundColor: 'var(--bg3)' }}>
            {detailLoading ? (
              <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>読み込み中...</p>
            ) : details.length === 0 ? (
              <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>明細なし</p>
            ) : details.map((d, i) => (
              <div key={i} className="border-b" style={{ borderColor: 'var(--border)' }}>
                {/* グループ行：同日・同店・合計 */}
                <div
                  onClick={() => setExpandedTxn(expandedTxn === d.txnId ? null : d.txnId)}
                  className="flex justify-between items-center px-6 py-2 cursor-pointer active:opacity-70"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium truncate" style={{ color: 'var(--text)' }}>{d.description || '（内容なし）'}</p>
                    <p className="text-xs" style={{ color: 'var(--text3)' }}>{d.date}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 ml-2">
                    <span className="text-xs font-medium" style={{ color: type === 'income' ? 'var(--accent)' : 'var(--text2)' }}>
                      ¥{d.total.toLocaleString()}
                    </span>
                    {(d.lines.length > 1 || d.lines.some(l => l.memo)) && <span className="text-[10px]" style={{ color: 'var(--text3)' }}>{expandedTxn === d.txnId ? '▲' : '▼'}</span>}
                  </div>
                </div>
                {/* 展開：内容・各金額 */}
                {expandedTxn === d.txnId && (
                  <div className="pb-1" style={{ backgroundColor: 'var(--bg2)' }}>
                    {d.lines.map((line, j) => (
                      <div key={j} className="flex justify-between items-center px-8 py-1">
                        <p className="text-xs" style={{ color: 'var(--text3)' }}>{line.memo || '（メモなし）'}</p>
                        <p className="text-xs" style={{ color: 'var(--text3)' }}>¥{line.amount.toLocaleString()}</p>
                      </div>
                    ))}
                    <div className="px-6 pt-1">
                      <button onClick={() => router.push(`/dashboard/transactions/${d.txnId}?from=pl`)}
                        className="text-xs" style={{ color: 'var(--accent)' }}>
                        取引詳細 →
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    ))

  const handleExportCSV = () => {
    const rows: (string | number)[][] = [['区分', '科目', '金額']]
    regularIncomeRows.forEach(r => rows.push(['収入（定期収入）', r.name, r.amount]))
    rows.push(['収入（定期収入）', '定期収入合計', totalRegularIncome])
    specialIncomeRows.forEach(r => rows.push(['収入（臨時収入）', r.name, r.amount]))
    rows.push(['収入（臨時収入）', '臨時収入合計', totalSpecialIncome])
    rows.push(['収入', '収入合計', totalIncome])
    fixedExpenseRows.forEach(r => rows.push(['支出（固定費）', r.name, r.amount]))
    rows.push(['支出（固定費）', '固定費合計', totalFixed])
    livingExpenseRows.forEach(r => rows.push(['支出（生活費）', r.name, r.amount]))
    rows.push(['支出（生活費）', '生活費合計', totalLiving])
    specialExpenseRows.forEach(r => rows.push(['支出（特別費）', r.name, r.amount]))
    rows.push(['支出（特別費）', '特別費合計', totalSpecial])
    rows.push(['支出', '支出合計', totalExpense])
    rows.push(['', '当期収支', net])
    downloadCSV(`収支_${startDate}_${endDate}.csv`, rows)
  }

  return (
    <Page>
      <Header title="資産・収支" backPath="/dashboard" right={
        <div className="flex gap-2">
          <button onClick={handleExportCSV} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Download size={12} />CSV</button>
          <button onClick={() => window.print()} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Printer size={12} />印刷/PDF</button>
        </div>
      } />
      <main className="max-w-lg mx-auto p-4 flex flex-col gap-4">
        <p className="print-only print-period">収支　対象期間：{startDate} 〜 {endDate}</p>
        <p className="no-print text-xs px-1" style={{ color: 'var(--text3)' }}>対象期間：{startDate} 〜 {endDate}（この期間の収入と支出）</p>

        {/* タブ：収支／資産（内部的には損益計算書／貸借対照表） */}
        <div className="no-print flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
          <button className="flex-1 py-2 text-sm font-medium" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>収支</button>
          <button onClick={() => router.replace('/dashboard/balance-sheet')}
            className="flex-1 py-2 text-sm font-medium transition-colors" style={{ backgroundColor: 'var(--bg2)', color: 'var(--text3)' }}>資産</button>
        </div>

        <div className="no-print flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
          {([1, 2] as const).map(sp => (
            <button key={sp} onClick={() => applySpan(sp)} aria-pressed={span === sp}
              className="flex-1 py-2 text-sm font-medium transition-colors"
              style={{ backgroundColor: span === sp ? 'var(--accent)' : 'var(--bg2)', color: span === sp ? '#fff' : 'var(--text3)' }}>
              {sp}か月
            </button>
          ))}
        </div>
        {span && (
          <p className="no-print text-xs px-1 -mt-2" style={{ color: 'var(--text3)' }}>
            {periodLabel(endDate.slice(0, 7), span)}の収支{span === 2 ? '（終了日の月と前月の合計）' : ''}
          </p>
        )}

        <div className="no-print rounded-2xl border p-3 sm:p-4 flex gap-2 sm:gap-3" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          <div className="flex-1 min-w-0">
            <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>開始日</label>
            <input type="date" value={startDate} onChange={e => { setSpan(null); setStartDate(e.target.value) }}
              className="w-full min-w-0 rounded-xl border px-2 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
          </div>
          <div className="flex-1 min-w-0">
            <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>終了日</label>
            <input type="date" value={endDate} onChange={e => { setEndDate(e.target.value); if (span && e.target.value) applySpan(span, e.target.value) }}
              className="w-full min-w-0 rounded-xl border px-2 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
          </div>
        </div>

        {loading ? (
          <p className="text-center py-8" style={{ color: 'var(--text3)' }}>読み込み中...</p>
        ) : (
          <>
            {/* 収入(定期/臨時) → 支出(固定費/生活費/特別費) → 当期収支 の縦並び、1枠につなげる（画面幅によらず共通） */}
            <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <div className="px-4 py-3 border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--accent)' }}>収入の部（定期収入）</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {regularIncomeRows.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                ) : renderRows(regularIncomeRows, 'income')}
              </div>
              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>定期収入合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>¥{totalRegularIncome.toLocaleString()}</span>
              </div>

              <div className="px-4 py-3 border-t border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--accent)' }}>収入の部（臨時収入）</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {specialIncomeRows.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                ) : renderRows(specialIncomeRows, 'income')}
              </div>
              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>臨時収入合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>¥{totalSpecialIncome.toLocaleString()}</span>
              </div>

              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>収入合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>¥{totalIncome.toLocaleString()}</span>
              </div>

              <div className="px-4 py-3 border-t border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--text2)' }}>支出の部（固定費）</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {fixedExpenseRows.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                ) : renderRows(fixedExpenseRows, 'expense')}
              </div>
              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>固定費合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>¥{totalFixed.toLocaleString()}</span>
              </div>

              <div className="px-4 py-3 border-t border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--text2)' }}>支出の部（生活費）</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {livingExpenseRows.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                ) : renderRows(livingExpenseRows, 'expense')}
              </div>
              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>生活費合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>¥{totalLiving.toLocaleString()}</span>
              </div>

              <div className="px-4 py-3 border-t border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <p className="text-xs font-bold" style={{ color: 'var(--text2)' }}>支出の部（特別費）</p>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {specialExpenseRows.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                ) : renderRows(specialExpenseRows, 'expense')}
              </div>
              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: '#b45309' }}>特別費合計</span>
                <span className="text-sm font-bold" style={{ color: '#b45309' }}>¥{totalSpecial.toLocaleString()}</span>
              </div>

              <div className="flex justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>支出合計</span>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>¥{totalExpense.toLocaleString()}</span>
              </div>

              <div className="px-4 py-4 border-t" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                <div className="flex justify-between items-center">
                  <span className="font-bold" style={{ color: 'var(--text)' }}>当期収支（収入合計−支出合計）</span>
                  <span className="text-2xl font-bold" style={{ color: net >= 0 ? 'var(--accent)' : 'var(--text)' }}>
                    {net >= 0 ? '+' : ''}¥{net.toLocaleString()}
                  </span>
                </div>
                <p className="text-xs mt-1" style={{ color: 'var(--text3)' }}>
                  {net >= 0 ? '黒字' : '赤字'} / 支出合計は収入合計の{totalIncome > 0 ? Math.round((totalExpense / totalIncome) * 100) : 0}%
                </p>
              </div>
            </div>

          </>
        )}
      </main>
    </Page>
  )
}
