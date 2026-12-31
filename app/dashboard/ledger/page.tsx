'use client'

import { useEffect, useState, Fragment } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useHousehold } from '@/lib/household'
import { Page, Header } from '@/components/ui'
import { downloadCSV } from '@/lib/csv'
import { monthEndStr } from '@/lib/date'
import { Download, Printer } from 'lucide-react'

type Account = { id: string; name: string; type: string }
type LedgerEntry = {
  id: string
  txnId: string
  date: string
  description: string
  debit_amount: number
  credit_amount: number
  balance: number
  counterpart: string
  memo: string
}
type LedgerGroup = {
  key: string
  date: string
  description: string
  debit_amount: number
  credit_amount: number
  balance: number
  counterpart: string
  entries: LedgerEntry[]
}

const TYPE_LABEL: Record<string, string> = {
  expense: '支出', income: '収入', asset: '資産', liability: '負債',
}
// 右端の累計欄の呼び方。収入・負債は貸方で増えるので、符号もそちら向きにそろえる
const BALANCE_LABEL: Record<string, string> = {
  expense: '累計支出', income: '累計収入', asset: '残高', liability: '未払い残高',
}
const balanceSign = (type?: string) => (type === 'income' || type === 'liability' ? -1 : 1)

const NEGATIVE = '#f87171'

