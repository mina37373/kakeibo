'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { monthEndStr } from '@/lib/date'
import { fetchAllRows } from '@/lib/fetchAll'
import { Printer } from 'lucide-react'

type Account = { id: string; name: string; type: string }
type Entry = {
  account_id: string
  debit_amount: number | null
  credit_amount: number | null
  memo: string | null
  transactions: { id: string; date: string; description: string; memo: string | null } | null
}

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const total = y * 12 + (m - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}
const yen = (n: number) => `${n < 0 ? '-' : ''}¥${Math.abs(Math.round(n)).toLocaleString()}`
const signedYen = (n: number) => `${n > 0 ? '+' : ''}${yen(n)}`

const ASSET_GROUPS = [
  { label: '現金・預金', names: ['美奈現金', '凌也現金', '住友銀行', 'イオン銀行', '淡路信用金庫', '山口銀行'], keywords: ['現金', '銀行', '信用金庫', '預金'] },
  { label: '電子マネー・商品券', names: ['美奈PayPay', '凌也PayPay', 'WAON', 'すもとペイ'], keywords: ['paypay', 'waon', 'ペイ', '商品券', 'ギフト券', '電子マネー', 'suica', 'icoca'] },
  { label: '有価証券', names: ['sbi証券　積立', 'sbi証券　個別株', 'nisa 枠投資信託'], keywords: ['証券', '投資信託', 'nisa', '株式', '株'] },
  { label: 'その他', names: [] as string[], keywords: [] as string[] },
]
function groupIndexOf(name: string): number {
  const exact = ASSET_GROUPS.findIndex(g => g.names.includes(name))
  if (exact >= 0) return exact
  const lower = name.toLowerCase()
  const byKeyword = ASSET_GROUPS.findIndex(g => g.keywords.some(k => lower.includes(k.toLowerCase())))
  return byKeyword >= 0 ? byKeyword : ASSET_GROUPS.length - 1
}

