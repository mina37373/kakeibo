'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useHousehold } from '@/lib/household'
import { Page, Header } from '@/components/ui'
import { downloadCSV } from '@/lib/csv'
import { Printer, Search, AlertTriangle, Download } from 'lucide-react'

type Transaction = {
  id: string; date: string; description: string; memo: string; created_at: string
  journal_entries: { debit_amount: number; credit_amount: number; memo?: string | null; accounts: { name: string; type: string } }[]
}
type FlatGroup = {
  key: string; date: string; description: string; type: 'expense' | 'income' | 'transfer'
  amount: number; debitAccount: string; creditAccount: string; txns: Transaction[]
}

const NEGATIVE = '#f87171'
// 支出=赤・収入=緑・振替=グレーで固定する（テーマのアクセント色に頼ると、テーマによっては
// 収入が赤系の色で表示されてしまい、支出と見分けがつかなくなるため）
const TYPE_COLOR: Record<'expense' | 'income' | 'transfer', string> = {
  expense: '#ef4444', income: '#22c55e', transfer: '#64748b',
}
const TYPE_LABEL: Record<'expense' | 'income' | 'transfer', string> = {
  expense: '支出', income: '収入', transfer: '振替',
}

// 借方／貸方をそのまま出さず、種別に合わせた言い方にする
const plainAccountsLabel = (g: FlatGroup) => {
  if (g.type === 'expense') {
    const category = g.debitAccount || '（複数科目）'
    return g.creditAccount ? `${category}・${g.creditAccount}払い` : category
  }
  if (g.type === 'income') {
    const source = g.creditAccount || '（複数科目）'
    return g.debitAccount ? `${source} → ${g.debitAccount}` : source
  }
  const from = g.creditAccount || '（複数）'
  const to = g.debitAccount || '（複数）'
  return `${from} → ${to}`
}