export default function LedgerPage() {
  const router = useRouter()
  const { householdId } = useHousehold()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [entries, setEntries] = useState<LedgerEntry[]>([])
  const [openingBalance, setOpeningBalance] = useState(0)
  const today = new Date()
  const firstOfMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const [startDate, setStartDate] = useState(firstOfMonth)
  const [endDate, setEndDate] = useState(todayStr)
  const [loading, setLoading] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  // 集計・グラフの科目名から来た場合は、戻るボタンでそちらに戻れるようにする
  // （対象月・タブ・開いていた科目も復元する。通常の遷移で戻る場合は履歴側で復元される）
  const backPath = (() => {
    if (typeof window === 'undefined') return '/dashboard'
    const params = new URLSearchParams(window.location.search)
    if (params.get('from') !== 'analytics') return '/dashboard'
    const analyticsParams = new URLSearchParams()
    for (const name of ['month', 'tab', 'detail']) {
      const value = params.get(name)
      if (value) analyticsParams.set(name, value)
    }
    return `/dashboard/analytics${analyticsParams.toString() ? `?${analyticsParams.toString()}` : ''}`
  })()

  // 明細を開くときに、科目と期間を渡して戻り先を復元できるようにする
  const detailHref = (txnId: string) =>
    `/dashboard/transactions/${txnId}?${new URLSearchParams({ from: 'ledger', account: selectedId, start: startDate, end: endDate }).toString()}`

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchAccounts()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, householdId])

  useEffect(() => {
    if (selectedId) fetchLedger()
  }, [selectedId, startDate, endDate])

  const fetchAccounts = async () => {
    if (!householdId) return
    const { data } = await supabase.from('accounts').select('id, name, type').eq('household_id', householdId).order('display_order')
    if (data) {
      const typeOrder: Record<string, number> = { asset: 0, liability: 1, income: 2, expense: 3 }
      const sorted = [...data].sort((a, b) => (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9))
      setAccounts(sorted)

      // 集計・グラフの科目名から来た場合（?account=<id>&month=<yyyy-mm>）は、その科目・対象月を初期表示にする
      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
      const paramAccountId = params?.get('account')
      const paramMonth = params?.get('month')
      const paramStart = params?.get('start')
      const paramEnd = params?.get('end')
      if (paramStart && /^\d{4}-\d{2}-\d{2}$/.test(paramStart)) setStartDate(paramStart)
      else if (paramMonth) setStartDate(`${paramMonth}-01`)
      if (paramEnd && /^\d{4}-\d{2}-\d{2}$/.test(paramEnd)) setEndDate(paramEnd)
      else if (paramMonth) setEndDate(monthEndStr(paramMonth))
      if (paramAccountId && sorted.some(a => a.id === paramAccountId)) {
        setSelectedId(paramAccountId)
        return
      }

      const foodAccount = sorted.find(a => a.name === '食費')
      if (foodAccount) setSelectedId(foodAccount.id)
      else if (sorted.length > 0) setSelectedId(sorted[0].id)
    }
  }

  const fetchLedger = async () => {
    setLoading(true)

    // 開始日より前の残高（開始日前までの累計）
    const { data: priorEntries } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, transactions!inner(date)')
      .eq('account_id', selectedId)
      .lt('transactions.date', startDate)
    const sign = balanceSign(accounts.find(a => a.id === selectedId)?.type)
    const opening = sign * (priorEntries ?? []).reduce((s: number, e: any) => s + (e.debit_amount ?? 0) - (e.credit_amount ?? 0), 0)
    setOpeningBalance(opening)

    const { data } = await supabase
      .from('journal_entries')
      .select(`
        id, debit_amount, credit_amount, memo,
        transactions!inner(id, date, description),
        accounts(name)
      `)
      .eq('account_id', selectedId)
      .gte('transactions.date', startDate)
      .lte('transactions.date', endDate)
      .order('transactions(date)', { ascending: true })

    if (data) {
      // 相手科目を取得（同じ取引内の他科目エントリ）。費用・収益からは資産・負債側だけを、
      // 資産・負債からは費用・収益側だけを拾う（同じレシート内の他カテゴリに引きずられないように）
      const selectedType = accounts.find(a => a.id === selectedId)?.type
      // 資産・負債側を見ている場合は、費用・収益の相手科目に加えて、振替やクレカ引き落としのような
      // 資産⇄資産・資産⇄負債の相手科目も拾う（除外すると振替が「複数」表示になってしまうため）
      const wantTypes = selectedType === 'expense' || selectedType === 'income' ? ['asset', 'liability'] : ['expense', 'income', 'asset', 'liability']
      const txnIds = [...new Set(data.map((e: any) => e.transactions?.id).filter(Boolean))]
      const counterpartByTxn: Record<string, Set<string>> = {}
      if (txnIds.length > 0) {
        const { data: others } = await supabase
          .from('journal_entries')
          .select('transaction_id, account_id, accounts(name, type)')
          .in('transaction_id', txnIds)
        ;(others ?? []).forEach((e: any) => {
          if (e.account_id === selectedId) return
          if (!wantTypes.includes(e.accounts?.type)) return
          if (!counterpartByTxn[e.transaction_id]) counterpartByTxn[e.transaction_id] = new Set()
          if (e.accounts?.name) counterpartByTxn[e.transaction_id].add(e.accounts.name)
        })
      }

      let balance = opening
      const rows: LedgerEntry[] = data.map((e: any) => {
        balance += sign * ((e.debit_amount ?? 0) - (e.credit_amount ?? 0))
        const txnId = e.transactions?.id ?? ''
        const names = counterpartByTxn[txnId]
        const counterpart = names ? (names.size === 1 ? [...names][0] : `複数科目(${names.size})`) : ''
        return {
          id: e.id,
          txnId,
          date: e.transactions?.date ?? '',
          description: e.transactions?.description ?? '',
          debit_amount: e.debit_amount ?? 0,
          credit_amount: e.credit_amount ?? 0,
          balance,
          counterpart,
          memo: e.memo || '',
        }
      })
      setEntries(rows)
    }
    setLoading(false)
  }

  const selectedAccount = accounts.find(a => a.id === selectedId)
  const balanceLabel = BALANCE_LABEL[selectedAccount?.type ?? ''] ?? '残高'
  const closingBalance = openingBalance + balanceSign(selectedAccount?.type) * (entries.reduce((sum, e) => sum + e.debit_amount - e.credit_amount, 0))
  const totalDebit = entries.reduce((s, e) => s + e.debit_amount, 0)
  const totalCredit = entries.reduce((s, e) => s + e.credit_amount, 0)

  // 同じ日・同じお店(摘要)の仕訳を1行にまとめる
  const groups: LedgerGroup[] = []
  const groupIndex: Record<string, number> = {}
  entries.forEach(e => {
    const key = `${e.date}|||${e.description}`
    if (!(key in groupIndex)) {
      groupIndex[key] = groups.length
      groups.push({ key, date: e.date, description: e.description, debit_amount: 0, credit_amount: 0, balance: 0, counterpart: e.counterpart, entries: [] })
    }
    const g = groups[groupIndex[key]]
    g.debit_amount += e.debit_amount
    g.credit_amount += e.credit_amount
    g.balance = e.balance
    if (g.counterpart !== e.counterpart) g.counterpart = ''
    g.entries.push(e)
  })

  const handleExportCSV = () => {
    const rows: (string | number)[][] = [['日付', '内容', '相手科目', '借方', '貸方', balanceLabel]]
    rows.push(['', '開始日前までの累計', '', '', '', openingBalance])
    groups.forEach(g => {
      rows.push([g.date, g.description || '', g.counterpart || '（複数）', g.debit_amount !== 0 ? g.debit_amount : '', g.credit_amount !== 0 ? g.credit_amount : '', g.balance])
    })
    rows.push(['', `合計／${balanceLabel}（終了日時点）`, '', totalDebit, totalCredit, closingBalance])
    downloadCSV(`科目別の記録_${selectedAccount?.name ?? ''}_${startDate}_${endDate}.csv`, rows)
  }

  return (
    <Page>
      <Header title="取引履歴" backPath={backPath} right={
        <div className="flex gap-2">
          <button onClick={handleExportCSV} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Download size={12} />CSV</button>
          <button onClick={() => window.print()} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}><Printer size={12} />印刷/PDF</button>
        </div>
      } />
      <main className="max-w-lg md:max-w-5xl mx-auto p-4 flex flex-col gap-4">
        <p className="print-only print-period">科目別の記録　{selectedAccount?.name}　対象期間：{startDate} 〜 {endDate}</p>

        {/* タブ：取引履歴／科目別の記録（内部的には仕訳帳／総勘定元帳） */}
        <div className="no-print flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
          <button onClick={() => router.replace('/dashboard/transactions')}
            className="flex-1 py-2 text-sm font-medium transition-colors" style={{ backgroundColor: 'var(--bg2)', color: 'var(--text3)' }}>取引履歴</button>
          <button className="flex-1 py-2 text-sm font-medium" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>科目別の記録</button>
        </div>

        {/* 日付範囲 */}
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

        {/* 科目選択 */}
        <div className="no-print rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          <label className="block text-xs mb-1.5" style={{ color: 'var(--text3)' }}>勘定科目</label>
          <select value={selectedId} onChange={e => setSelectedId(e.target.value)}
            className="w-full rounded-xl border px-3 py-2.5 text-sm outline-none"
            style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}>
            {['expense', 'income', 'asset', 'liability'].map(type => {
              const group = accounts.filter(a => a.type === type)
              if (group.length === 0) return null
              return (
                <optgroup key={type} label={TYPE_LABEL[type] ?? type}>
                  {group.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </optgroup>
              )
            })}
          </select>
        </div>

        {/* 元帳：スマホはカード形式 */}
        {loading ? (
          <p className="text-center py-8" style={{ color: 'var(--text3)' }}>読み込み中...</p>
        ) : (
          <div className="no-print md:hidden rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
            <div className="px-4 py-3 border-b flex items-center justify-between"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
              <p className="text-xs font-bold" style={{ color: 'var(--accent)' }}>
                {selectedAccount?.name}（{TYPE_LABEL[selectedAccount?.type ?? ''] ?? ''}）
              </p>
              <p className="text-xs" style={{ color: 'var(--text3)' }}>{entries.length}件</p>
            </div>

            {/* 開始日前までの累計 */}
            <div className="flex justify-between items-center px-4 py-2.5 border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
              <span className="text-sm font-medium" style={{ color: 'var(--text2)' }}>開始日前までの累計</span>
              <span className="text-sm font-medium" style={{ color: openingBalance < 0 ? NEGATIVE : 'var(--text)' }}>
                ¥{openingBalance.toLocaleString()}
              </span>
            </div>

            {groups.length === 0 ? (
              <p className="text-sm text-center py-6" style={{ color: 'var(--text3)' }}>この期間の仕訳はありません</p>
            ) : groups.map(g => {
              const isMulti = g.entries.length > 1
              const isOpen = expandedKey === g.key
              const amount = g.debit_amount !== 0 ? g.debit_amount : g.credit_amount
              const isCredit = g.credit_amount > 0 && g.debit_amount === 0
              return (
                <div key={g.key} className="border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                  <div
                    onClick={() => isMulti ? setExpandedKey(isOpen ? null : g.key) : router.push(detailHref(g.entries[0].txnId))}
                    className="px-4 py-3 flex items-center justify-between gap-2 cursor-pointer active:opacity-70"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate" style={{ color: 'var(--text)' }}>
                        {g.description || '（内容なし）'}
                        {isMulti && <span className="ml-1.5 text-xs" style={{ color: 'var(--text3)' }}>×{g.entries.length}件{isOpen ? '▲' : '▼'}</span>}
                      </p>
                      <p className="text-xs truncate" style={{ color: 'var(--text3)' }}>
                        {g.date}{g.counterpart && ` · → ${g.counterpart}`}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-semibold" style={{ color: isCredit ? 'var(--accent)' : 'var(--text)' }}>
                        ¥{amount.toLocaleString()}
                      </p>
                      <p className="text-[10px]" style={{ color: g.balance < 0 ? NEGATIVE : 'var(--text3)' }}>{balanceLabel} ¥{g.balance.toLocaleString()}</p>
                    </div>
                  </div>
                  {isMulti && isOpen && (
                    <div style={{ backgroundColor: 'var(--bg3)' }}>
                      {g.entries.map(e => {
                        const eAmount = e.debit_amount !== 0 ? e.debit_amount : e.credit_amount
                        const eIsCredit = e.credit_amount > 0 && e.debit_amount === 0
                        return (
                          <div key={e.id} onClick={() => router.push(detailHref(e.txnId))}
                            className="px-4 py-2 pl-6 flex items-center justify-between cursor-pointer active:opacity-70 border-t"
                            style={{ borderColor: 'var(--border)' }}>
                            <p className="text-xs truncate" style={{ color: 'var(--text3)' }}>{e.memo || '（メモなし）'}</p>
                            <p className="text-xs font-medium shrink-0 ml-2" style={{ color: eIsCredit ? 'var(--accent)' : 'var(--text2)' }}>
                              ¥{eAmount.toLocaleString()}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}

            {/* 合計 */}
            {entries.length > 0 && (
              <div className="px-4 py-3 border-t flex flex-col gap-1" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <div className="flex justify-between">
                  <span className="text-xs" style={{ color: 'var(--text3)' }}>借方合計 / 貸方合計</span>
                  <span className="text-xs" style={{ color: 'var(--text2)' }}>¥{totalDebit.toLocaleString()} / ¥{totalCredit.toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>{balanceLabel}（終了日時点）</span>
                  <span className="text-sm font-bold" style={{ color: closingBalance < 0 ? NEGATIVE : 'var(--text)' }}>
                    ¥{closingBalance.toLocaleString()}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 元帳テーブル：PC（伝票の総勘定元帳と同じ列構成） */}
        {loading ? null : (
          <div className="print-table hidden md:block rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
            {/* ヘッダー */}
            <div className="px-4 py-3 border-b flex items-center justify-between"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
              <p className="text-xs font-bold" style={{ color: 'var(--accent)' }}>
                {selectedAccount?.name}（{TYPE_LABEL[selectedAccount?.type ?? ''] ?? ''}）
              </p>
              <p className="text-xs" style={{ color: 'var(--text3)' }}>{entries.length}件</p>
            </div>

            <table className="w-full border-collapse" style={{ tableLayout: 'fixed' }}>
              <colgroup>
                <col style={{ width: '9%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '29%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '15%' }} />
              </colgroup>
              <thead>
                <tr style={{ backgroundColor: 'var(--bg3)' }}>
                  {['日付', '相手科目', '内容', '借方', '貸方', balanceLabel].map((h, i) => (
                    <th key={h} className={`text-[11px] font-medium px-3 py-2.5 border-b-2 text-center ${i > 0 ? 'border-l' : ''}`}
                      style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {/* 開始日前までの累計 */}
                <tr style={{ backgroundColor: 'var(--bg3)' }}>
                  <td className="text-xs px-3 py-2 border-t" style={{ borderColor: 'var(--border)', borderLeft: 'none', color: 'var(--text3)' }}>—</td>
                  <td className="text-xs px-3 py-2 border-t border-l" style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>—</td>
                  <td className="text-xs px-3 py-2 border-t border-l font-medium" style={{ borderColor: 'var(--border)', color: 'var(--text2)' }}>開始日前までの累計</td>
                  <td className="text-xs px-3 py-2 border-t border-l text-right tabular-nums" style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>—</td>
                  <td className="text-xs px-3 py-2 border-t border-l text-right tabular-nums" style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>—</td>
                  <td className="text-xs px-3 py-2 border-t border-l text-right tabular-nums font-medium" style={{ borderColor: 'var(--border)', color: openingBalance < 0 ? NEGATIVE : 'var(--text)' }}>
                    ¥{openingBalance.toLocaleString()}
                  </td>
                </tr>

                {groups.length === 0 ? (
                  <tr><td colSpan={6} className="text-sm text-center py-6" style={{ color: 'var(--text3)' }}>この期間の仕訳はありません</td></tr>
                ) : groups.map((g, gi) => {
                  const isMulti = g.entries.length > 1
                  const isOpen = expandedKey === g.key
                  const rowBg = gi % 2 === 1 ? 'var(--bg2)' : 'transparent'
                  const td = (extra = '') => `text-xs px-3 py-2 border-t border-l truncate ${extra}`
                  const tdStyle = { borderColor: 'var(--border)' as const }
                  return (
                    <Fragment key={g.key}>
                      <tr
                        onClick={() => isMulti ? setExpandedKey(isOpen ? null : g.key) : router.push(detailHref(g.entries[0].txnId))}
                        className="cursor-pointer" style={{ backgroundColor: rowBg }}>
                        <td className={td()} style={{ ...tdStyle, borderLeft: 'none', color: 'var(--text3)' }}>{g.date.slice(5).replace('-', '/')}</td>
                        <td className={td()} style={{ ...tdStyle, color: 'var(--text2)' }}>{g.counterpart || '（複数）'}</td>
                        <td className={td()} style={{ ...tdStyle, color: 'var(--text)' }}>
                          {g.description || '（内容なし）'}
                          {isMulti && <span className="ml-1" style={{ color: 'var(--text3)' }}>×{g.entries.length}件{isOpen ? '▲' : '▼'}</span>}
                        </td>
                        <td className={`${td()} text-right tabular-nums`} style={{ ...tdStyle, color: g.debit_amount > 0 ? 'var(--text)' : 'var(--text3)' }}>
                          {g.debit_amount !== 0 ? `¥${g.debit_amount.toLocaleString()}` : '—'}
                        </td>
                        <td className={`${td()} text-right tabular-nums`} style={{ ...tdStyle, color: g.credit_amount > 0 ? 'var(--accent)' : 'var(--text3)' }}>
                          {g.credit_amount !== 0 ? `¥${g.credit_amount.toLocaleString()}` : '—'}
                        </td>
                        <td className={`${td()} text-right tabular-nums font-medium`} style={{ ...tdStyle, color: g.balance < 0 ? NEGATIVE : 'var(--text)' }}>
                          ¥{g.balance.toLocaleString()}
                        </td>
                      </tr>
                      {isMulti && isOpen && g.entries.map(e => (
                        <tr key={e.id} onClick={() => router.push(detailHref(e.txnId))}
                          className="cursor-pointer" style={{ backgroundColor: 'var(--bg3)' }}>
                          <td className={td()} style={{ ...tdStyle, borderLeft: 'none' }} />
                          <td className={td()} style={{ ...tdStyle, color: 'var(--text3)' }}>{e.counterpart || ''}</td>
                          <td className={td()} style={{ ...tdStyle, color: 'var(--text3)' }}>{e.memo || '—'}</td>
                          <td className={`${td()} text-right tabular-nums`} style={{ ...tdStyle, color: 'var(--text3)' }}>
                            {e.debit_amount !== 0 ? `¥${e.debit_amount.toLocaleString()}` : '—'}
                          </td>
                          <td className={`${td()} text-right tabular-nums`} style={{ ...tdStyle, color: 'var(--text3)' }}>
                            {e.credit_amount !== 0 ? `¥${e.credit_amount.toLocaleString()}` : '—'}
                          </td>
                          <td className={`${td()} text-right tabular-nums`} style={{ ...tdStyle, color: 'var(--text3)' }}>—</td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}

                {/* 合計 */}
                {entries.length > 0 && (
                  <tr style={{ backgroundColor: 'var(--bg3)' }}>
                    <td className="text-xs px-3 py-2.5 border-t font-bold" colSpan={3} style={{ borderColor: 'var(--border)', borderLeft: 'none', color: 'var(--text)' }}>合計 ／ {balanceLabel}（終了日時点）</td>
                    <td className="text-xs px-3 py-2.5 border-t border-l text-right tabular-nums font-bold" style={{ borderColor: 'var(--border)', color: 'var(--text)' }}>¥{totalDebit.toLocaleString()}</td>
                    <td className="text-xs px-3 py-2.5 border-t border-l text-right tabular-nums font-bold" style={{ borderColor: 'var(--border)', color: 'var(--accent)' }}>¥{totalCredit.toLocaleString()}</td>
                    <td className="text-xs px-3 py-2.5 border-t border-l text-right tabular-nums font-bold" style={{ borderColor: 'var(--border)', color: closingBalance < 0 ? NEGATIVE : 'var(--text)' }}>
                      ¥{closingBalance.toLocaleString()}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </Page>
  )
}
