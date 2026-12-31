'use client'

import { useEffect, useRef, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useHousehold } from '@/lib/household'
import { Page, Header } from '@/components/ui'
import { useTheme } from '@/lib/theme'
import { monthEndStr, periodLabel } from '@/lib/date'
import { fetchAllRows } from '@/lib/fetchAll'

type CategoryTotal = { name: string; total: number; color: string; prevTotal: number; budget: number }
type MonthlyData2 = { month: string; amount: number }
type StackMonth = { month: string; items: { name: string; amount: number; color: string }[] }

// YYYY-MM文字列を純粋な数値計算で前後にずらす（Dateのタイムゾーン変換を経由しないので日本時間でもズレない）
function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const total = y * 12 + (m - 1) + delta
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  return `${ny}-${String(nm).padStart(2, '0')}`
}

const NEGATIVE_COLOR = '#f87171'

// テーマのアクセントカラーを起点に、被りのない色パレットを必要な数だけ生成する
// （テーマのアクセント色が固定パレットの色と偶然一致すると別カテゴリと同じ色になってしまうため、
//  一致する色は候補から除外してからaccentを先頭に置く）
function buildPalette(accent: string, n: number): string[] {
  const base = ['#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316', '#84cc16', '#6366f1', '#14b8a6', '#e11d48', '#0ea5e9', '#a855f7', '#22c55e', '#eab308', '#f43f5e', '#3b82f6', '#d946ef']
  const filtered = base.filter(c => c.toLowerCase() !== accent.toLowerCase())
  const colors: string[] = [accent]
  for (let i = 0; colors.length < n; i++) colors.push(filtered[i % filtered.length])
  return colors
}

export default function AnalyticsPage() {
  return <Suspense><AnalyticsContent /></Suspense>
}

function AnalyticsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { householdId } = useHousehold()
  const { themeId } = useTheme()
  // 明細画面から戻ってきたときに、対象月・タブ・開いていた科目を復元できるよう
  // URLのパラメータを初期値にする（通常の遷移で戻る場合は履歴側で復元される）
  const paramTab = searchParams.get('tab')
  const paramMonth = searchParams.get('month')
  const [tab, setTab] = useState<'expense' | 'income' | 'asset' | 'liability'>(
    paramTab === 'income' || paramTab === 'asset' || paramTab === 'liability' ? paramTab : 'expense'
  )
  const [viewSection, setViewSection] = useState<'breakdown' | 'trend'>('breakdown')
  const [trendMonths, setTrendMonths] = useState<6 | 12>(6)
  const [viewMode, setViewMode] = useState<'grouped' | 'ranked'>('grouped')
  const [selectedSlice, setSelectedSlice] = useState<{ name: string; groupLabel: string; total: number } | null>(null)
  const [categoryTotals, setCategoryTotals] = useState<CategoryTotal[]>([])
  const [totalExpense, setTotalExpense] = useState(0)
  const [totalIncome, setTotalIncome] = useState(0)
  const [summaryPeriod, setSummaryPeriod] = useState<'month' | 'twoMonths' | 'year'>('month')
  const [yearIncome, setYearIncome] = useState(0)
  const [yearExpense, setYearExpense] = useState(0)
  const [prevIncome, setPrevIncome] = useState(0)
  const [prevExpense, setPrevExpense] = useState(0)
  const today0 = new Date()
  const [month, setMonth] = useState(
    paramMonth && /^\d{4}-\d{2}$/.test(paramMonth)
      ? paramMonth
      : `${today0.getFullYear()}-${String(today0.getMonth() + 1).padStart(2, '0')}`
  )
  const [loading, setLoading] = useState(true)
  const [accentColor, setAccentColor] = useState('#3b82f6')
  const [costTypeByName, setCostTypeByName] = useState<Record<string, string>>({})
  const [incomeTypeByName, setIncomeTypeByName] = useState<Record<string, string>>({})
  const [expenseAccounts, setExpenseAccounts] = useState<{ id: string; name: string }[]>([])
  const [incomeAccounts, setIncomeAccounts] = useState<{ id: string; name: string }[]>([])
  const [assetAccounts, setAssetAccounts] = useState<{ id: string; name: string }[]>([])
  const [liabilityAccounts, setLiabilityAccounts] = useState<{ id: string; name: string }[]>([])
  const [trendCategoryIds, setTrendCategoryIds] = useState<string[]>([])
  const [trendCategoryData, setTrendCategoryData] = useState<Record<string, MonthlyData2[]>>({})
  const [trendLoading, setTrendLoading] = useState(false)
  const [stackLoading, setStackLoading] = useState(false)
  const [monthlyExpenseStack, setMonthlyExpenseStack] = useState<StackMonth[]>([])
  const [monthlyIncomeStack, setMonthlyIncomeStack] = useState<StackMonth[]>([])
  const [monthlyAssetStack, setMonthlyAssetStack] = useState<StackMonth[]>([])
  const [monthlyLiabilityStack, setMonthlyLiabilityStack] = useState<StackMonth[]>([])
  const [detailOpenName, setDetailOpenName] = useState<string | null>(searchParams.get('detail'))
  const [detailItems, setDetailItems] = useState<Record<string, { txnId: string; date: string; description: string; amount: number }[]>>({})
  const [detailLoadingName, setDetailLoadingName] = useState<string | null>(null)
  // 明細画面から戻ってきたときに開いていた科目まで戻れるよう、対象月・タブ・
  // 開いている科目をURLに残す。replaceなので履歴は増えず、戻るを繰り返しても
  // 明細へ戻る行ったり来たりにはならない。
  const restoredDetailRef = useRef<string | null>(searchParams.get('detail'))
  const syncAnalyticsUrl = (next: { month?: string; tab?: string; detail?: string | null }) => {
    const params = new URLSearchParams()
    params.set('month', next.month ?? month)
    params.set('tab', next.tab ?? tab)
    const detail = next.detail !== undefined ? next.detail : detailOpenName
    if (detail) params.set('detail', detail)
    router.replace(`/dashboard/analytics?${params.toString()}`, { scroll: false })
  }

  const isBalanceTab = tab === 'asset' || tab === 'liability'
  const pickerAccounts = tab === 'asset' ? assetAccounts : tab === 'liability' ? liabilityAccounts : tab === 'income' ? incomeAccounts : expenseAccounts
  const stackByTab: Record<string, StackMonth[]> = { expense: monthlyExpenseStack, income: monthlyIncomeStack, asset: monthlyAssetStack, liability: monthlyLiabilityStack }
  const buildTrendMonths = (): string[] => {
    const arr: string[] = []
    for (let i = trendMonths - 1; i >= 0; i--) arr.push(shiftMonth(month, -i))
    return arr
  }

  useEffect(() => {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    if (color) setAccentColor(color)
  }, [themeId])

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchAnalytics()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, month, tab, householdId])

  // 一番上のサマリー枠の「今年」表示用：1月〜対象月までの累計（種別タブとは無関係に常に取得）
  useEffect(() => {
    const year = month.slice(0, 4)
    supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, accounts ( type ), transactions!inner ( date )')
      .gte('transactions.date', `${year}-01-01`)
      .lte('transactions.date', monthEndStr(month))
      .then(({ data }) => {
        if (!data) return
        const inc = data.filter((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0)
          .reduce((s: number, e: any) => s + e.credit_amount, 0)
        const exp = data.filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0)
          .reduce((s: number, e: any) => s + e.debit_amount, 0)
        setYearIncome(inc)
        setYearExpense(exp)
      })
  }, [month])

  useEffect(() => {
    if (!householdId) return
    // 科目ごとの固定費/生活費/特別費、定期収入/臨時収入の区分を取得（設定画面で科目ごとに指定したもの）
    supabase.from('accounts').select('id, name, type, cost_type, income_type, display_order').eq('household_id', householdId).order('display_order').then(({ data }) => {
      if (!data) return
      const costMap: Record<string, string> = {}
      const incMap: Record<string, string> = {}
      const expAccs: { id: string; name: string }[] = []
      const incAccs: { id: string; name: string }[] = []
      const assetAccs: { id: string; name: string }[] = []
      const liabAccs: { id: string; name: string }[] = []
      data.forEach((a: any) => {
        if (a.type === 'expense') { costMap[a.name] = a.cost_type ?? '生活費'; expAccs.push({ id: a.id, name: a.name }) }
        if (a.type === 'income') { incMap[a.name] = a.income_type ?? '定期収入'; incAccs.push({ id: a.id, name: a.name }) }
        if (a.type === 'asset') assetAccs.push({ id: a.id, name: a.name })
        if (a.type === 'liability') liabAccs.push({ id: a.id, name: a.name })
      })
      setCostTypeByName(costMap)
      setIncomeTypeByName(incMap)
      setExpenseAccounts(expAccs)
      setIncomeAccounts(incAccs)
      setAssetAccounts(assetAccs)
      setLiabilityAccounts(liabAccs)
    })
  }, [householdId])

  const toggleTrendCategory = (id: string) => {
    setTrendCategoryIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  // 種別（支出/収入/資産/負債）を切り替えたら、別カテゴリのIDが混ざらないよう選択をリセットする
  useEffect(() => { setTrendCategoryIds([]) }, [tab])

  useEffect(() => {
    if (viewSection !== 'trend') return
    if (trendCategoryIds.length > 0) fetchTrendCategoryData()
    else fetchStack()
  }, [tab, viewSection, trendCategoryIds, month, trendMonths])

  // 資産・負債の「内訳」は積み上げデータの対象月分を使うので、内訳表示でも取得する
  // （推移を一度も開かないと空表示になってしまうため）。科目一覧が届いた後にも取り直す
  useEffect(() => {
    if (viewSection === 'breakdown' && isBalanceTab) fetchStack()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, viewSection, month, trendMonths, assetAccounts, liabilityAccounts])

  // 支出・収入は「その月の動き」の合計、資産・負債は「月末時点の残高」を推移として見せる
  const fetchTrendCategoryData = async () => {
    setTrendLoading(true)
    const months = buildTrendMonths()
    if (isBalanceTab) {
      const accountType = tab as 'asset' | 'liability'
      const entries = await fetchAllRows(() => supabase
        .from('journal_entries')
        .select('debit_amount, credit_amount, account_id, transactions!inner(date)')
        .in('account_id', trendCategoryIds)
        .lte('transactions.date', monthEndStr(month))
        .order('id'))
      const result: Record<string, MonthlyData2[]> = {}
      for (const id of trendCategoryIds) {
        result[id] = months.map(m => {
          const cutoff = `${m}-31`
          const relevant = (entries ?? []).filter((e: any) => e.account_id === id && e.transactions?.date <= cutoff)
          const debit = relevant.reduce((s: number, e: any) => s + (e.debit_amount ?? 0), 0)
          const credit = relevant.reduce((s: number, e: any) => s + (e.credit_amount ?? 0), 0)
          return { month: m, amount: accountType === 'asset' ? debit - credit : credit - debit }
        })
      }
      setTrendCategoryData(result)
    } else {
      const col = tab === 'income' ? 'credit_amount' : 'debit_amount'
      const { data: entries } = await supabase
        .from('journal_entries')
        .select(`${col}, account_id, transactions!inner(date)`)
        .in('account_id', trendCategoryIds)
        .gte('transactions.date', months[0] + '-01')
        .lte('transactions.date', monthEndStr(month))
      const result: Record<string, MonthlyData2[]> = {}
      for (const id of trendCategoryIds) {
        result[id] = months.map(m => {
          const amount = (entries ?? [])
            .filter((e: any) => e.account_id === id && e.transactions?.date?.startsWith(m))
            .reduce((s: number, e: any) => s + (e[col] ?? 0), 0)
          return { month: m, amount }
        })
      }
      setTrendCategoryData(result)
    }
    setTrendLoading(false)
  }

  // 0科目選択時の「全体の内訳・積み上げ」。支出・収入はその月の合計、資産・負債は月末残高を積み上げる
  const fetchStack = async () => {
    setStackLoading(true)
    const accs = pickerAccounts
    const setter = tab === 'expense' ? setMonthlyExpenseStack : tab === 'income' ? setMonthlyIncomeStack : tab === 'asset' ? setMonthlyAssetStack : setMonthlyLiabilityStack
    if (accs.length === 0) { setter([]); setStackLoading(false); return }
    const months = buildTrendMonths()
    const ids = accs.map(a => a.id)
    const nameById: Record<string, string> = {}
    accs.forEach(a => { nameById[a.id] = a.name })

    if (isBalanceTab) {
      const accountType = tab as 'asset' | 'liability'
      const entries = await fetchAllRows(() => supabase
        .from('journal_entries')
        .select('debit_amount, credit_amount, account_id, transactions!inner(date)')
        .in('account_id', ids)
        .lte('transactions.date', monthEndStr(month))
        .order('id'))
      const balanceAt = (id: string, cutoff: string) => {
        const relevant = (entries ?? []).filter((e: any) => e.account_id === id && e.transactions?.date <= cutoff)
        const debit = relevant.reduce((s: number, e: any) => s + (e.debit_amount ?? 0), 0)
        const credit = relevant.reduce((s: number, e: any) => s + (e.credit_amount ?? 0), 0)
        return accountType === 'asset' ? debit - credit : credit - debit
      }
      const finalBalanceById: Record<string, number> = {}
      ids.forEach(id => { finalBalanceById[id] = balanceAt(id, `${month}-31`) })
      const orderedIds = [...ids].sort((a, b) => finalBalanceById[b] - finalBalanceById[a])
      const palette = buildPalette(accentColor, orderedIds.length)
      const colorById: Record<string, string> = {}
      orderedIds.forEach((id, i) => { colorById[id] = palette[i] })
      const stackResult: StackMonth[] = months.map(m => {
        const cutoff = `${m}-31`
        const items = orderedIds
          .map(id => ({ name: nameById[id], amount: balanceAt(id, cutoff), color: colorById[id] }))
          .filter(it => it.amount > 0)
        return { month: m.slice(5), items }
      })
      setter(stackResult)
    } else {
      const col = tab === 'income' ? 'credit_amount' : 'debit_amount'
      const { data: entries } = await supabase
        .from('journal_entries')
        .select(`${col}, account_id, transactions!inner(date)`)
        .in('account_id', ids)
        .gte('transactions.date', months[0] + '-01')
        .lte('transactions.date', monthEndStr(month))
      const totalById: Record<string, number> = {}
      ids.forEach(id => {
        totalById[id] = (entries ?? []).filter((e: any) => e.account_id === id).reduce((s: number, e: any) => s + (e[col] ?? 0), 0)
      })
      const orderedIds = [...ids].sort((a, b) => totalById[b] - totalById[a])
      const palette = buildPalette(accentColor, orderedIds.length)
      const colorById: Record<string, string> = {}
      orderedIds.forEach((id, i) => { colorById[id] = palette[i] })
      const stackResult: StackMonth[] = months.map(m => {
        const items = orderedIds.map(id => {
          const amount = (entries ?? [])
            .filter((e: any) => e.account_id === id && e.transactions?.date?.startsWith(m))
            .reduce((s: number, e: any) => s + (e[col] ?? 0), 0)
          return { name: nameById[id], amount, color: colorById[id] }
        }).filter(it => it.amount > 0)
        return { month: m.slice(5), items }
      })
      setter(stackResult)
    }
    setStackLoading(false)
  }

  const fetchAnalytics = async () => {
    setLoading(true)
    setSelectedSlice(null)
    const startDate = `${month}-01`
    const endDate = monthEndStr(month)
    const prevMonth = shiftMonth(month, -1)

    // 今月データ
    const { data } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, accounts ( name, type ), transactions!inner ( date )')
      .gte('transactions.date', startDate)
      .lte('transactions.date', endDate)

    // 先月データ
    const { data: prevData } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, accounts ( name, type ), transactions!inner ( date )')
      .gte('transactions.date', `${prevMonth}-01`)
      .lte('transactions.date', monthEndStr(prevMonth))

    // 予算データ
    const { data: budgetData } = await supabase
      .from('budgets')
      .select('amount, accounts ( name )')
      .eq('year_month', month)

    const budgetMap: Record<string, number> = {}
    budgetData?.forEach((b: any) => {
      if (b.accounts?.name) budgetMap[b.accounts.name] = b.amount
    })

    if (data) {
      const expEntries = data.filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0)
      const incEntries = data.filter((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0)

      const expTotals: Record<string, number> = {}
      let expTotal = 0
      expEntries.forEach((e: any) => {
        const name = e.accounts?.name ?? '不明'
        expTotals[name] = (expTotals[name] ?? 0) + e.debit_amount
        expTotal += e.debit_amount
      })

      const prevExpTotals: Record<string, number> = {}
      prevData?.filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0)
        .forEach((e: any) => {
          const name = e.accounts?.name ?? '不明'
          prevExpTotals[name] = (prevExpTotals[name] ?? 0) + e.debit_amount
        })

      setPrevExpense(Object.values(prevExpTotals).reduce((sum, v) => sum + v, 0))
      setPrevIncome((prevData ?? []).filter((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0)
        .reduce((sum: number, e: any) => sum + e.credit_amount, 0))

      const incTotals: Record<string, number> = {}
      let incTotal = 0
      incEntries.forEach((e: any) => {
        const name = e.accounts?.name ?? '不明'
        incTotals[name] = (incTotals[name] ?? 0) + e.credit_amount
        incTotal += e.credit_amount
      })

      setTotalExpense(expTotal)
      setTotalIncome(incTotal)

      const sourceMap = tab === 'income' ? incTotals : expTotals
      const entries = Object.entries(sourceMap).sort((a, b) => b[1] - a[1])
      const palette = buildPalette(accentColor, entries.length)
      const sorted = entries.map(([name, total], i) => ({
        name, total,
        prevTotal: prevExpTotals[name] ?? 0,
        budget: budgetMap[name] ?? 0,
        color: palette[i],
      }))
      setCategoryTotals(sorted)
    }

    setLoading(false)
  }

  const grandTotal = tab === 'expense' ? totalExpense : totalIncome

  // 資産・負債の積み上げデータから「対象月末時点の内訳」を取り出す（費用/収入の内訳表と同じ形にする）
  const balanceCategoryTotals = (stack: StackMonth[]): CategoryTotal[] => {
    const last = stack[stack.length - 1]
    if (!last) return []
    return last.items.map(it => ({ name: it.name, total: it.amount, color: it.color, prevTotal: 0, budget: 0 }))
  }
  const groupTypeMap = tab === 'expense' ? costTypeByName : incomeTypeByName
  const groupDefaultType = tab === 'expense' ? '生活費' : '定期収入'
  const groupLabelFor = (name: string) => groupTypeMap[name] ?? groupDefaultType

  const renderStackedBar = (stackData: StackMonth[]) => {
    if (stackData.length === 0) return null
    const maxStack = Math.max(...stackData.map(m => m.items.reduce((s, it) => s + it.amount, 0)), 1)
    // 凡例は全月分を通して、金額合計の多い順にまとめる（月によって出てこない科目も漏らさない）
    const legendMap: Record<string, { color: string; total: number }> = {}
    stackData.forEach(m => m.items.forEach(it => {
      if (!legendMap[it.name]) legendMap[it.name] = { color: it.color, total: 0 }
      legendMap[it.name].total += it.amount
    }))
    const legendItems = Object.entries(legendMap).sort((a, b) => b[1].total - a[1].total)
    const barHeight = 220
    return (
      <>
        <div className="overflow-x-auto">
          <div className="flex items-end gap-2" style={{ height: `${barHeight + 40}px`, minWidth: `${stackData.length * 64}px` }}>
            {stackData.map(m => {
              const total = m.items.reduce((s, it) => s + it.amount, 0)
              return (
                <div key={m.month} className="flex-1 shrink-0 flex flex-col items-center gap-1" style={{ minWidth: '56px' }}>
                  <div className="w-full flex flex-col-reverse rounded-t overflow-hidden" style={{ height: `${barHeight}px` }}>
                    {m.items.map((it, i) => (
                      <div key={i} style={{ height: `${maxStack > 0 ? (it.amount / maxStack) * 100 : 0}%`, backgroundColor: it.color }} />
                    ))}
                  </div>
                  <p className="text-xs whitespace-nowrap" style={{ color: 'var(--text3)' }}>{m.month}</p>
                  <p className="text-[11px] font-semibold whitespace-nowrap tracking-tight tabular-nums" style={{ color: 'var(--text)' }}>¥{total.toLocaleString()}</p>
                </div>
              )
            })}
          </div>
        </div>
        <div className="flex flex-wrap gap-3 justify-center mt-3 text-xs" style={{ color: 'var(--text3)' }}>
          {legendItems.map(([name, v]) => (
            <span key={name} className="flex items-center gap-1">
              <span className="w-3 h-3 rounded inline-block" style={{ backgroundColor: v.color }} />{name}
            </span>
          ))}
        </div>
      </>
    )
  }

  const renderSingleCategoryBar = (id: string) => {
    const rows = trendCategoryData[id] ?? []
    const name = pickerAccounts.find(a => a.id === id)?.name ?? ''
    const max = Math.max(...rows.map(r => r.amount), 1)
    return (
      <>
        <h3 className="text-xs font-medium mb-3" style={{ color: 'var(--text3)' }}>{name}の推移</h3>
        <div className="overflow-x-auto">
          <div className="flex items-end gap-2" style={{ height: '140px', minWidth: `${rows.length * 68}px` }}>
            {rows.map(r => (
              <div key={r.month} className="flex-1 shrink-0 flex flex-col items-center gap-1" style={{ minWidth: '60px' }}>
                <div className="w-full flex items-end justify-center" style={{ height: '120px' }}>
                  <div className="w-2/3 rounded-t" style={{ height: `${max > 0 ? Math.max(0, r.amount / max) * 100 : 0}%`, minHeight: r.amount > 0 ? '2px' : '0', backgroundColor: r.amount < 0 ? NEGATIVE_COLOR : 'var(--accent)' }} />
                </div>
                <p className="text-xs whitespace-nowrap" style={{ color: 'var(--text3)' }}>{r.month.slice(5)}</p>
                <p className="text-xs font-medium whitespace-nowrap" style={{ color: r.amount < 0 ? NEGATIVE_COLOR : 'var(--text)' }}>¥{r.amount.toLocaleString()}</p>
              </div>
            ))}
          </div>
        </div>
      </>
    )
  }

  const renderLineChart = (ids: string[]) => {
    const months = trendCategoryData[ids[0]]?.map(r => r.month) ?? []
    if (months.length === 0) return null
    const width = 320
    const height = 150
    const padL = 8, padR = 8, padT = 10, padB = 20
    const max = Math.max(1, ...ids.flatMap(id => (trendCategoryData[id] ?? []).map(r => r.amount)))
    const xFor = (i: number) => padL + (i / Math.max(1, months.length - 1)) * (width - padL - padR)
    const yFor = (v: number) => padT + (1 - v / max) * (height - padT - padB)
    const linePalette = buildPalette(accentColor, ids.length)
    return (
      <>
        <h3 className="text-xs font-medium mb-3" style={{ color: 'var(--text3)' }}>科目の比較</h3>
        <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ overflow: 'visible' }}>
          {ids.map((id, i) => {
            const rows = trendCategoryData[id] ?? []
            const color = linePalette[i]
            const points = rows.map((r, j) => `${xFor(j)},${yFor(r.amount)}`).join(' ')
            return (
              <g key={id}>
                <polyline points={points} fill="none" stroke={color} strokeWidth="2" />
                {rows.map((r, j) => (
                  <circle key={j} cx={xFor(j)} cy={yFor(r.amount)} r="2.5" fill={color} />
                ))}
              </g>
            )
          })}
          {months.map((m, j) => (
            <text key={m} x={xFor(j)} y={height - 4} textAnchor="middle" fontSize="8" fill="var(--text3)">{m.slice(5)}月</text>
          ))}
        </svg>
        <div className="flex flex-wrap gap-3 justify-center mt-3 text-xs" style={{ color: 'var(--text3)' }}>
          {ids.map((id, i) => (
            <span key={id} className="flex items-center gap-1">
              <span className="w-3 h-3 rounded inline-block" style={{ backgroundColor: linePalette[i] }} />
              {pickerAccounts.find(a => a.id === id)?.name ?? ''}
            </span>
          ))}
        </div>
      </>
    )
  }

  const renderPieChart = (cats: CategoryTotal[] = categoryTotals, groupLabelFor?: (name: string) => string, totalOverride?: number) => {
    if (cats.length === 0) return null
    const pieTotal = totalOverride ?? grandTotal
    const size = 200
    const r = 80
    const cx = size / 2
    const cy = size / 2
    let startAngle = -Math.PI / 2
    const slices = cats.map(cat => {
      const angle = pieTotal > 0 ? (cat.total / pieTotal) * 2 * Math.PI : 0
      const endAngle = startAngle + angle
      const x1 = cx + r * Math.cos(startAngle)
      const y1 = cy + r * Math.sin(startAngle)
      const x2 = cx + r * Math.cos(endAngle)
      const y2 = cy + r * Math.sin(endAngle)
      const largeArc = angle > Math.PI ? 1 : 0
      const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`
      const slice = { ...cat, d }
      startAngle = endAngle
      return slice
    })
    const showSelected = selectedSlice && cats.some(c => c.name === selectedSlice.name)
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {slices.map((s, i) => (
          <path key={i} d={s.d} fill={s.color} stroke="var(--bg)" strokeWidth={selectedSlice?.name === s.name ? 3 : 2}
            style={{ cursor: 'pointer', opacity: selectedSlice && selectedSlice.name !== s.name ? 0.55 : 1 }}
            onClick={() => setSelectedSlice(prev => prev?.name === s.name ? null : { name: s.name, groupLabel: groupLabelFor ? groupLabelFor(s.name) : '', total: s.total })} />
        ))}
        <circle cx={cx} cy={cy} r={45} fill="var(--bg2)" style={{ pointerEvents: 'none' }} />
        {showSelected && selectedSlice ? (
          <>
            <text x={cx} y={cy - 8} textAnchor="middle" fontSize="10" fill="var(--text3)" style={{ pointerEvents: 'none' }}>{selectedSlice.name}</text>
            {selectedSlice.groupLabel && (
              <text x={cx} y={cy + 5} textAnchor="middle" fontSize="9" fill="var(--accent)" style={{ pointerEvents: 'none' }}>{selectedSlice.groupLabel}</text>
            )}
            <text x={cx} y={cy + 19} textAnchor="middle" fontSize="9" fontWeight="bold" fill="var(--text)" style={{ pointerEvents: 'none' }}>
              ¥{selectedSlice.total.toLocaleString()}
            </text>
          </>
        ) : (
          <>
            <text x={cx} y={cy - 6} textAnchor="middle" fontSize="10" fill="var(--text3)" style={{ pointerEvents: 'none' }}>合計</text>
            <text x={cx} y={cy + 10} textAnchor="middle" fontSize="10" fontWeight="bold" fill="var(--text)" style={{ pointerEvents: 'none' }}>
              ¥{pieTotal.toLocaleString()}
            </text>
          </>
        )}
      </svg>
    )
  }

  // 明細はタブ・対象月ごとに分けて保持する（月を変えたときに前の月の明細が出ないように）
  const detailKeyFor = (name: string) => `${tab}:${month}:${name}`

  const fetchCategoryDetail = async (name: string, accountId: string) => {
    const key = detailKeyFor(name)
    if (detailItems[key]) return
    setDetailLoadingName(name)
    const col = tab === 'income' ? 'credit_amount' : 'debit_amount'
    const { data } = await supabase
      .from('journal_entries')
      .select(`${col}, transactions!inner(id, date, description)`)
      .eq('account_id', accountId)
      .neq(col, 0)
      .gte('transactions.date', `${month}-01`)
      .lte('transactions.date', monthEndStr(month))
      .order('transactions(date)', { ascending: false })
    if (data) {
      const map: Record<string, { txnId: string; date: string; description: string; amount: number }> = {}
      const order: string[] = []
      data.forEach((e: any) => {
        const txnId = e.transactions?.id ?? ''
        const key = `${e.transactions?.date}|||${e.transactions?.description}|||${txnId}`
        if (!map[key]) { map[key] = { txnId, date: e.transactions?.date ?? '', description: e.transactions?.description ?? '', amount: 0 }; order.push(key) }
        map[key].amount += e[col] ?? 0
      })
      setDetailItems(prev => ({ ...prev, [key]: order.map(k => map[k]) }))
    }
    setDetailLoadingName(null)
  }

  // 科目名タップで、その場に今月の明細（取引一覧）を開閉する
  const toggleCategoryDetail = (cat: CategoryTotal, accountId: string) => {
    if (detailOpenName === cat.name) {
      setDetailOpenName(null)
      syncAnalyticsUrl({ detail: null })
      return
    }
    setDetailOpenName(cat.name)
    syncAnalyticsUrl({ detail: cat.name })
    fetchCategoryDetail(cat.name, accountId)
  }

  // URLパラメータで開いた状態にした場合や、月・タブを変えた場合に明細を取り直す
  useEffect(() => {
    if (!detailOpenName) return
    const accountId = pickerAccounts.find(a => a.name === detailOpenName)?.id
    if (accountId) fetchCategoryDetail(detailOpenName, accountId)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailOpenName, tab, month, expenseAccounts, incomeAccounts, assetAccounts, liabilityAccounts])

  // 明細画面から戻ってきたときは、開いていた科目のお店一覧が見える位置まで戻す
  useEffect(() => {
    const name = restoredDetailRef.current
    if (!name || detailOpenName !== name) return
    if (!detailItems[detailKeyFor(name)]) return
    document.getElementById(`analytics-category-${name}`)?.scrollIntoView({ block: 'start' })
    restoredDetailRef.current = null
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailItems, detailOpenName, tab, month])

  const renderCategoryRow = (cat: CategoryTotal, denom: number, denomLabel = '合計の') => {
    const diff = cat.total - cat.prevTotal
    const hasBudget = cat.budget > 0
    const budgetPct = hasBudget ? Math.round((cat.total / cat.budget) * 100) : 0
    const accountId = pickerAccounts.find(a => a.name === cat.name)?.id
    const isOpen = detailOpenName === cat.name
    return (
      <div key={cat.name} id={`analytics-category-${cat.name}`} className="scroll-mt-20">
        <div className="flex justify-between text-sm mb-1">
          <button type="button" onClick={() => accountId && toggleCategoryDetail(cat, accountId)}
            disabled={!accountId} className="flex items-center gap-2 min-w-0 active:opacity-70">
            <span className="w-3 h-3 rounded-full inline-block shrink-0" style={{ background: cat.color }} />
            <span className="truncate underline decoration-dotted underline-offset-2" style={{ color: 'var(--text)' }}>{cat.name}</span>
            <span className="text-[10px] shrink-0" style={{ color: 'var(--text3)' }}>{isOpen ? '▲' : '▼'}</span>
          </button>
          <div className="text-right">
            <span className="font-medium" style={{ color: 'var(--text)' }}>¥{cat.total.toLocaleString()}</span>
            {cat.prevTotal > 0 && (
              <span className="text-xs ml-2" style={{ color: diff > 0 ? '#f87171' : '#34d399' }}>
                {diff > 0 ? '▲' : '▼'}¥{Math.abs(diff).toLocaleString()}
              </span>
            )}
          </div>
        </div>
        <div className="rounded-full h-1.5 relative" style={{ backgroundColor: 'var(--bg3)' }}>
          <div className="rounded-full h-1.5" style={{ width: `${denom > 0 ? Math.min((cat.total / denom) * 100, 100) : 0}%`, background: cat.color }} />
          {hasBudget && (
            <div className="absolute top-0 h-1.5 w-0.5 rounded" style={{ left: `${Math.min((cat.budget / (denom || cat.budget)) * 100, 100)}%`, backgroundColor: 'var(--text2)' }} />
          )}
        </div>
        <div className="flex justify-between text-xs mt-0.5">
          <span style={{ color: 'var(--text3)' }}>{denomLabel}{denom > 0 ? Math.round((cat.total / denom) * 100) : 0}%</span>
          {hasBudget && (
            <span style={{ color: budgetPct > 100 ? '#f87171' : 'var(--text3)' }}>
              予算¥{cat.budget.toLocaleString()}（予算の{budgetPct}%）
            </span>
          )}
        </div>
        {isOpen && (
          <div className="rounded-xl border mt-2 overflow-hidden" style={{ borderColor: 'var(--border)' }}>
            {detailLoadingName === cat.name ? (
              <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>読み込み中...</p>
            ) : (detailItems[detailKeyFor(cat.name)] ?? []).length === 0 ? (
              <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>この月の明細はありません</p>
            ) : (
              <>
                {(detailItems[detailKeyFor(cat.name)] ?? []).map(d => (
                  <div key={d.txnId + d.date} onClick={() => router.push(`/dashboard/transactions/${d.txnId}?${new URLSearchParams({ from: 'analytics', month, tab, detail: cat.name }).toString()}`)}
                    className="flex justify-between items-center px-3 py-2 border-t cursor-pointer active:opacity-70"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg2)' }}>
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate" style={{ color: 'var(--text)' }}>{d.description || '（内容なし）'}</p>
                      <p className="text-xs" style={{ color: 'var(--text3)' }}>{d.date}</p>
                    </div>
                    <p className="text-xs font-medium shrink-0 ml-2" style={{ color: 'var(--text2)' }}>¥{d.amount.toLocaleString()}</p>
                  </div>
                ))}
                {accountId && (
                  <button onClick={() => router.push(`/dashboard/ledger?${new URLSearchParams({ account: accountId, month, from: 'analytics', tab, detail: cat.name }).toString()}`)}
                    className="w-full text-center py-2 text-xs border-t" style={{ borderColor: 'var(--border)', color: 'var(--accent)', backgroundColor: 'var(--bg2)' }}>
                    科目別の記録で見る ›
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <Page>
      <Header title="集計・グラフ" backPath="/dashboard" right={<button onClick={() => router.push('/dashboard/monthly-report')} className="no-print text-xs border rounded-lg px-3 py-1.5" style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}>月次レポート</button>} />
      <main className="max-w-lg md:max-w-2xl mx-auto p-4 flex flex-col gap-4">

        {/* 月選択 + 収支サマリー（1つの枠にまとめる） */}
        <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between mb-3">
            <label className="text-xs font-medium" style={{ color: 'var(--text3)' }}>対象月</label>
            <input
              type="month" value={month} onChange={e => { setMonth(e.target.value); syncAnalyticsUrl({ month: e.target.value }) }}
              className="rounded-xl border px-3 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}
            />
          </div>
          <div className="flex rounded-lg overflow-hidden border text-xs mb-3" style={{ borderColor: 'var(--border)' }}>
            {(['month', 'twoMonths', 'year'] as const).map(p => (
              <button key={p} onClick={() => setSummaryPeriod(p)}
                className="flex-1 py-1 font-medium"
                style={{ backgroundColor: summaryPeriod === p ? 'var(--accent)' : 'transparent', color: summaryPeriod === p ? '#fff' : 'var(--text3)' }}>
                {p === 'month' ? '1か月' : p === 'twoMonths' ? '2か月' : `今年（${month.slice(0, 4)}年1月〜）`}
              </button>
            ))}
          </div>
          {(() => {
            const inc = summaryPeriod === 'month' ? totalIncome : summaryPeriod === 'twoMonths' ? totalIncome + prevIncome : yearIncome
            const exp = summaryPeriod === 'month' ? totalExpense : summaryPeriod === 'twoMonths' ? totalExpense + prevExpense : yearExpense
            const bal = inc - exp
            return (
              <>
                <p className="text-xs mb-2" style={{ color: 'var(--text3)' }}>
                  {summaryPeriod === 'month' ? `${month.replace('-', '年')}月の収入・支出` : summaryPeriod === 'twoMonths' ? `${periodLabel(month, 2)}の収入・支出（対象月と前月の合計）` : `${month.slice(0, 4)}年1月〜${Number(month.slice(5))}月の収入・支出（累計）`}
                </p>
                <div className="flex justify-between items-center mb-1">
                  <span className="text-xs" style={{ color: 'var(--text3)' }}>収入</span>
                  <span className="text-sm font-medium" style={{ color: 'var(--accent)' }}>¥{inc.toLocaleString()}</span>
                </div>
                <div className="flex justify-between items-center pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
                  <span className="text-xs" style={{ color: 'var(--text3)' }}>支出</span>
                  <span className="text-sm font-medium" style={{ color: 'var(--text)' }}>¥{exp.toLocaleString()}</span>
                </div>
                <div className="flex justify-between items-center pt-2">
                  <span className="text-xs" style={{ color: 'var(--text3)' }}>収支</span>
                  <span className="text-base font-bold" style={{ color: bal >= 0 ? 'var(--accent)' : 'var(--text)' }}>
                    {bal >= 0 ? '+' : ''}¥{bal.toLocaleString()}
                  </span>
                </div>
              </>
            )
          })()}
        </div>

        {/* タブ：種別（支出・収入・資産・負債）と表示（内訳・推移）の2軸 */}
        <div className="grid grid-cols-4 rounded-2xl overflow-hidden border" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          {(['expense', 'income', 'asset', 'liability'] as const).map(t => (
            <button key={t} onClick={() => { setTab(t); syncAnalyticsUrl({ tab: t }) }}
              className="py-2.5 text-xs font-medium transition-colors"
              style={{ backgroundColor: tab === t ? 'var(--accent)' : 'transparent', color: tab === t ? '#fff' : 'var(--text3)' }}>
              {t === 'expense' ? '支出' : t === 'income' ? '収入' : t === 'asset' ? '資産' : '負債'}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 rounded-2xl overflow-hidden border" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          {(['breakdown', 'trend'] as const).map(v => (
            <button key={v} onClick={() => setViewSection(v)}
              className="py-2.5 text-xs font-medium transition-colors"
              style={{ backgroundColor: viewSection === v ? 'var(--accent)' : 'transparent', color: viewSection === v ? '#fff' : 'var(--text3)' }}>
              {v === 'breakdown' ? '内訳' : '推移'}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="text-sm text-center py-10" style={{ color: 'var(--text2)' }} role="status">読み込み中…</p>
        ) : viewSection === 'breakdown' && isBalanceTab ? (
          (() => {
            const stack = stackByTab[tab]
            const balCats = balanceCategoryTotals(stack)
            const balTotal = balCats.reduce((s, c) => s + c.total, 0)
            return (
              <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                <h2 className="text-xs font-medium mb-3" style={{ color: 'var(--text3)' }}>
                  {tab === 'asset' ? '資産科目別内訳' : '負債科目別内訳'}（{month.replace('-', '年')}月末時点）
                </h2>
                {balCats.length === 0 ? (
                  <p className="text-center py-4" style={{ color: 'var(--text3)' }}>{stackLoading ? '読み込み中…' : 'プラスの残高がある科目はありません'}</p>
                ) : (
                  <>
                    <div className="flex justify-center mb-4">{renderPieChart(balCats, undefined, balTotal)}</div>
                    <p className="text-xs mb-3" style={{ color: 'var(--text3)' }}>円グラフと一覧はプラスの残高の科目だけを表示しています（残高が0円・マイナスの科目は出ません）。割合はプラスの残高合計に対するものです。</p>
                    <div className="flex flex-col gap-3">
                      {balCats.map(cat => renderCategoryRow(cat, balTotal, 'プラスの残高合計の'))}
                    </div>
                  </>
                )}
              </div>
            )
          })()
        ) : viewSection === 'breakdown' ? (
          <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-medium" style={{ color: 'var(--text3)' }}>
                {tab === 'expense' ? '支出科目別内訳' : '収入科目別内訳'}（{month.replace('-', '年')}月）
              </h2>
              <div className="flex rounded-lg overflow-hidden border text-xs" style={{ borderColor: 'var(--border)' }}>
                {(['grouped', 'ranked'] as const).map(vm => (
                  <button key={vm} onClick={() => setViewMode(vm)}
                    className="px-2.5 py-1 font-medium"
                    style={{ backgroundColor: viewMode === vm ? 'var(--accent)' : 'transparent', color: viewMode === vm ? '#fff' : 'var(--text3)' }}>
                    {vm === 'grouped' ? 'グループ別' : '金額順'}
                  </button>
                ))}
              </div>
            </div>
            {categoryTotals.length === 0 ? (
              <p className="text-sm text-center py-8" style={{ color: 'var(--text2)' }}>この月のデータはありません</p>
            ) : viewMode === 'ranked' ? (
              <>
                <div className="flex justify-center mb-4">{renderPieChart(categoryTotals, groupLabelFor)}</div>
                <div className="flex flex-col gap-3">
                  {categoryTotals.map(cat => renderCategoryRow(cat, grandTotal, tab === 'expense' ? '支出合計の' : '収入合計の'))}
                </div>
              </>
            ) : (() => {
              const groupNames = tab === 'expense' ? ['固定費', '生活費', '特別費'] : ['定期収入', '臨時収入']
              const groupsWithCats = groupNames.map(groupName => ({
                groupName,
                cats: categoryTotals.filter(cat => groupLabelFor(cat.name) === groupName),
              }))
              const orderedCats = groupsWithCats.flatMap(g => g.cats)
              return (
              <>
                <div className="flex justify-center mb-4">{renderPieChart(orderedCats, groupLabelFor)}</div>
                <div className="flex flex-col gap-5">
                {groupsWithCats.map(({ groupName, cats: groupCats }) => {
                  const groupTotal = groupCats.reduce((s, c) => s + c.total, 0)
                  const pct = grandTotal > 0 ? Math.round((groupTotal / grandTotal) * 100) : 0
                  return (
                    <div key={groupName}>
                      <div className="flex justify-between items-center mb-2 pb-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
                        <span className="text-sm font-bold" style={{ color: groupName === '特別費' ? '#b45309' : 'var(--text)' }}>{groupName}</span>
                        <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>¥{groupTotal.toLocaleString()}（{tab === 'expense' ? '支出合計' : '収入合計'}の{pct}%）</span>
                      </div>
                      {groupCats.length === 0 ? (
                        <p className="text-xs text-center py-2" style={{ color: 'var(--text3)' }}>データなし</p>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {groupCats.map(cat => renderCategoryRow(cat, groupTotal, `${groupName}合計の`))}
                        </div>
                      )}
                    </div>
                  )
                })}
                </div>
              </>
              )
            })()}
          </div>
        ) : (
          <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-medium" style={{ color: 'var(--text3)' }}>科目を選ぶと比較できます（0件で全体の内訳）</h2>
              <div className="flex rounded-lg overflow-hidden border text-xs shrink-0" style={{ borderColor: 'var(--border)' }}>
                {([6, 12] as const).map(p => (
                  <button key={p} onClick={() => setTrendMonths(p)}
                    className="px-2.5 py-1 font-medium"
                    style={{ backgroundColor: trendMonths === p ? 'var(--accent)' : 'transparent', color: trendMonths === p ? '#fff' : 'var(--text3)' }}>
                    {p}ヶ月
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-2 mb-4">
              {(() => { const chipPalette = buildPalette(accentColor, Math.max(trendCategoryIds.length, 1)); return pickerAccounts.map(acc => {
                const idx = trendCategoryIds.indexOf(acc.id)
                const isSelected = idx >= 0
                const chipColor = isSelected ? chipPalette[idx] : ''
                return (
                  <button key={acc.id} onClick={() => toggleTrendCategory(acc.id)}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors"
                    style={{
                      backgroundColor: isSelected ? chipColor : 'var(--bg3)',
                      borderColor: isSelected ? chipColor : 'var(--border)',
                      color: isSelected ? '#fff' : 'var(--text2)',
                    }}>
                    {acc.name}
                  </button>
                )
              }) })()}
            </div>

            {trendCategoryIds.length === 0 ? (
              <>
                <h3 className="text-xs font-medium mb-3" style={{ color: 'var(--text3)' }}>
                  {tab === 'expense' ? '全体の推移（支出の内訳・積み上げ）' : tab === 'income' ? '全体の推移（収入の内訳・積み上げ）' : tab === 'asset' ? '資産の内訳（月末残高・積み上げ）' : '負債の内訳（月末残高・積み上げ）'}
                </h3>
                {stackLoading && stackByTab[tab].length === 0
                  ? <p className="text-sm text-center py-10" style={{ color: 'var(--text2)' }} role="status">読み込み中…</p>
                  : renderStackedBar(stackByTab[tab])}
                {isBalanceTab && <p className="text-xs mt-2" style={{ color: 'var(--text3)' }}>積み上げはプラスの残高の科目だけです（0円・マイナスの科目は含まれません）。</p>}
              </>
            ) : trendLoading ? (
              <p className="text-sm text-center py-10" style={{ color: 'var(--text2)' }} role="status">読み込み中…</p>
            ) : trendCategoryIds.length === 1 ? (
              renderSingleCategoryBar(trendCategoryIds[0])
            ) : (
              renderLineChart(trendCategoryIds)
            )}
          </div>
        )}
      </main>
    </Page>
  )
}
