'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useHousehold } from '@/lib/household'
import { ASSET_GROUPS, assetGroupIndex, normalizeAssetName } from '@/lib/assetGroups'
import { Page, Header } from '@/components/ui'
import { fetchAllRows } from '@/lib/fetchAll'
import { downloadCSV } from '@/lib/csv'
import { Download, Printer } from 'lucide-react'

type AccountBalance = { id: string; name: string; type: string; balance: number; kind?: string | null; display_order?: number | null }
type DetailLine = { memo: string; amount: number; sign: '+' | '-' }
type TxnDetail = { txnId: string; total: number; sign: '+' | '-'; lines: DetailLine[] }
type DetailGroup = { key: string; date: string; description: string; total: number; sign: '+' | '-'; txns: TxnDetail[] }

export default function BalanceSheetPage() {
  const router = useRouter()
  const { householdId } = useHousehold()
  const [accounts, setAccounts] = useState<AccountBalance[]>([])
  const [loading, setLoading] = useState(true)
  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const [asOfDate, setAsOfDate] = useState(todayStr)
  const [openId, setOpenId] = useState<string | null>(null)
  const [openType, setOpenType] = useState<'asset' | 'liability'>('asset')
  const [details, setDetails] = useState<DetailGroup[]>([])
  const [detailOpening, setDetailOpening] = useState(0)
  const [detailLoading, setDetailLoading] = useState(false)
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null)
  const [expandedTxn, setExpandedTxn] = useState<string | null>(null)
  const [showZero, setShowZero] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchData()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, asOfDate, householdId])

  const fetchData = async () => {
    if (!householdId) return
    setLoading(true)
    const { data: accs } = await supabase.from('accounts').select('id, name, type, display_order').eq('household_id', householdId).order('display_order')
    const { data: pms } = await supabase.from('payment_methods').select('account_id, kind').eq('household_id', householdId)
    const kindByAccount = new Map((pms ?? []).map((p: any) => [p.account_id, p.kind]))
    const entries = await fetchAllRows(() => supabase
      .from('journal_entries')
      .select('account_id, debit_amount, credit_amount, transactions!inner(date)')
      .lte('transactions.date', asOfDate)
      .order('id'))
    if (accs && entries) {
      const debitMap: Record<string, number> = {}
      const creditMap: Record<string, number> = {}
      entries.forEach((e: any) => {
        debitMap[e.account_id] = (debitMap[e.account_id] ?? 0) + (e.debit_amount ?? 0)
        creditMap[e.account_id] = (creditMap[e.account_id] ?? 0) + (e.credit_amount ?? 0)
      })
      const typeOrder: Record<string, number> = { asset: 0, liability: 1 }
      setAccounts(accs
        .filter((a: any) => a.type === 'asset' || a.type === 'liability')
        .sort((a: any, b: any) => (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9))
        .map((a: any) => {
          const d = debitMap[a.id] ?? 0
          const c = creditMap[a.id] ?? 0
          const balance = a.type === 'asset' ? d - c : c - d
          return { id: a.id, name: a.name, type: a.type, balance, kind: kindByAccount.get(a.id) ?? null, display_order: a.display_order ?? null }
        }))
    }
    setLoading(false)
  }

  // 明細を日付・お店単位のグループへ組み立てる
  const buildGroups = (entries: any[], accountId: string, accountType: 'asset' | 'liability', otherByTxn: Record<string, { amount: number; memo: string; accountName: string }[]>) => {
    type TxnAgg = { txnId: string; date: string; description: string; total: number; lines: DetailLine[] }
    const byTxn: Record<string, TxnAgg> = {}
    entries.forEach((e: any) => {
      const txnId = e.transactions?.id
      const debit = e.debit_amount ?? 0
      const credit = e.credit_amount ?? 0
      if (debit === 0 && credit === 0) return
      // 資産は借方増(+)・貸方減(-), 負債は貸方増(+)・借方減(-)
      const amount = accountType === 'asset' ? debit - credit : credit - debit
      const sign: '+' | '-' = amount >= 0 ? '+' : '-'
      if (!byTxn[txnId]) {
        byTxn[txnId] = { txnId, date: e.transactions?.date ?? '', description: e.transactions?.description ?? '', total: 0, lines: [] }
      }
      byTxn[txnId].total += amount
      let lineMemo = e.memo || ''
      if (!lineMemo) {
        const pool = otherByTxn[e.transaction_id]
        if (pool) {
          const idx = pool.findIndex(p => p.amount === Math.abs(amount))
          if (idx !== -1) {
            lineMemo = pool[idx].memo || (pool[idx].accountName ? `→ ${pool[idx].accountName}` : '')
            pool.splice(idx, 1)
          }
        }
      }
      if (!lineMemo) lineMemo = e.transactions?.memo || ''
      byTxn[txnId].lines.push({ memo: lineMemo, amount: Math.abs(amount), sign })
    })

    // 同じ日・同じお店(摘要)の取引を1つのグループにまとめる
    const grouped: Record<string, DetailGroup> = {}
    const order: string[] = []
    Object.values(byTxn).forEach(t => {
      const key = `${t.date}|||${t.description}`
      if (!grouped[key]) { grouped[key] = { key, date: t.date, description: t.description, total: 0, sign: '+', txns: [] }; order.push(key) }
      grouped[key].total += t.total
      grouped[key].txns.push({ txnId: t.txnId, total: Math.abs(t.total), sign: t.total >= 0 ? '+' as const : '-' as const, lines: t.lines })
    })
    return order.map(k => ({ ...grouped[k], sign: grouped[k].total >= 0 ? '+' as const : '-' as const, total: Math.abs(grouped[k].total) }))
  }

  // 相手科目のメモ補完用データを取得（新しく読み込んだ取引分だけ）
  const fetchOtherByTxn = async (accountId: string, txnIds: string[]) => {
    const otherByTxn: Record<string, { amount: number; memo: string; accountName: string }[]> = {}
    if (txnIds.length === 0) return otherByTxn
    const { data: allEntries } = await supabase
      .from('journal_entries')
      .select('transaction_id, account_id, debit_amount, credit_amount, memo, accounts(name)')
      .in('transaction_id', txnIds)
    ;(allEntries ?? []).forEach((e: any) => {
      if (e.account_id === accountId) return
      const amt = e.debit_amount || e.credit_amount || 0
      if (amt === 0) return
      if (!otherByTxn[e.transaction_id]) otherByTxn[e.transaction_id] = []
      otherByTxn[e.transaction_id].push({ amount: amt, memo: e.memo || '', accountName: e.accounts?.name ?? '' })
    })
    return otherByTxn
  }

  const toggleDetail = async (accountId: string, accountType: 'asset' | 'liability') => {
    if (openId === accountId) { setOpenId(null); setExpandedGroup(null); setExpandedTxn(null); return }
    setOpenId(accountId)
    setOpenType(accountType)
    setDetails([])
    setDetailOpening(0)
    setDetailLoading(true)
    setExpandedGroup(null)
    setExpandedTxn(null)

    // 明細は当月分（月初〜基準日）のみ表示し、それより前は繰越残高として1行にまとめる
    const asOf = new Date(asOfDate + 'T00:00:00')
    const monthStart = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, '0')}-01`

    const { data: priorEntries } = await supabase
      .from('journal_entries')
      .select('debit_amount, credit_amount, transactions!inner(date)')
      .eq('account_id', accountId)
      .lt('transactions.date', monthStart)
    const opening = (priorEntries ?? []).reduce((s: number, e: any) => {
      const amount = accountType === 'asset' ? (e.debit_amount ?? 0) - (e.credit_amount ?? 0) : (e.credit_amount ?? 0) - (e.debit_amount ?? 0)
      return s + amount
    }, 0)
    setDetailOpening(opening)

    const { data } = await supabase
      .from('journal_entries')
      .select('transaction_id, debit_amount, credit_amount, memo, transactions!inner(id, date, description, memo)')
      .eq('account_id', accountId)
      .gte('transactions.date', monthStart)
      .lte('transactions.date', asOfDate)
      .order('transactions(date)', { ascending: false })
    if (data) {
      const txnIds = [...new Set(data.map((e: any) => e.transaction_id))]
      // レシート等の複数明細では費用側(借方)にだけメモが入っており、資産・負債側(貸方)には入っていないため、
      // 同じ取引内の他科目エントリを金額でマッチングしてメモを補完する。メモが無い場合は相手科目名で代用する
      const otherByTxn = await fetchOtherByTxn(accountId, txnIds)
      setDetails(buildGroups(data, accountId, accountType, otherByTxn))
    }
    setDetailLoading(false)
  }

  const assets = accounts.filter(a => a.type === 'asset')
  const liabilities = accounts.filter(a => a.type === 'liability')
  const totalAssets = assets.reduce((s, a) => s + a.balance, 0)
  const totalLiabilities = liabilities.reduce((s, a) => s + a.balance, 0)
  const netWorth = totalAssets - totalLiabilities

  // 資産は見やすい順にグループ分けする。分類は支払方法のkind優先（lib/assetGroups）
  const assetGroups = ASSET_GROUPS
  const normalizeName = normalizeAssetName
  const groupIndexOf = (a: AccountBalance) => assetGroupIndex(a.name, a.kind)
  const orderInGroup = (a: AccountBalance) => {
    const g = assetGroups[groupIndexOf(a)]
    const idx = g.names.findIndex(name => normalizeName(name) === normalizeName(a.name))
    return idx >= 0 ? idx : g.names.length
  }
  const groupedAssets = assetGroups.map((g, gi) => {
    const list = assets
      .filter(a => groupIndexOf(a) === gi)
      .sort((a, b) => {
        // 設定画面で並び替えた資産（display_order 2000番台）はその順番を優先。
        // まだ並び替えていない資産は従来の名前順のまま。
        const ka = typeof a.display_order === 'number' && a.display_order >= 2000 ? a.display_order : 100000 + orderInGroup(a)
        const kb = typeof b.display_order === 'number' && b.display_order >= 2000 ? b.display_order : 100000 + orderInGroup(b)
        return ka - kb
      })
    return { label: g.label, list, subtotal: list.reduce((sum, a) => sum + a.balance, 0) }
  })
  const sortedLiabilities = [...liabilities].sort((a, b) => {
    const ka = typeof a.display_order === 'number' && a.display_order >= 3000 ? a.display_order : 100000
    const kb = typeof b.display_order === 'number' && b.display_order >= 3000 ? b.display_order : 100000
    return ka - kb
  })
  const visibleLiabilities = showZero ? sortedLiabilities : sortedLiabilities.filter(a => a.balance !== 0)

  const renderAccountRows = (list: AccountBalance[], type: 'asset' | 'liability') => list.map(a => (
    <div key={a.id} className={a.balance === 0 ? 'no-print' : undefined}>
      <div onClick={() => toggleDetail(a.id, type)}
        className="flex justify-between items-center px-4 py-3 border-b cursor-pointer active:opacity-70"
        style={{ borderColor: 'var(--border)' }}>
        <span className="text-sm flex items-center gap-1.5" style={{ color: 'var(--text2)' }}>
          {a.name}
          <span className="no-print text-xs" style={{ color: 'var(--text3)' }}>{openId === a.id ? '▲' : '▼'}</span>
        </span>
        <span className="text-sm font-medium" style={{ color: a.balance < 0 ? '#f87171' : a.type === 'liability' && a.balance > 0 ? '#f87171' : 'var(--text)' }}>
          {a.balance < 0 ? `-¥${Math.abs(a.balance).toLocaleString()}` : a.balance > 0 ? `¥${a.balance.toLocaleString()}` : '—'}
        </span>
      </div>
      {openId === a.id && (
        <div style={{ backgroundColor: 'var(--bg3)' }}>
          {detailLoading ? (
            <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>読み込み中...</p>
          ) : (
            <>
              <div className="flex justify-between items-center px-6 py-2 border-b" style={{ borderColor: 'var(--border)' }}>
                <p className="text-xs" style={{ color: 'var(--text3)' }}>繰越残高（今月より前）</p>
                <p className="text-xs font-medium" style={{ color: 'var(--text2)' }}>
                  {detailOpening < 0 ? `-¥${Math.abs(detailOpening).toLocaleString()}` : `¥${detailOpening.toLocaleString()}`}
                </p>
              </div>
              {details.length === 0 && (
                <p className="text-xs text-center py-3" style={{ color: 'var(--text3)' }}>今月の明細なし</p>
              )}
            </>
          )}
          {!detailLoading && details.map((d, i) => {
            const single = d.txns.length === 1
            const groupOpen = expandedGroup === d.key
            const renderTxnLines = (t: TxnDetail) => (
              <div className="pb-1" style={{ backgroundColor: 'var(--bg2)' }}>
                {t.lines.map((line, j) => (
                  <div key={j} className="flex justify-between items-center px-8 py-1">
                    <p className="text-xs" style={{ color: 'var(--text3)' }}>{line.memo || '（メモなし）'}</p>
                    <p className="text-xs" style={{ color: line.sign === '+' ? 'var(--text3)' : '#f87171' }}>
                      {line.sign === '-' ? '-' : ''}¥{line.amount.toLocaleString()}
                    </p>
                  </div>
                ))}
                <div className="px-6 pt-1">
                  <button onClick={() => router.push(`/dashboard/transactions/${t.txnId}?from=balance-sheet`)}
                    className="text-xs" style={{ color: 'var(--accent)' }}>
                    取引詳細 →
                  </button>
                </div>
              </div>
            )
            const hasDetail = !single || d.txns[0].lines.length > 1 || d.txns[0].lines.some(l => l.memo)
            return (
              <div key={d.key} className="border-b" style={{ borderColor: 'var(--border)' }}>
                <div
                  onClick={() => {
                    if (single) {
                      if (hasDetail) setExpandedTxn(expandedTxn === d.txns[0].txnId ? null : d.txns[0].txnId)
                      else router.push(`/dashboard/transactions/${d.txns[0].txnId}?from=balance-sheet`)
                    } else {
                      setExpandedGroup(groupOpen ? null : d.key)
                    }
                  }}
                  className="flex justify-between items-center px-6 py-2 cursor-pointer active:opacity-70"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium truncate" style={{ color: 'var(--text)' }}>
                      {d.description || '（内容なし）'}
                      {!single && <span className="ml-1.5" style={{ color: 'var(--text3)' }}>×{d.txns.length}件</span>}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--text3)' }}>{d.date}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 ml-2">
                    <span className="text-xs font-medium" style={{ color: d.sign === '+' ? 'var(--accent)' : '#f87171' }}>
                      {d.sign === '+' ? '+' : '-'}¥{d.total.toLocaleString()}
                    </span>
                    {hasDetail && (
                      <span className="text-[10px]" style={{ color: 'var(--text3)' }}>
                        {single ? (expandedTxn === d.txns[0].txnId ? '▲' : '▼') : (groupOpen ? '▲' : '▼')}
                      </span>
                    )}
                  </div>
                </div>
                {single && hasDetail && expandedTxn === d.txns[0].txnId && renderTxnLines(d.txns[0])}
                {!single && groupOpen && (
                  <div style={{ backgroundColor: 'var(--bg3)' }}>
                    {d.txns.map((t, ti) => (
                      <div key={t.txnId} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <div
                          onClick={() => setExpandedTxn(expandedTxn === t.txnId ? null : t.txnId)}
                          className="flex justify-between items-center px-8 py-1.5 cursor-pointer active:opacity-70"
                        >
                          <span className="text-xs" style={{ color: 'var(--text3)' }}>明細{ti + 1}</span>
                          <div className="flex items-center gap-1">
                            <span className="text-xs font-medium" style={{ color: t.sign === '+' ? 'var(--accent)' : '#f87171' }}>
                              {t.sign === '+' ? '+' : '-'}¥{t.total.toLocaleString()}
                            </span>
                            <span className="text-[10px]" style={{ color: 'var(--text3)' }}>{expandedTxn === t.txnId ? '▲' : '▼'}</span>
                          </div>
                        </div>
                        {expandedTxn === t.txnId && renderTxnLines(t)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  ))

  const handleExportCSV = () => {
    const rows: (string | number)[][] = [['区分', '科目', '残高']]
    // CSVは画面と同じグループ順＋小計行。0円科目もデータ完全性のため保持する
    groupedAssets.forEach(group => {
      group.list.forEach(a => rows.push([`資産（${group.label}）`, a.name, a.balance]))
      rows.push([`資産（${group.label}）`, `${group.label}小計`, group.subtotal])
    })
    rows.push(['資産', '資産合計', totalAssets])
    sortedLiabilities.forEach(a => rows.push(['負債', a.name, a.balance]))
    rows.push(['負債', '負債合計', totalLiabilities])
    rows.push(['', '純資産', netWorth])
    downloadCSV(`資産_${asOfDate}時点.csv`, rows)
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
      <main className="max-w-lg md:max-w-4xl mx-auto p-4 flex flex-col gap-4">
        <p className="print-only print-period">資産　基準日：{asOfDate}時点</p>

        {/* タブ：収支／資産（内部的には損益計算書／貸借対照表） */}
        <div className="no-print flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
          <button onClick={() => router.replace('/dashboard/pl')}
            className="flex-1 py-2 text-sm font-medium transition-colors" style={{ backgroundColor: 'var(--bg2)', color: 'var(--text3)' }}>収支</button>
          <button className="flex-1 py-2 text-sm font-medium" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>資産</button>
        </div>

        <div className="no-print rounded-2xl border p-3 sm:p-4 flex gap-2 sm:gap-3" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          <div className="flex-1 min-w-0">
            <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>基準日（この日時点の残高）</label>
            <input type="date" value={asOfDate} onChange={e => setAsOfDate(e.target.value)}
              className="w-full min-w-0 rounded-xl border px-2 py-2 text-sm outline-none"
              style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
          </div>
        </div>

        <label className="no-print flex items-center gap-2 text-xs px-1" style={{ color: 'var(--text3)' }}>
          <input type="checkbox" checked={showZero} onChange={e => setShowZero(e.target.checked)} />
          0円の科目も表示
        </label>

        {loading ? (
          <p className="text-center py-8" style={{ color: 'var(--text3)' }}>読み込み中...</p>
        ) : (
          <>
            <div className="print-bs-grid rounded-2xl border overflow-hidden grid md:grid-cols-2" style={{ borderColor: 'var(--border)' }}>
              {/* 資産の部（左） */}
              <div className="flex flex-col">
                <div className="px-4 py-3 border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <p className="text-xs font-bold text-center" style={{ color: 'var(--accent)' }}>資産の部</p>
                </div>
                <div className="flex-1" style={{ backgroundColor: 'var(--bg2)' }}>
                  {assets.length === 0 ? <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                    : groupedAssets.map(group => {
                      const visible = showZero ? group.list : group.list.filter(a => a.balance !== 0)
                      if (visible.length === 0) return null
                      return (
                        <div key={group.label} className={group.list.every(a => a.balance === 0) ? 'no-print' : undefined}>
                          <div className="flex justify-between items-center px-4 py-2 border-b"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                            <span className="text-xs font-bold" style={{ color: 'var(--text2)' }}>{group.label}</span>
                            <span className="text-xs font-bold" style={{ color: 'var(--text2)' }}>
                              {group.subtotal < 0 ? `-¥${Math.abs(group.subtotal).toLocaleString()}` : `¥${group.subtotal.toLocaleString()}`}
                            </span>
                          </div>
                          {renderAccountRows(visible, 'asset')}
                        </div>
                      )
                    })}
                </div>
                <div className="flex justify-between items-center px-4 py-3 border-t"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                  <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>資産合計</span>
                  <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>¥{totalAssets.toLocaleString()}</span>
                </div>
              </div>

              {/* 負債の部 + 純資産（右、中央線で仕切る） */}
              <div className="flex flex-col border-t md:border-t-0 md:border-l" style={{ borderColor: 'var(--border)' }}>
                <div className="px-4 py-3 border-b" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <p className="text-xs font-bold text-center" style={{ color: 'var(--text2)' }}>負債の部</p>
                </div>
                <div style={{ backgroundColor: 'var(--bg2)' }}>
                  {liabilities.length === 0 ? <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>データなし</p>
                     : visibleLiabilities.length === 0 ? <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>残高のある負債なし</p>
                    : renderAccountRows(visibleLiabilities, 'liability')}
                </div>
                <div className="flex justify-between items-center px-4 py-3 border-t border-b"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                  <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>負債合計</span>
                  <span className="text-sm font-bold" style={{ color: totalLiabilities > 0 ? '#f87171' : 'var(--text3)' }}>
                    {totalLiabilities < 0 ? `-¥${Math.abs(totalLiabilities).toLocaleString()}` : `¥${totalLiabilities.toLocaleString()}`}
                  </span>
                </div>

                <div className="flex-1 px-4 py-4" style={{ backgroundColor: 'var(--bg2)' }}>
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="text-xs" style={{ color: 'var(--text3)' }}>資産 − 負債</p>
                      <p className="font-bold mt-0.5" style={{ color: 'var(--text)' }}>純資産</p>
                    </div>
                    <span className="text-2xl font-bold" style={{ color: netWorth >= 0 ? 'var(--accent)' : '#f87171' }}>
                      {netWorth >= 0 ? '' : '-'}¥{Math.abs(netWorth).toLocaleString()}
                    </span>
                  </div>
                  {totalAssets > 0 && (
                    <>
                      <div className="mt-3 rounded-xl overflow-hidden h-2" style={{ backgroundColor: 'var(--bg3)' }}>
                        <div className="h-full" style={{ width: `${Math.min(100, (totalLiabilities / totalAssets) * 100)}%`, backgroundColor: '#f87171' }} />
                      </div>
                      <p className="text-xs mt-1.5" style={{ color: 'var(--text3)' }}>
                        負債合計は資産合計の{Math.round((totalLiabilities / totalAssets) * 100)}%
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </Page>
  )
}