export default function TransactionsPage() {
  const router = useRouter()
  const { householdId } = useHousehold()
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)
  const today = new Date()
  const firstOfMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const [startDate, setStartDate] = useState(firstOfMonth)
  const [endDate, setEndDate] = useState(todayStr)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [typeFilter, setTypeFilter] = useState<'all' | 'expense' | 'income' | 'transfer'>('all')
  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchTransactions()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, startDate, endDate, householdId])

  useEffect(() => {
    if (query.trim() === '') { setSearching(false); return }
    const t = setTimeout(() => search(query.trim()), 300)
    return () => clearTimeout(t)
  }, [query])

  const fetchTransactions = async () => {
    if (!householdId) return
    setLoading(true)
    const { data } = await supabase
      .from('transactions')
      .select(`*, journal_entries(debit_amount, credit_amount, memo, accounts(name, type))`)
      .eq('household_id', householdId)
      .gte('date', startDate).lte('date', endDate)
      .order('date', { ascending: false }).order('created_at', { ascending: false })
    if (data) setTransactions(data)
    setLoading(false)
  }

  const search = async (q: string) => {
    if (!householdId) return
    setSearching(true)
    setLoading(true)
    const { data } = await supabase
      .from('transactions')
      .select(`*, journal_entries(debit_amount, credit_amount, memo, accounts(name, type))`)
      .eq('household_id', householdId)
      .or(`description.ilike.%${q}%,memo.ilike.%${q}%`)
      .order('date', { ascending: false })
      .limit(100)
    if (data) setTransactions(data)
    setLoading(false)
  }

  // 同じ側に複数の科目がまたがる場合（複数カテゴリのレシートなど）は「食費 他」のようにまとめる
  const namesLabel = (entries: { accounts: { name: string } }[]) => {
    const names = [...new Set(entries.map(e => e.accounts?.name).filter(Boolean))]
    if (names.length === 0) return ''
    return names.length === 1 ? names[0] : `${names[0]} 他`
  }

  const getAmount = (txn: Transaction) => {
    const isPayment = (e: Transaction['journal_entries'][number]) => e.accounts?.type === 'asset' || e.accounts?.type === 'liability'
    // 収入(給与)は所得税・社会保険料などの控除が費用科目として同じ取引に混ざることがあるため、
    // 費用より先に収入の有無を判定する（収入の判定を後にすると控除だけの「支出」取引に誤分類される）
    const incs = txn.journal_entries.filter(e => e.accounts?.type === 'income' && e.credit_amount > 0)
    if (incs.length > 0) {
      const pm = txn.journal_entries.find(e => isPayment(e) && e.debit_amount > 0)
      return { amount: incs.reduce((s, e) => s + e.credit_amount, 0), type: 'income' as const, debitAccount: pm?.accounts?.name ?? '', creditAccount: namesLabel(incs) }
    }
    const exps = txn.journal_entries.filter(e => e.accounts?.type === 'expense' && e.debit_amount !== 0)
    if (exps.length > 0) {
      const pm = txn.journal_entries.find(e => isPayment(e) && e.credit_amount > 0)
      return { amount: exps.reduce((s, e) => s + e.debit_amount, 0), type: 'expense' as const, debitAccount: namesLabel(exps), creditAccount: pm?.accounts?.name ?? '' }
    }
    const trDebit = txn.journal_entries.find(e => isPayment(e) && e.debit_amount > 0)
    if (trDebit) {
      const trCredit = txn.journal_entries.find(e => isPayment(e) && e.credit_amount > 0)
      return { amount: trDebit.debit_amount, type: 'transfer' as const, debitAccount: trDebit.accounts?.name ?? '', creditAccount: trCredit?.accounts?.name ?? '' }
    }
    return { amount: 0, type: 'expense' as const, debitAccount: '', creditAccount: '' }
  }

  // 複数カテゴリにまたがる場合、カテゴリごとの内訳を返す（PC表示で「食費 他」に省略せず全部出すため）
  const getCategoryBreakdown = (txns: Transaction[], type: 'expense' | 'income' | 'transfer') => {
    const map: Record<string, number> = {}
    const order: string[] = []
    txns.forEach(txn => {
      const entries = type === 'income'
        ? txn.journal_entries.filter(e => e.accounts?.type === 'income' && e.credit_amount > 0)
        : txn.journal_entries.filter(e => e.accounts?.type === 'expense' && e.debit_amount !== 0)
      entries.forEach(e => {
        const name = e.accounts?.name ?? ''
        const amt = type === 'income' ? e.credit_amount : e.debit_amount
        if (!(name in map)) { map[name] = 0; order.push(name) }
        map[name] += amt
      })
    })
    return order.map(name => ({ name, amount: map[name] }))
  }

  // 収入取引の内訳を借方・貸方に分けて返す（入金先の資産科目＋控除の費用科目＝借方、収益科目＝貸方）
  const getIncomeBreakdown = (txns: Transaction[]) => {
    const debitMap: Record<string, number> = {}
    const debitOrder: string[] = []
    const creditMap: Record<string, number> = {}
    const creditOrder: string[] = []
    txns.forEach(txn => {
      txn.journal_entries.forEach(e => {
        if (e.accounts?.type === 'income' && e.credit_amount > 0) {
          const name = e.accounts?.name ?? ''
          if (!(name in creditMap)) { creditMap[name] = 0; creditOrder.push(name) }
          creditMap[name] += e.credit_amount
        } else if ((e.accounts?.type === 'asset' || e.accounts?.type === 'liability' || e.accounts?.type === 'expense') && e.debit_amount > 0) {
          const name = e.accounts?.name ?? ''
          if (!(name in debitMap)) { debitMap[name] = 0; debitOrder.push(name) }
          debitMap[name] += e.debit_amount
        }
      })
    })
    return {
      debitItems: debitOrder.map(name => ({ name, amount: debitMap[name] })),
      creditItems: creditOrder.map(name => ({ name, amount: creditMap[name] })),
    }
  }

  const filtered = typeFilter === 'all' ? transactions : transactions.filter(txn => getAmount(txn).type === typeFilter)

  // 表示中の取引すべての借方・貸方合計（貸借が一致しているかの目視チェック用）
  const totalDebit = filtered.reduce((s, txn) => s + txn.journal_entries.reduce((s2, e) => s2 + (e.debit_amount || 0), 0), 0)
  const totalCredit = filtered.reduce((s, txn) => s + txn.journal_entries.reduce((s2, e) => s2 + (e.credit_amount || 0), 0), 0)

  // 取引(transactions行)ごとに1行として表示する。別々に入力したものは同じ日・同じお店でもまとめない
  // （1回の入力の中で複数カテゴリにまたがる場合は、この後のgetCategoryBreakdownで内訳として展開する）
  const allGroups: FlatGroup[] = (() => {
    const map: Record<string, FlatGroup> = {}
    const order: string[] = []
    filtered.forEach(txn => {
      const { amount, type, debitAccount, creditAccount } = getAmount(txn)
      const key = txn.id
      if (!map[key]) { map[key] = { key, date: txn.date, description: txn.description, type, amount: 0, debitAccount, creditAccount, txns: [] }; order.push(key) }
      map[key].amount += amount
      if (map[key].debitAccount !== debitAccount) map[key].debitAccount = ''
      if (map[key].creditAccount !== creditAccount) map[key].creditAccount = ''
      map[key].txns.push(txn)
    })
    return order.map(k => map[k])
  })()

  const numCell = 'text-right tabular-nums'

  const handleExportCSV = () => {
    const isPayment = (e: any) => e.accounts?.type === 'asset' || e.accounts?.type === 'liability'
    const rows: string[][] = [['日付', '内容', '種別', '科目', '金額', 'メモ']]
    transactions.forEach((txn: any) => {
      const expEntries = (txn.journal_entries ?? []).filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0)
      const incEntries = (txn.journal_entries ?? []).filter((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0)
      expEntries.forEach((e: any) => rows.push([txn.date, txn.description ?? '', '支出', e.accounts?.name ?? '', e.debit_amount.toString(), e.memo || txn.memo || '']))
      incEntries.forEach((e: any) => rows.push([txn.date, txn.description ?? '', '収入', e.accounts?.name ?? '', e.credit_amount.toString(), e.memo || txn.memo || '']))
      if (expEntries.length === 0 && incEntries.length === 0) {
        const debit = (txn.journal_entries ?? []).find((e: any) => isPayment(e) && e.debit_amount > 0)
        const credit = (txn.journal_entries ?? []).find((e: any) => isPayment(e) && e.credit_amount > 0)
        if (debit) {
          const category = `${credit?.accounts?.name ?? ''} → ${debit.accounts?.name ?? ''}`
          rows.push([txn.date, txn.description ?? '', '振替', category, debit.debit_amount.toString(), txn.memo ?? ''])
        }
      }
    })
    downloadCSV(`取引履歴_${startDate}_${endDate}.csv`, rows)
  }

  return (
    <Page>
      <Header title="取引履歴" backPath="/dashboard" right={
        <div className="flex gap-2">
          <button onClick={handleExportCSV} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Download size={12} />CSV</button>
          <button onClick={() => window.print()} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Printer size={12} />印刷/PDF</button>
        </div>
      } />
      <main className="max-w-lg md:max-w-5xl mx-auto px-4 py-4 pb-24 flex flex-col gap-4">
        <p className="print-only print-period">対象期間：{startDate} 〜 {endDate}</p>

        {/* タブ：取引履歴／科目別の記録（内部的には仕訳帳／総勘定元帳） */}
        <div className="no-print flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
          <button className="flex-1 py-2 text-sm font-medium" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>取引履歴</button>
          <button onClick={() => router.replace('/dashboard/ledger')}
            className="flex-1 py-2 text-sm font-medium transition-colors" style={{ backgroundColor: 'var(--bg2)', color: 'var(--text3)' }}>科目別の記録</button>
        </div>

        {/* 期間選択 */}
        <div className="no-print rounded-2xl border p-3 sm:p-4 flex gap-2 sm:gap-3" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          <div className="flex-1 min-w-0">
            <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>開始日</label>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
              className="w-full min-w-0 rounded-xl border px-2 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
          </div>
          <div className="flex-1 min-w-0">
            <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>終了日</label>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)}
              className="w-full min-w-0 rounded-xl border px-2 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
          </div>
        </div>

        {/* 検索バー */}
        <div className="no-print flex items-center gap-2 rounded-2xl border px-3 py-2.5"
          style={{ backgroundColor: 'var(--bg2)', borderColor: query ? 'var(--accent)' : 'var(--border)' }}>
          <Search size={15} style={{ color: 'var(--text3)' }} />
          <input
            type="text" value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="内容・メモで検索..."
            className="flex-1 bg-transparent outline-none text-sm placeholder:opacity-40"
            style={{ color: 'var(--text)' }}
          />
          {query && (
            <button onClick={() => { setQuery(''); setSearching(false); fetchTransactions() }}
              className="text-xs px-2 py-0.5 rounded-lg"
              style={{ color: 'var(--text3)', backgroundColor: 'var(--bg3)' }}>✕</button>
          )}
        </div>

        {/* フィルターチップ */}
        <div className="no-print flex gap-2">
          {([['all', '全部'], ['expense', '支出'], ['income', '収入'], ['transfer', '振替']] as const).map(([v, label]) => (
            <button key={v} onClick={() => setTypeFilter(v)}
              className="px-3 py-1.5 rounded-full text-xs font-medium border transition-colors"
              style={{
                backgroundColor: typeFilter === v ? 'var(--accent)' : 'var(--bg2)',
                borderColor: typeFilter === v ? 'var(--accent)' : 'var(--border)',
                color: typeFilter === v ? '#fff' : 'var(--text3)',
              }}>{label}</button>
          ))}
        </div>

        {searching ? (
          <p className="text-xs px-1" style={{ color: 'var(--text3)' }}>「{query}」の検索結果 {loading ? '...' : `${filtered.length}件`}（期間の指定にかかわらず全期間から、内容・メモに含まれるものを新しい順に最大100件まで表示。科目名・明細のメモは検索対象外です）</p>
        ) : (
          <p className="text-xs px-1" style={{ color: 'var(--text3)' }}>CSVには、検索中は検索結果（最大100件）、それ以外は表示中の期間の取引が出力されます（支出・収入・振替の絞り込みはCSVには反映されません）。</p>
        )}

        {loading ? (
          <p className="text-center py-12" style={{ color: 'var(--text3)' }}>読み込み中...</p>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16">
            <p className="mb-4" style={{ color: 'var(--text3)' }}>{searching ? '該当する取引がありません' : 'この月の取引はありません'}</p>
            {!searching && <button onClick={() => router.push('/dashboard/new/receipt')} className="text-white rounded-xl px-6 py-3 text-sm font-medium" style={{ backgroundColor: 'var(--accent)' }}>
              取引を入力する
            </button>}
          </div>
        ) : (
          <>
            {/* スマホ: カード表示 */}
            <div className="no-print md:hidden flex flex-col gap-6">
              {(() => {
                const byDate: Record<string, FlatGroup[]> = {}
                const dateOrder: string[] = []
                allGroups.forEach(g => {
                  if (!byDate[g.date]) { byDate[g.date] = []; dateOrder.push(g.date) }
                  byDate[g.date].push(g)
                })
                return dateOrder.map(date => {
                  const d = new Date(date + 'T00:00:00')
                  return (
                    <div key={date}>
                      <p className="text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>{d.getFullYear()}年{d.getMonth() + 1}月{d.getDate()}日</p>
                      <div className="flex flex-col gap-1.5">
                        {byDate[date].map(g => {
                          const isMulti = g.txns.length > 1
                          const isOpen = expandedKey === g.key
                          return (
                            <div key={g.key} className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                              <div
                                onClick={() => isMulti ? setExpandedKey(isOpen ? null : g.key) : router.push(`/dashboard/transactions/${g.txns[0].id}`)}
                                className="px-4 py-3 flex items-center gap-3 cursor-pointer transition-opacity active:opacity-70"
                              >
                                <div className="px-2 h-7 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0"
                                  style={{ backgroundColor: TYPE_COLOR[g.type], color: '#fff' }}>
                                  {TYPE_LABEL[g.type]}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium truncate" style={{ color: 'var(--text)' }}>
                                    {g.description || '（内容なし）'}
                                    {isMulti && <span className="ml-1.5 text-xs" style={{ color: 'var(--text3)' }}>×{g.txns.length}件</span>}
                                  </p>
                                  {(g.debitAccount || g.creditAccount) && (
                                    <p className="text-xs truncate" style={{ color: 'var(--text3)' }}>
                                      {plainAccountsLabel(g)}
                                    </p>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <p className="font-semibold text-sm" style={{ color: TYPE_COLOR[g.type] }}>
                                    {g.type === 'income' ? '+' : g.type === 'transfer' ? '' : '-'}¥{g.amount.toLocaleString()}
                                  </p>
                                  {isMulti && <span className="text-xs" style={{ color: 'var(--text3)' }}>{isOpen ? '▲' : '▼'}</span>}
                                </div>
                              </div>
                              {isMulti && isOpen && (
                                <div className="border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                                  {g.txns.map(txn => {
                                    const { amount, type } = getAmount(txn)
                                    return (
                                      <div
                                        key={txn.id}
                                        onClick={() => router.push(`/dashboard/transactions/${txn.id}`)}
                                        className="px-4 py-2 pl-[3.25rem] flex items-center justify-between cursor-pointer active:opacity-70 border-b last:border-b-0"
                                        style={{ borderColor: 'var(--border)' }}
                                      >
                                        <p className="text-xs truncate" style={{ color: 'var(--text3)' }}>{txn.memo || '（メモなし）'}</p>
                                        <p className="text-xs font-medium shrink-0 ml-2" style={{ color: TYPE_COLOR[type] }}>
                                          {type === 'income' ? '+' : type === 'transfer' ? '' : '-'}¥{amount.toLocaleString()}
                                        </p>
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })
              })()}
            </div>

            {/* PC: 仕訳帳テーブル表示 */}
            <div className="print-table hidden md:block rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full border-collapse" style={{ tableLayout: 'fixed' }}>
                <colgroup>
                  <col style={{ width: '9%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '14%' }} />
                  <col style={{ width: '25%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '14%' }} />
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: 'var(--bg3)' }}>
                    {['日付', '借方科目', '借方金額', '内容', '貸方科目', '貸方金額'].map((h, i) => (
                      <th key={h} className={`text-[11px] font-medium px-3 py-2.5 border-b-2 text-center ${i > 0 ? 'border-l' : ''}`}
                        style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    let rowIdx = 0
                    return allGroups.map(g => {
                      const isMulti = g.txns.length > 1
                      const isOpen = expandedKey === g.key
                      const amountColor = TYPE_COLOR[g.type]
                      const d = new Date(g.date + 'T00:00:00')
                      const dateLabel = `${d.getMonth() + 1}/${d.getDate()}`
                      // 複数カテゴリなら省略せず内訳を出す（振替以外）
                      const breakdown = g.type !== 'transfer' && g.type !== 'income' ? getCategoryBreakdown(g.txns, g.type) : []
                      const incomeBreakdown = g.type === 'income' ? getIncomeBreakdown(g.txns) : { debitItems: [], creditItems: [] }
                      const showBreakdown = g.type === 'income' ? incomeBreakdown.debitItems.length > 1 : breakdown.length > 1
                      const rowBg = rowIdx % 2 === 1 ? 'var(--bg2)' : 'transparent'
                      rowIdx++

                      const clickRow = () => isMulti ? setExpandedKey(isOpen ? null : g.key) : router.push(`/dashboard/transactions/${g.txns[0].id}`)
                      const td = (extra = '') => `text-[11px] px-3 py-2 border-t border-l truncate ${extra}`
                      const tdStyle = { borderColor: 'var(--border)' as const }

                      return (
                        <>
                          {showBreakdown && g.type === 'income' ? Array.from({ length: Math.max(incomeBreakdown.debitItems.length, incomeBreakdown.creditItems.length) }).map((_, ri) => {
                            const d1 = incomeBreakdown.debitItems[ri]
                            const c1 = incomeBreakdown.creditItems[ri]
                            return (
                              <tr key={g.key + '-inc-' + ri} onClick={clickRow} className="cursor-pointer" style={{ backgroundColor: rowBg }}>
                                <td className={td()} style={{ ...tdStyle, borderLeft: 'none', color: 'var(--text3)' }}>{ri === 0 ? dateLabel : ''}</td>
                                <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{d1?.name ?? ''}</td>
                                <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>{d1 ? `¥${d1.amount.toLocaleString()}` : ''}</td>
                                <td className={td()} style={{ ...tdStyle, color: amountColor }}>
                                  {ri === 0 ? (g.description || '（内容なし）') : ''}
                                  {ri === 0 && isMulti && <span className="ml-1" style={{ color: 'var(--text3)' }}>×{g.txns.length}件{isOpen ? '▲' : '▼'}</span>}
                                </td>
                                <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{c1?.name ?? ''}</td>
                                <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>{c1 ? `¥${c1.amount.toLocaleString()}` : ''}</td>
                              </tr>
                            )
                          }) : showBreakdown ? breakdown.map((b, bi) => (
                            <tr key={g.key + '-' + b.name} onClick={clickRow} className="cursor-pointer" style={{ backgroundColor: rowBg }}>
                              <td className={td()} style={{ ...tdStyle, borderLeft: 'none', color: 'var(--text3)' }}>{bi === 0 ? dateLabel : ''}</td>
                              <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{b.name}</td>
                              <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>¥{b.amount.toLocaleString()}</td>
                              <td className={td()} style={{ ...tdStyle, color: amountColor }}>
                                {bi === 0 ? (g.description || '（内容なし）') : ''}
                                {bi === 0 && isMulti && <span className="ml-1" style={{ color: 'var(--text3)' }}>×{g.txns.length}件{isOpen ? '▲' : '▼'}</span>}
                              </td>
                              <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{bi === 0 ? g.creditAccount || '（複数）' : ''}</td>
                              <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>{bi === 0 ? `¥${g.amount.toLocaleString()}` : ''}</td>
                            </tr>
                          )) : (
                            <tr onClick={clickRow} className="cursor-pointer" style={{ backgroundColor: rowBg }}>
                              <td className={td()} style={{ ...tdStyle, borderLeft: 'none', color: 'var(--text3)' }}>{dateLabel}</td>
                              <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{g.debitAccount || '（複数）'}</td>
                              <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>¥{g.amount.toLocaleString()}</td>
                              <td className={td()} style={{ ...tdStyle, color: amountColor }}>
                                {g.description || '（内容なし）'}
                                {isMulti && <span className="ml-1" style={{ color: 'var(--text3)' }}>×{g.txns.length}件{isOpen ? '▲' : '▼'}</span>}
                              </td>
                              <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{g.creditAccount || '（複数）'}</td>
                              <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text)' }}>¥{g.amount.toLocaleString()}</td>
                            </tr>
                          )}
                          {isMulti && isOpen && g.txns.map(txn => {
                            const { amount, debitAccount, creditAccount } = getAmount(txn)
                            return (
                              <tr key={txn.id} onClick={() => router.push(`/dashboard/transactions/${txn.id}`)}
                                className="cursor-pointer" style={{ backgroundColor: 'var(--bg3)' }}>
                                <td className={td()} style={{ ...tdStyle, borderLeft: 'none' }} />
                                <td className={td()} style={{ ...tdStyle, color: 'var(--text3)' }}>{debitAccount}</td>
                                <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text3)' }}>¥{amount.toLocaleString()}</td>
                                <td className={td()} style={{ ...tdStyle, color: 'var(--text3)' }}>{txn.memo || '（メモなし）'}</td>
                                <td className={td()} style={{ ...tdStyle, color: 'var(--text3)' }}>{creditAccount}</td>
                                <td className={td(numCell)} style={{ ...tdStyle, color: 'var(--text3)' }}>¥{amount.toLocaleString()}</td>
                              </tr>
                            )
                          })}
                        </>
                      )
                    })
                  })()}
                </tbody>
                <tfoot>
                  <tr style={{ backgroundColor: 'var(--bg3)' }}>
                    <td className="text-[11px] px-3 py-2 border-t-2 font-bold" style={{ borderColor: 'var(--border)' }} colSpan={2}>合計</td>
                    <td className={`text-[11px] px-3 py-2 border-t-2 border-l font-bold ${numCell}`} style={{ borderColor: 'var(--border)', color: totalDebit === totalCredit ? 'var(--text)' : NEGATIVE }}>¥{totalDebit.toLocaleString()}</td>
                    <td className="text-[11px] px-3 py-2 border-t-2 border-l" style={{ borderColor: 'var(--border)' }} />
                    <td className="text-[11px] px-3 py-2 border-t-2 border-l font-bold" style={{ borderColor: 'var(--border)' }}>
                      <span className="inline-flex items-center gap-1">{totalDebit === totalCredit ? '貸借一致' : <><AlertTriangle size={11} />不一致</>}</span>
                    </td>
                    <td className={`text-[11px] px-3 py-2 border-t-2 border-l font-bold ${numCell}`} style={{ borderColor: 'var(--border)', color: totalDebit === totalCredit ? 'var(--text)' : NEGATIVE }}>¥{totalCredit.toLocaleString()}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </main>
    </Page>
  )
}
