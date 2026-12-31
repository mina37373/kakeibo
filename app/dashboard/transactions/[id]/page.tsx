'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { Copy, Pencil } from 'lucide-react'
import { notifyDataChanged } from '@/lib/events'
import { buildBackContextQuery, goBackOrReplace, previousPathname, resetNavigationTo } from '@/lib/navigation'

type Entry = { id: string; debit_amount: number; credit_amount: number; memo?: string | null; tax_included?: boolean | null; accounts: { name: string; type: string } }
type Transaction = {
  id: string; date: string; description: string; memo: string
  receipt_url: string | null; created_at: string; journal_entries: Entry[]
}

export default function TransactionDetailPage() {
  return <Suspense><TransactionDetailContent /></Suspense>
}

function TransactionDetailContent() {
  const router = useRouter()
  const { id } = useParams()
  const searchParams = useSearchParams()
  const from = searchParams.get('from')
  const cardParam = searchParams.get('card')
  // アプリ内の前の画面がある場合はそちらへ戻る（Header側）。backPathは
  // 直接このURLを開いた場合などのフォールバックで、来た画面の状態も復元する
  const analyticsParams = new URLSearchParams()
  for (const name of ['month', 'tab', 'detail']) {
    const value = searchParams.get(name)
    if (value) analyticsParams.set(name, value)
  }
  const ledgerParams = new URLSearchParams()
  for (const name of ['account', 'start', 'end']) {
    const value = searchParams.get(name)
    if (value) ledgerParams.set(name, value)
  }
  const backPath = from === 'pl' ? '/dashboard/pl'
    : from === 'analytics' ? `/dashboard/analytics${analyticsParams.toString() ? `?${analyticsParams.toString()}` : ''}`
    : from === 'ledger' ? `/dashboard/ledger${ledgerParams.toString() ? `?${ledgerParams.toString()}` : ''}`
    : from === 'balance-sheet' ? '/dashboard/balance-sheet'
    : from === 'investments' ? '/dashboard/investments'
    : from === 'calendar' ? '/dashboard/calendar'
    : from === 'dashboard' ? '/dashboard'
    : from === 'credit-payment' ? `/dashboard/credit-payment${cardParam ? `?card=${cardParam}` : ''}`
    : '/dashboard/transactions'
  // 編集画面・保存後も同じ「どこから来たか」を引き継いで、保存後に前画面へ戻れるようにする
  const contextQuery = buildBackContextQuery(searchParams)
  const fromQuery = contextQuery ? `&${contextQuery}` : ''
  const [txn, setTxn] = useState<Transaction | null>(null)
  const [loading, setLoading] = useState(true)
  const [lightbox, setLightbox] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else fetchTransaction()
    })
  }, [router])

  const fetchTransaction = async () => {
    const { data } = await supabase
      .from('transactions')
      .select(`*, journal_entries(id, debit_amount, credit_amount, memo, tax_included, accounts(name, type))`)
      .eq('id', id).single()
    if (data) setTxn(data)
    setLoading(false)
  }

  const getAmountFromEntries = (entries: Entry[]) => {
    // 収入(給与)は所得税・社会保険料などの控除が費用科目として同じ取引に混ざることがあるため、
    // 費用より先に収入の有無を判定する（収入の判定を後にすると控除だけの「支出」取引に誤分類される）
    const incEntries = entries.filter(e => e.accounts?.type === 'income' && e.credit_amount > 0)
    if (incEntries.length > 0) return { amount: incEntries.reduce((s, e) => s + e.credit_amount, 0), type: 'income' as const }
    const expEntries = entries.filter(e => e.accounts?.type === 'expense' && e.debit_amount !== 0)
    if (expEntries.length > 0) return { amount: expEntries.reduce((s, e) => s + e.debit_amount, 0), type: 'expense' as const }
    const dr = entries.find(e => e.debit_amount > 0)
    if (dr) return { amount: dr.debit_amount, type: 'transfer' as const }
    return { amount: 0, type: 'expense' as const }
  }

  const handleDelete = async () => {
    if (!txn) return
    const { amount, type } = getAmountFromEntries(txn.journal_entries)
    const typeLabel = type === 'income' ? '収入' : type === 'transfer' ? '振替' : '支出'
    if (!confirm(`${txn.date}「${txn.description || '（内容なし）'}」（${typeLabel} ¥${amount.toLocaleString()}）を削除しますか？\n明細${txn.receipt_url ? 'とレシート画像' : ''}も一緒に消え、元に戻すことはできません。`)) return
    const { error } = await supabase.from('transactions').delete().eq('id', id)
    if (error) { alert('削除できませんでした。通信状態を確認して、もう一度お試しください。'); return }
    if (txn.receipt_url) {
      const path = txn.receipt_url.split('/receipts/')[1]
      if (path) await supabase.storage.from('receipts').remove([path])
    }
    notifyDataChanged()
    // 削除後は来た画面へ戻る。pushすると、戻るで削除した明細に戻ってしまうため。
    // 前の画面が編集画面のとき（保存直後など）は、そちらへ戻らず戻り先へ置き換える
    if (previousPathname()?.startsWith('/dashboard/new')) {
      resetNavigationTo(backPath)
      router.replace(backPath)
    } else {
      goBackOrReplace(router, backPath)
    }
  }

  if (loading) return <Page><p className="text-center py-12" style={{ color: 'var(--text3)' }}>読み込み中...</p></Page>
  if (!txn) return <Page><p className="text-center py-12" style={{ color: 'var(--text3)' }}>取引が見つかりません</p></Page>

  const { amount, type } = getAmountFromEntries(txn.journal_entries)
  const amountColor = type === 'income' ? 'var(--accent)' : 'var(--text)'
  const typeLabel = type === 'income' ? '収入' : type === 'transfer' ? '振替' : '支出'

  return (
    <Page>
      <Header title="取引詳細" backPath={backPath} right={
        (() => {
          // レシート入力（税抜き/税込みが明示的に設定されている）かどうかで編集画面を振り分ける
          const isReceipt = txn.journal_entries.some(e => e.accounts?.type === 'expense' && e.debit_amount !== 0 && e.tax_included !== null && e.tax_included !== undefined)
          const editPath = (isReceipt ? `/dashboard/new/receipt?edit=${txn.id}` : `/dashboard/new?edit=${txn.id}`) + fromQuery
          return (
            <button onClick={() => router.push(editPath)}
              className="text-xs border rounded-lg px-3 py-1.5 flex items-center gap-1"
              style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}>
              <Pencil size={12} />編集
            </button>
          )
        })()
      } />

      <main className="max-w-lg mx-auto p-4 flex flex-col gap-4">

        <>
            <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <div className="px-4 py-3 border-b flex items-center justify-between" style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <div className="min-w-0">
                  <p className="text-sm font-bold truncate" style={{ color: 'var(--text)' }}>{txn.description || '（内容なし）'}</p>
                  <p className="text-xs" style={{ color: 'var(--text3)' }}>{txn.date} · {typeLabel}{txn.memo ? ` · ${txn.memo}` : ''}</p>
                </div>
                <p className="text-lg font-bold shrink-0 ml-2" style={{ color: amountColor }}>
                  {type === 'income' ? '+' : type === 'transfer' ? '' : '-'}¥{amount.toLocaleString()}
                </p>
              </div>

              {/* 種別に合わせた見出し（内部的には借方・貸方） */}
              <div className="grid grid-cols-2 border-b" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg2)' }}>
                <div className="px-3 py-1.5 text-xs font-medium" style={{ color: 'var(--text3)' }}>
                  {type === 'expense' ? '支出の科目' : type === 'income' ? '入金先・控除' : '入金先'}
                </div>
                <div className="px-3 py-1.5 text-xs font-medium border-l" style={{ color: 'var(--text3)', borderColor: 'var(--border)' }}>
                  {type === 'expense' ? '支払い方法' : type === 'income' ? '収入の科目' : '出金元'}
                </div>
              </div>
              <div style={{ backgroundColor: 'var(--bg2)' }}>
                {(() => {
                  // 借方：科目ごとにグループ化
                  const debitEntries = txn.journal_entries.filter(e => e.debit_amount !== 0)
                  const creditEntries = txn.journal_entries.filter(e => e.credit_amount !== 0)

                  // 科目名でグループ化
                  const debitGroups: { name: string; total: number; items: Entry[] }[] = []
                  for (const e of debitEntries) {
                    const name = e.accounts?.name ?? ''
                    const g = debitGroups.find(g => g.name === name)
                    if (g) { g.total += e.debit_amount; g.items.push(e) }
                    else debitGroups.push({ name, total: e.debit_amount, items: [e] })
                  }
                  const creditGroups: { name: string; total: number; items: Entry[] }[] = []
                  for (const e of creditEntries) {
                    const name = e.accounts?.name ?? ''
                    const g = creditGroups.find(g => g.name === name)
                    if (g) { g.total += e.credit_amount; g.items.push(e) }
                    else creditGroups.push({ name, total: e.credit_amount, items: [e] })
                  }

                  const rows = Math.max(debitGroups.length, creditGroups.length)
                  return Array.from({ length: rows }).map((_, i) => {
                    const dg = debitGroups[i]
                    const cg = creditGroups[i]
                    return (
                      <div key={i} className="border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                        <div className="grid grid-cols-2">
                          {/* 借方グループ */}
                          <div className="px-3 py-2.5">
                            {dg ? (
                              <div>
                                <div className="flex items-center justify-between gap-1">
                                  <p className="text-xs font-medium" style={{ color: 'var(--text)' }}>{dg.name}</p>
                                  <p className="text-xs" style={{ color: 'var(--text3)' }}>¥{dg.total.toLocaleString()}</p>
                                </div>
                                {dg.items.length === 1 && dg.items[0].memo && (
                                  <p className="text-xs mt-0.5" style={{ color: 'var(--text3)' }}>{dg.items[0].memo}</p>
                                )}
                              </div>
                            ) : null}
                          </div>
                          {/* 貸方グループ */}
                          <div className="px-3 py-2.5 border-l" style={{ borderColor: 'var(--border)' }}>
                            {cg ? (
                              <div className="flex items-center justify-between gap-1">
                                <p className="text-xs font-medium" style={{ color: 'var(--text)' }}>{cg.name}</p>
                                <p className="text-xs" style={{ color: 'var(--text3)' }}>¥{cg.total.toLocaleString()}</p>
                              </div>
                            ) : null}
                          </div>
                        </div>
                        {/* 借方の品目一覧（複数明細のときは常に表示、借方側に収めて中央の区切り線を続ける） */}
                        {dg && dg.items.length > 1 && (
                          <div className="grid grid-cols-2 border-t" style={{ borderColor: 'var(--border)' }}>
                            <div className="px-3 pt-1 pb-2">
                              {dg.items.map((item, j) => (
                                <div key={j} className="flex justify-between items-center py-1">
                                  <p className="text-xs" style={{ color: 'var(--text3)' }}>{item.memo || `明細${j + 1}`}</p>
                                  <p className="text-xs" style={{ color: 'var(--text3)' }}>¥{item.debit_amount.toLocaleString()}</p>
                                </div>
                              ))}
                            </div>
                            <div className="border-l" style={{ borderColor: 'var(--border)' }} />
                          </div>
                        )}
                      </div>
                    )
                  })
                })()}
              </div>

              {/* 登録日時 */}
              <div className="px-4 py-2 border-t" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg3)' }}>
                <p className="text-[10px]" style={{ color: 'var(--text3)' }}>登録日時: {new Date(txn.created_at).toLocaleString('ja-JP')}</p>
              </div>
            </div>

            {txn.receipt_url && (
              <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                <h2 className="text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>レシート</h2>
                <img src={txn.receipt_url} alt="レシート" className="w-full rounded-xl cursor-pointer" onClick={() => setLightbox(true)} />
              </div>
            )}
          </>

        <button onClick={() => {
          const params = new URLSearchParams({
            desc: txn.description ?? '',
            amount: String(amount),
            type: type,
            memo: txn.memo ?? '',
          })
          router.push(`/dashboard/new?${params.toString()}`)
        }}
          className="w-full rounded-2xl py-3 text-sm font-medium border flex items-center justify-center gap-1.5"
          style={{ borderColor: 'var(--border)', color: 'var(--text2)' }}>
          <Copy size={14} />内容・金額・メモを引き継いで登録
        </button>
        <p className="text-xs text-center -mt-2" style={{ color: 'var(--text3)' }}>
          日付は今日になります。科目・支払い方法・明細の内訳・レシートは引き継がれないので、入力画面で選び直してください。
        </p>

        <button onClick={handleDelete}
          className="w-full rounded-2xl py-3 text-sm font-medium border"
          style={{ borderColor: '#ef4444', color: '#ef4444' }}>
          この取引を削除
        </button>
      </main>

      {lightbox && txn.receipt_url && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-90" onClick={() => setLightbox(false)}>
          <img src={txn.receipt_url} alt="レシート" className="max-w-full max-h-full p-4" />
        </div>
      )}
    </Page>
  )
}