export default function MonthlyReportPage() {
  const router = useRouter()
  const [month, setMonth] = useState('2026-08')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [entries, setEntries] = useState<Entry[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchData()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, month])

  const fetchData = async () => {
    setLoading(true)
    const { data: accs } = await supabase.from('accounts').select('id, name, type').order('display_order')
    const rows = await fetchAllRows(() => supabase
      .from('journal_entries')
      .select('account_id, debit_amount, credit_amount, memo, transactions!inner(id, date, description, memo)')
      .lte('transactions.date', monthEndStr(month))
      .order('id'))
    setAccounts((accs ?? []) as Account[])
    setEntries((rows ?? []) as Entry[])
    setLoading(false)
  }

  const report = useMemo(() => {
    const byId = new Map(accounts.map(a => [a.id, a]))
    const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5))
    const trend = months.map(m => {
      let income = 0
      let expense = 0
      entries.forEach(e => {
        if (!e.transactions?.date.startsWith(m)) return
        const type = byId.get(e.account_id)?.type
        if (type === 'income' && (e.credit_amount ?? 0) > 0) income += e.credit_amount ?? 0
        if (type === 'expense' && (e.debit_amount ?? 0) !== 0) expense += e.debit_amount ?? 0
      })
      return { month: m, income, expense, balance: income - expense }
    })
    const current = trend[trend.length - 1] ?? { income: 0, expense: 0, balance: 0 }
    const prevMonth = shiftMonth(month, -1)

    const catMap = new Map<string, { name: string; total: number; prev: number }>()
    const large: { date: string; description: string; account: string; amount: number; memo: string }[] = []
    entries.forEach(e => {
      const acc = byId.get(e.account_id)
      const date = e.transactions?.date ?? ''
      if (acc?.type !== 'expense') return
      const amount = e.debit_amount ?? 0
      if (date.startsWith(month) && amount !== 0) {
        const row = catMap.get(acc.name) ?? { name: acc.name, total: 0, prev: 0 }
        row.total += amount
        catMap.set(acc.name, row)
        if (amount >= 20000) {
          large.push({
            date,
            description: e.transactions?.description ?? '',
            account: acc.name,
            amount,
            memo: e.memo || e.transactions?.memo || '',
          })
        }
      }
      if (date.startsWith(prevMonth) && amount !== 0) {
        const row = catMap.get(acc.name) ?? { name: acc.name, total: 0, prev: 0 }
        row.prev += amount
        catMap.set(acc.name, row)
      }
    })
    const categories = [...catMap.values()]
      .filter(c => c.total !== 0)
      .sort((a, b) => b.total - a.total)
    large.sort((a, b) => b.amount - a.amount)

    const balances = accounts
      .filter(a => a.type === 'asset' || a.type === 'liability')
      .map(a => {
        let debit = 0
        let credit = 0
        entries.forEach(e => {
          if (e.account_id !== a.id) return
          debit += e.debit_amount ?? 0
          credit += e.credit_amount ?? 0
        })
        return { ...a, balance: a.type === 'asset' ? debit - credit : credit - debit }
      })
    const groupedAssets = ASSET_GROUPS.map((g, gi) => {
      const list = balances.filter(a => a.type === 'asset' && groupIndexOf(a.name) === gi && a.balance !== 0)
      return { label: g.label, list, subtotal: list.reduce((s, a) => s + a.balance, 0) }
    }).filter(g => g.list.length > 0)
    const liabilities = balances.filter(a => a.type === 'liability' && a.balance !== 0)
    const assetTotal = balances.filter(a => a.type === 'asset').reduce((s, a) => s + a.balance, 0)
    const liabilityTotal = balances.filter(a => a.type === 'liability').reduce((s, a) => s + a.balance, 0)

    return { trend, current, categories, large, groupedAssets, liabilities, assetTotal, liabilityTotal, netAssets: assetTotal - liabilityTotal }
  }, [accounts, entries, month])

  const maxTrend = Math.max(1, ...report.trend.flatMap(t => [t.income, t.expense]))
  const maxCategory = Math.max(1, ...report.categories.map(c => c.total))
  const [year, mon] = month.split('-')
  const title = `${year}年${Number(mon)}月`

  const cardStyle = { backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }
  const sectionTitle = 'text-base font-bold mb-3'

  return (
    <Page>
      <Header
        title="月次分析レポート"
        backPath="/dashboard/analytics"
        right={
          <button onClick={() => window.print()} className="no-print text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
            style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}>
            <Printer size={12} />印刷/PDF
          </button>
        }
      />
      <main className="px-4 py-4 max-w-3xl mx-auto flex flex-col gap-4">
        <div className="no-print flex items-center gap-2">
          <button onClick={() => setMonth(shiftMonth(month, -1))} className="border rounded-lg px-3 py-2 text-sm" style={cardStyle}>← 前月</button>
          <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm flex-1 min-w-0" style={cardStyle} />
          <button onClick={() => setMonth(shiftMonth(month, 1))} className="border rounded-lg px-3 py-2 text-sm" style={cardStyle}>翌月 →</button>
        </div>
        <p className="print-only print-period">{title}分（月末時点の資産・負債を含む）</p>

        {loading ? (
          <p className="text-sm text-center py-10" style={{ color: 'var(--text3)' }}>読み込み中…</p>
        ) : (
          <>
            <section className="rounded-2xl border p-4" style={cardStyle}>
              <h2 className={sectionTitle}>{title}の収支</h2>
              <div className="grid grid-cols-3 gap-2 text-center">
                {[
                  { label: '収入', value: yen(report.current.income) },
                  { label: '支出', value: yen(report.current.expense) },
                  { label: '収支', value: signedYen(report.current.balance) },
                ].map(c => (
                  <div key={c.label} className="rounded-xl border px-2 py-3" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                    <p className="text-xs mb-1" style={{ color: 'var(--text3)' }}>{c.label}</p>
                    <p className="font-bold tabular-nums break-all">{c.value}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-2xl border p-4" style={cardStyle}>
              <h2 className={sectionTitle}>直近6か月の収入・支出・収支</h2>
              <svg viewBox="0 0 640 300" className="w-full" role="img" aria-label="直近6か月の収入と支出の棒グラフ">
                {report.trend.map((t, i) => {
                  const x = 40 + i * 100
                  const ih = (t.income / maxTrend) * 190
                  const eh = (t.expense / maxTrend) * 190
                  return (
                    <g key={t.month}>
                      <rect x={x} y={230 - ih} width="34" height={ih} fill="#7fa68b" />
                      <rect x={x + 38} y={230 - eh} width="34" height={eh} fill="#d99a82" />
                      <text x={x + 17} y={222 - ih} textAnchor="middle" fontSize="11" fill="var(--text2)">{Math.round(t.income / 10000)}</text>
                      <text x={x + 55} y={222 - eh} textAnchor="middle" fontSize="11" fill="var(--text2)">{Math.round(t.expense / 10000)}</text>
                      <text x={x + 36} y="252" textAnchor="middle" fontSize="12" fill="var(--text2)">{Number(t.month.slice(5))}月</text>
                      <text x={x + 36} y="272" textAnchor="middle" fontSize="11" fontWeight="bold" fill={t.balance >= 0 ? '#4d7c5f' : '#c46a5a'}>
                        {t.balance >= 0 ? '+' : ''}{Math.round(t.balance / 10000)}万
                      </text>
                    </g>
                  )
                })}
                <line x1="24" y1="230" x2="624" y2="230" stroke="var(--border)" />
              </svg>
              <p className="text-xs" style={{ color: 'var(--text3)' }}>緑：収入　橙：支出（単位：万円）／下段は収支</p>
              <table className="w-full text-sm mt-3">
                <thead><tr><th className="text-left py-1">月</th><th className="text-right py-1">収入</th><th className="text-right py-1">支出</th><th className="text-right py-1">収支</th></tr></thead>
                <tbody>
                  {report.trend.map(t => (
                    <tr key={t.month} className="border-t" style={{ borderColor: 'var(--border)' }}>
                      <td className="py-1.5">{t.month.replace('-', '年')}月</td>
                      <td className="py-1.5 text-right tabular-nums">{yen(t.income)}</td>
                      <td className="py-1.5 text-right tabular-nums">{yen(t.expense)}</td>
                      <td className="py-1.5 text-right tabular-nums font-semibold">{signedYen(t.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="rounded-2xl border p-4" style={cardStyle}>
              <h2 className={sectionTitle}>カテゴリ別支出</h2>
              {report.categories.length === 0 ? (
                <p className="text-sm" style={{ color: 'var(--text3)' }}>この月の支出はありません。</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {report.categories.map(c => (
                    <div key={c.name}>
                      <div className="flex justify-between gap-2 text-sm">
                        <span className="truncate">{c.name}</span>
                        <span className="tabular-nums shrink-0">
                          {yen(c.total)}
                          {report.current.expense > 0 && <span style={{ color: 'var(--text3)' }}>（{((c.total / report.current.expense) * 100).toFixed(1)}%）</span>}
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full mt-1" style={{ backgroundColor: 'var(--bg3)' }}>
                        <div className="h-2.5 rounded-full" style={{ width: `${Math.max(1, (c.total / maxCategory) * 100)}%`, backgroundColor: 'var(--accent)' }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <table className="w-full text-sm mt-4">
                <thead><tr><th className="text-left py-1">カテゴリ</th><th className="text-right py-1">金額</th><th className="text-right py-1">割合</th><th className="text-right py-1">前月比</th></tr></thead>
                <tbody>
                  {report.categories.map(c => (
                    <tr key={c.name} className="border-t" style={{ borderColor: 'var(--border)' }}>
                      <td className="py-1.5">{c.name}</td>
                      <td className="py-1.5 text-right tabular-nums">{yen(c.total)}</td>
                      <td className="py-1.5 text-right tabular-nums">{report.current.expense > 0 ? `${((c.total / report.current.expense) * 100).toFixed(1)}%` : '-'}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.prev !== 0 ? signedYen(c.total - c.prev) : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="rounded-2xl border p-4" style={cardStyle}>
              <h2 className={sectionTitle}>大きな支出（20,000円以上）</h2>
              {report.large.length === 0 ? (
                <p className="text-sm" style={{ color: 'var(--text3)' }}>20,000円以上の支出はありません。</p>
              ) : (
                <table className="w-full text-sm">
                  <thead><tr><th className="text-left py-1">日付</th><th className="text-left py-1">摘要</th><th className="text-left py-1">科目</th><th className="text-right py-1">金額</th><th className="text-left py-1">メモ</th></tr></thead>
                  <tbody>
                    {report.large.map((r, i) => (
                      <tr key={`${r.date}-${r.description}-${i}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
                        <td className="py-1.5 whitespace-nowrap">{r.date.slice(5).replace('-', '/')}</td>
                        <td className="py-1.5">{r.description}</td>
                        <td className="py-1.5">{r.account}</td>
                        <td className="py-1.5 text-right tabular-nums font-semibold">{yen(r.amount)}</td>
                        <td className="py-1.5">{r.memo}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-2xl border p-4" style={cardStyle}>
              <h2 className={sectionTitle}>{title}末時点のBS要約</h2>
              {report.groupedAssets.map(g => (
                <div key={g.label} className="mb-3">
                  <div className="flex justify-between text-sm font-bold">
                    <span>{g.label}</span><span className="tabular-nums">{yen(g.subtotal)}</span>
                  </div>
                  {g.list.map(a => (
                    <div key={a.id} className="flex justify-between text-sm pl-3 py-0.5" style={{ color: 'var(--text2)' }}>
                      <span>{a.name}</span><span className="tabular-nums">{yen(a.balance)}</span>
                    </div>
                  ))}
                </div>
              ))}
              <div className="border-t pt-2 flex flex-col gap-1 text-sm" style={{ borderColor: 'var(--border)' }}>
                <div className="flex justify-between font-bold"><span>資産合計</span><span className="tabular-nums">{yen(report.assetTotal)}</span></div>
                {report.liabilities.map(a => (
                  <div key={a.id} className="flex justify-between pl-3" style={{ color: 'var(--text2)' }}>
                    <span>{a.name}</span><span className="tabular-nums">{yen(a.balance)}</span>
                  </div>
                ))}
                <div className="flex justify-between font-bold"><span>負債合計</span><span className="tabular-nums">{yen(report.liabilityTotal)}</span></div>
                <div className="flex justify-between font-bold text-base"><span>純資産</span><span className="tabular-nums">{yen(report.netAssets)}</span></div>
              </div>
            </section>
          </>
        )}
      </main>
    </Page>
  )
}
