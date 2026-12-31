'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { useHousehold } from '@/lib/household'
import { notifyDataChanged } from '@/lib/events'
import { Pin, ScanText, AlertTriangle, Camera } from 'lucide-react'

type Account = { id: string; name: string; type: string }
type PaymentMethod = { id: string; name: string; kind: string; account_id: string }

export default function NewTransactionPage() {
  return <Suspense><NewTransactionForm /></Suspense>
}

function NewTransactionForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const editId = searchParams.get('edit')
  // 取引詳細から編集に来たときの「どこから来たか」を保存後も引き継ぎ、前画面に正しく戻れるようにする
  const fromParam = searchParams.get('from')
  const cardParam = searchParams.get('card')
  const fromQuery = fromParam ? `?from=${fromParam}${cardParam ? `&card=${cardParam}` : ''}` : ''
  const [type, setType] = useState<'expense' | 'income' | 'transfer'>(() => {
    const t = searchParams.get('type')
    return (t === 'income' || t === 'transfer') ? t : 'expense'
  })
  const [date, setDate] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [amount, setAmount] = useState(searchParams.get('amount') ?? '')
  const [description, setDescription] = useState(searchParams.get('desc') ?? '')
  const [memo, setMemo] = useState(searchParams.get('memo') ?? '')
  const [accountId, setAccountId] = useState('')
  const [toAccountId, setToAccountId] = useState('') // 振替先
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([])
  // よく使う順に並べるための直近の使用回数（科目ID／支払方法IDごと）
  const [accountUsage, setAccountUsage] = useState<Record<string, number>>({})
  // 支出・収入それぞれで前回使った支払方法（初期選択用）
  const [defaultPaymentIds, setDefaultPaymentIds] = useState<{ expense: string; income: string }>({ expense: '', income: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [ocrLoading, setOcrLoading] = useState(false)
  const [ocrResult, setOcrResult] = useState<string | null>(null)
  const { householdId } = useHousehold()
  // 繰越残高のような、相手科目のない単発の資産・負債エントリを編集する場合はこちらを使う
  const [openingEntry, setOpeningEntry] = useState<{ id: string; accountId: string; accountName: string; isLiability: boolean } | null>(null)

  const parseReceiptText = (text: string) => {
    // 合計金額を探す
    const totalPatterns = [
      /合[　 ]*計[^\d]*(\d[\d,，]+)/,
      /お[　 ]*会[　 ]*計[^\d]*(\d[\d,，]+)/,
      /税[　 ]*込[^\d]*(\d[\d,，]+)/,
      /小[　 ]*計[^\d]*(\d[\d,，]+)/,
      /[¥￥](\d[\d,，]+)/,
    ]
    let parsedAmount = ''
    for (const p of totalPatterns) {
      const m = text.match(p)
      if (m) { parsedAmount = m[1].replace(/[,，]/g, ''); break }
    }
    // fallback: 最大の数字
    if (!parsedAmount) {
      const nums = [...text.matchAll(/(\d{3,})/g)].map(m => parseInt(m[1]))
      if (nums.length) parsedAmount = String(Math.max(...nums))
    }

    // 日付
    const dateM = text.match(/(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/)
    let parsedDate = ''
    if (dateM) parsedDate = `${dateM[1]}-${dateM[2].padStart(2,'0')}-${dateM[3].padStart(2,'0')}`

    // お店名（最初の意味ある行）
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 1 && !/^\d/.test(l))
    const parsedStore = lines[0] ?? ''

    return { parsedAmount, parsedDate, parsedStore }
  }

  const suggestCategory = async (desc: string) => {
    if (!desc.trim()) return
    const { data } = await supabase
      .from('transactions')
      .select('journal_entries(account_id, accounts(name, type))')
      .ilike('description', `%${desc}%`)
      .order('created_at', { ascending: false })
      .limit(20)
    if (!data) return
    const counts: Record<string, number> = {}
    data.forEach((txn: any) => {
      txn.journal_entries?.forEach((e: any) => {
        if (e.accounts?.type === 'expense') counts[e.account_id] = (counts[e.account_id] ?? 0) + 1
      })
    })
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
    if (top) setAccountId(top[0])
  }

  const runOCR = async () => {
    if (!receiptFile) return
    setOcrLoading(true)
    setOcrResult(null)
    try {
      const { createWorker } = await import('tesseract.js')
      const worker = await createWorker('jpn+eng')
      const { data: { text } } = await worker.recognize(receiptFile)
      await worker.terminate()
      setOcrResult(text)
      const { parsedAmount, parsedDate, parsedStore } = parseReceiptText(text)
      if (parsedAmount) setAmount(parsedAmount)
      if (parsedDate) setDate(parsedDate)
      if (parsedStore) { setDescription(parsedStore); suggestCategory(parsedStore) }
    } catch {
      setOcrResult('読み取りに失敗しました')
    }
    setOcrLoading(false)
  }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!session) { router.push('/login'); return }
      const { pms } = await fetchMasters()
      if (editId) await loadEditData(editId, pms)
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, householdId])

  const fetchSuggestions = async (q: string) => {
    if (!q.trim()) { setSuggestions([]); return }
    const { data } = await supabase
      .from('transactions')
      .select('description')
      .ilike('description', `%${q}%`)
      .not('description', 'is', null)
      .neq('description', '')
      .order('created_at', { ascending: false })
      .limit(30)
    if (data) {
      const unique = [...new Set(data.map((d: any) => d.description as string))].slice(0, 6)
      setSuggestions(unique)
    }
  }

  const fetchMasters = async () => {
    if (!householdId) return { accs: [], pms: [] as PaymentMethod[] }
    const { data: accs } = await supabase.from('accounts').select('*').eq('household_id', householdId).order('display_order')
    if (accs) setAccounts(accs)
    const { data: pms } = await supabase.from('payment_methods').select('*').eq('household_id', householdId).order('created_at')
    let sortedPms: PaymentMethod[] = []
    if (pms) {
      // 直近の取引から科目・支払方法の使用回数と、前回使った支払方法を調べる
      const { data: recentTxns } = await supabase
        .from('transactions')
        .select('created_at, journal_entries(account_id, debit_amount, credit_amount, accounts(type))')
        .eq('household_id', householdId)
        .order('created_at', { ascending: false })
        .limit(500)
      const accCounts: Record<string, number> = {}
      const pmCountsByAccount: Record<string, number> = {}
      const latestPaymentAccount: { expense: string; income: string } = { expense: '', income: '' }
      for (const txn of recentTxns ?? []) {
        const entries: any[] = (txn as any).journal_entries ?? []
        const hasExpense = entries.some(e => e.accounts?.type === 'expense' && e.debit_amount !== 0)
        const hasIncome = entries.some(e => e.accounts?.type === 'income' && e.credit_amount > 0)
        for (const e of entries) {
          const t = e.accounts?.type
          if ((t === 'expense' && e.debit_amount !== 0) || (t === 'income' && e.credit_amount > 0)) {
            accCounts[e.account_id] = (accCounts[e.account_id] ?? 0) + 1
          }
          if (t === 'asset' || t === 'liability') {
            pmCountsByAccount[e.account_id] = (pmCountsByAccount[e.account_id] ?? 0) + 1
            if (hasExpense && e.credit_amount > 0 && !latestPaymentAccount.expense) latestPaymentAccount.expense = e.account_id
            if (hasIncome && e.debit_amount > 0 && !latestPaymentAccount.income) latestPaymentAccount.income = e.account_id
          }
        }
      }
      setAccountUsage(accCounts)
      const kindOrder: Record<string, number> = { cash: 0, bank: 1, debit: 2, credit_card: 3, e_money: 4, other: 5 }
      sortedPms = [...pms].sort((a, b) =>
        (pmCountsByAccount[b.account_id] ?? 0) - (pmCountsByAccount[a.account_id] ?? 0)
        || (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9))
      setPaymentMethods(sortedPms)
      // 前回の支払方法（この端末で最後に登録したもの、無ければ直近の取引のもの）を初期選択にする
      const resolveDefault = (t: 'expense' | 'income') => {
        const saved = localStorage.getItem(`last_payment_method_id_${t}`)
        if (saved && sortedPms.some(pm => pm.id === saved)) return saved
        return sortedPms.find(pm => pm.account_id === latestPaymentAccount[t])?.id ?? ''
      }
      const defaults = { expense: resolveDefault('expense'), income: resolveDefault('income') }
      setDefaultPaymentIds(defaults)
      if (!editId && (type === 'expense' || type === 'income')) setPaymentMethodId(defaults[type])
    }
    return { accs: accs ?? [], pms: sortedPms }
  }

  // 編集時：既存の取引を読み込んでフォームに反映（レシート入力でない単純な取引の編集用）
  const loadEditData = async (txnId: string, pms: PaymentMethod[]) => {
    const { data } = await supabase
      .from('transactions')
      .select('date, description, memo, journal_entries(id, account_id, debit_amount, credit_amount, accounts(type, name))')
      .eq('id', txnId).single()
    if (!data) return
    setDate(data.date)
    setDescription(data.description ?? '')
    setMemo(data.memo ?? '')

    const entries: any[] = data.journal_entries ?? []
    const isPayment = (e: any) => e.accounts?.type === 'asset' || e.accounts?.type === 'liability'
    const exp = entries.find(e => e.accounts?.type === 'expense' && e.debit_amount > 0)
    const inc = entries.find(e => e.accounts?.type === 'income' && e.credit_amount > 0)

    if (exp) {
      setType('expense')
      setAccountId(exp.account_id)
      setAmount(String(exp.debit_amount))
      const pmEntry = entries.find(e => isPayment(e) && e.credit_amount > 0)
      const pm = pmEntry ? pms.find(p => p.account_id === pmEntry.account_id) : null
      if (pm) setPaymentMethodId(pm.id)
    } else if (inc) {
      setType('income')
      setAccountId(inc.account_id)
      setAmount(String(inc.credit_amount))
      const pmEntry = entries.find(e => isPayment(e) && e.debit_amount > 0)
      const pm = pmEntry ? pms.find(p => p.account_id === pmEntry.account_id) : null
      if (pm) setPaymentMethodId(pm.id)
    } else {
      const debit = entries.find(e => isPayment(e) && e.debit_amount > 0)
      const credit = entries.find(e => isPayment(e) && e.credit_amount > 0)
      if (debit && credit) {
        setType('transfer')
        setToAccountId(debit.account_id)
        setAccountId(credit.account_id)
        setAmount(String(debit.debit_amount))
      } else if (entries.length === 1 && isPayment(entries[0])) {
        // 繰越残高のような相手科目のない単発エントリ（資産=借方のみ／負債=貸方のみ）
        const e = entries[0]
        const isLiability = e.accounts?.type === 'liability'
        setOpeningEntry({ id: e.id, accountId: e.account_id, accountName: e.accounts?.name ?? '', isLiability })
        setAmount(String(isLiability ? e.credit_amount : e.debit_amount))
      }
    }
  }

  const pinnedIds: string[] = JSON.parse(localStorage.getItem('pinned_accounts') ?? '[]')
  // ピン留めを先頭に、それ以外はよく使う順（同数なら表示順のまま）
  const byUsage = (a: Account, b: Account) => (accountUsage[b.id] ?? 0) - (accountUsage[a.id] ?? 0)
  const filteredAccounts = [
    ...accounts.filter(a => a.type === type && pinnedIds.includes(a.id)).sort(byUsage),
    ...accounts.filter(a => a.type === type && !pinnedIds.includes(a.id)).sort(byUsage),
  ]
  // クレカ引き落としのような負債への振替も選べるよう資産・負債の両方を対象にする
  const assetAccounts = accounts.filter(a => a.type === 'asset' || a.type === 'liability').sort(byUsage)

  const handleSubmitOpeningEntry = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!openingEntry || !editId) return
    if (!amount) { setError('金額を入力してください'); return }
    setLoading(true); setError('')
    const { error: txnError } = await supabase.from('transactions').update({ date, description, memo }).eq('id', editId)
    if (txnError) { console.error(txnError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
    const { error: entryError } = await supabase.from('journal_entries').update({
      debit_amount: openingEntry.isLiability ? 0 : Number(amount),
      credit_amount: openingEntry.isLiability ? Number(amount) : 0,
    }).eq('id', openingEntry.id)
    if (entryError) { console.error(entryError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
    notifyDataChanged()
    router.push(`/dashboard/transactions/${editId}${fromQuery}`)
    setLoading(false)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    if (openingEntry) { await handleSubmitOpeningEntry(e); return }
    e.preventDefault()
    if (type === 'transfer') {
      if (!accountId) { setError('振替元を選択してください'); return }
      if (!toAccountId) { setError('振替先を選択してください'); return }
      if (accountId === toAccountId) { setError('振替元と振替先が同じです'); return }
    } else {
      if (!accountId) { setError('カテゴリを選択してください'); return }
      if (type === 'expense' && !paymentMethodId) { setError('支払い方法を選択してください'); return }
      if (type === 'income' && !paymentMethodId) { setError('入金先を選択してください'); return }
    }
    setLoading(true); setError('')

    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setError('ログイン状態を確認できませんでした。ページを読み直してから、もう一度お試しください。'); setLoading(false); return }

    const desc = description || (type === 'transfer' ? '振替' : '')

    let txnId: string
    if (editId) {
      const { error: updateError } = await supabase.from('transactions').update({ date, description: desc, memo }).eq('id', editId)
      if (updateError) { console.error(updateError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      await supabase.from('journal_entries').delete().eq('transaction_id', editId)
      txnId = editId
    } else {
      const { data: txn, error: txnError } = await supabase
        .from('transactions').insert({ date, description: desc, memo, created_by: session.user.id, household_id: householdId }).select().single()
      if (txnError || !txn) { console.error(txnError); setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      txnId = txn.id
    }

    const entries = []
    if (type === 'transfer') {
      // 振替: 振替先(資産) DR / 振替元(資産) CR
      entries.push(
        { transaction_id: txnId, account_id: toAccountId, debit_amount: Number(amount), credit_amount: 0, tax_rate: 0, tax_included: true },
        { transaction_id: txnId, account_id: accountId, debit_amount: 0, credit_amount: Number(amount), tax_rate: 0, tax_included: true },
      )
    } else if (type === 'expense') {
      const pm = paymentMethods.find(p => p.id === paymentMethodId)
      entries.push(
        { transaction_id: txnId, account_id: accountId, debit_amount: Number(amount), credit_amount: 0, tax_rate: 0, tax_included: true },
        { transaction_id: txnId, account_id: pm!.account_id, debit_amount: 0, credit_amount: Number(amount), tax_rate: 0, tax_included: true }
      )
    } else {
      const pm = paymentMethods.find(p => p.id === paymentMethodId)
      entries.push(
        { transaction_id: txnId, account_id: pm!.account_id, debit_amount: Number(amount), credit_amount: 0, tax_rate: 0, tax_included: true },
        { transaction_id: txnId, account_id: accountId, debit_amount: 0, credit_amount: Number(amount), tax_rate: 0, tax_included: true }
      )
    }
    const { error: entriesError } = await supabase.from('journal_entries').insert(entries)
    if (entriesError) { console.error(entriesError); setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }

    if (receiptFile) {
      const ext = receiptFile.name.split('.').pop()
      const path = `${session.user.id}/${txnId}.${ext}`
      const { data: uploaded } = await supabase.storage.from('receipts').upload(path, receiptFile)
      if (uploaded) {
        const { data: { publicUrl } } = supabase.storage.from('receipts').getPublicUrl(path)
        await supabase.from('transactions').update({ receipt_url: publicUrl }).eq('id', txnId)
      }
    }

    if (type === 'expense' || type === 'income') {
      localStorage.setItem(`last_payment_method_id_${type}`, paymentMethodId)
    }
    notifyDataChanged()
    router.push(editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard/transactions')
    setLoading(false)
  }

  // 繰越残高のような単発エントリの編集は専用の簡易フォームを出す（カテゴリ選択などは不要なため）
  if (openingEntry) {
    return (
      <Page>
        <Header title="繰越残高を編集" backPath={editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard'} />
        <main className="max-w-lg mx-auto p-4">
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>科目</label>
                <p className="text-sm" style={{ color: 'var(--text)' }}>{openingEntry.accountName}（{openingEntry.isLiability ? '負債' : '資産'}）</p>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>日付<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                <input type="date" value={date} onChange={e => setDate(e.target.value)} required
                  className="w-full min-w-0 rounded-xl border px-3 py-3 text-sm outline-none"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)', boxSizing: 'border-box', maxWidth: '100%', WebkitAppearance: 'none', appearance: 'none' }} />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>金額<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                <div className="flex items-center gap-2 rounded-xl border px-4 py-3"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--text3)' }}>¥</span>
                  <input type="text" inputMode="numeric" value={amount ? Number(amount).toLocaleString() : ''} onChange={e => setAmount(e.target.value.replace(/[^0-9]/g, ''))}
                    className="flex-1 bg-transparent outline-none text-sm" style={{ color: 'var(--text)' }} placeholder="0" required />
                </div>
              </div>
            </div>
            {error && <p className="text-sm text-center" style={{ color: '#f87171' }}>{error}</p>}
            <div className="sticky-save-bar">
              <button type="submit" disabled={loading}
                className="w-full text-white rounded-2xl py-4 text-sm font-bold disabled:opacity-50 active:scale-[0.99] transition"
                style={{ backgroundColor: 'var(--accent)' }}>
                {loading ? '保存中...' : '変更を保存する'}
              </button>
            </div>
          </form>
        </main>
      </Page>
    )
  }

  return (
    <Page>
      <Header title={editId ? '取引を編集' : '1件だけ入力'} backPath={editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard'} />
      <main className="max-w-lg mx-auto p-4">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">

          {/* 収支切り替え */}
          <div className="flex rounded-2xl p-1 border" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            {(['expense', 'income', 'transfer'] as const).map(t => (
              <button key={t} type="button" onClick={() => { setType(t); setAccountId(''); setToAccountId(''); setPaymentMethodId(t === 'transfer' ? '' : defaultPaymentIds[t]) }}
                className="flex-1 min-h-[48px] py-3 text-sm font-bold rounded-xl transition-colors"
                style={{ backgroundColor: type === t ? 'var(--accent)' : 'transparent', color: type === t ? '#fff' : 'var(--text3)' }}>
                {t === 'expense' ? '支出' : t === 'income' ? '収入' : '振替'}
              </button>
            ))}
          </div>

          <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>日付<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
              <input type="date" value={date} onChange={e => setDate(e.target.value)} required
                className="w-full min-w-0 rounded-xl border px-3 py-3 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)', boxSizing: 'border-box', maxWidth: '100%', WebkitAppearance: 'none', appearance: 'none' }} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>金額<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
              <div className="flex items-center gap-2 rounded-xl border px-4 py-3"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)' }}>
                <span style={{ color: 'var(--text3)' }}>¥</span>
                <input type="text" inputMode="numeric" value={amount ? Number(amount).toLocaleString() : ''} onChange={e => setAmount(e.target.value.replace(/[^0-9]/g, ''))}
                  className="flex-1 bg-transparent outline-none text-sm" style={{ color: 'var(--text)' }} placeholder="0" required />
              </div>
            </div>
            <div className="relative">
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>
                {type === 'expense' ? 'お店' : type === 'income' ? '収入元' : '摘要'}<span className="ml-1 text-[10px]" style={{ color: 'var(--text3)' }}>任意</span>
              </label>
              <input type="text" inputMode="text" lang="ja" value={description}
                onChange={e => { setDescription(e.target.value); fetchSuggestions(e.target.value); setShowSuggestions(true); suggestCategory(e.target.value) }}
                onFocus={() => { if (description) { fetchSuggestions(description); setShowSuggestions(true) } }}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                placeholder={type === 'expense' ? '例: イオン、コンビニ' : type === 'income' ? '例: 会社名、副業先' : '例: ATM引き出し'}
                className="w-full rounded-xl border px-4 py-3 text-sm outline-none placeholder:opacity-40"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 rounded-xl border shadow-lg z-10 overflow-hidden"
                  style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                  {suggestions.map(s => (
                    <button key={s} type="button"
                      onMouseDown={() => { setDescription(s); setSuggestions([]); setShowSuggestions(false); suggestCategory(s) }}
                      className="w-full text-left px-4 min-h-[48px] py-3 text-sm border-b last:border-b-0 active:opacity-70"
                      style={{ color: 'var(--text)', borderColor: 'var(--border)' }}>
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>
                {type === 'expense' ? '内容' : type === 'income' ? '内容' : 'メモ'}<span className="ml-1 text-[10px]" style={{ color: 'var(--text3)' }}>任意</span>
              </label>
              <input type="text" inputMode="text" lang="ja" value={memo} onChange={e => setMemo(e.target.value)}
                placeholder={type === 'expense' ? '例: 食料品、日用品' : type === 'income' ? '例: 給料、ボーナス' : ''}
                className="w-full rounded-xl border px-4 py-3 text-sm outline-none placeholder:opacity-40"
                style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
            </div>
          </div>

          {/* 振替の場合 */}
          {type === 'transfer' ? (
            <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <div>
                <label className="block text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>振替元（出る口座）<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                <div className="grid grid-cols-2 gap-2">
                  {assetAccounts.map(acc => (
                    <button key={acc.id} type="button" onClick={() => setAccountId(acc.id)}
                      className="min-h-[44px] py-2.5 px-3.5 rounded-xl text-[13px] font-medium border transition-colors"
                      style={{
                        backgroundColor: accountId === acc.id ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: accountId === acc.id ? 'var(--accent)' : 'var(--border)',
                        color: accountId === acc.id ? '#fff' : 'var(--text)',
                      }}>
                      {acc.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>振替先（入る口座）<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                <div className="grid grid-cols-2 gap-2">
                  {assetAccounts.map(acc => (
                    <button key={acc.id} type="button" onClick={() => setToAccountId(acc.id)}
                      className="min-h-[44px] py-2.5 px-3.5 rounded-xl text-[13px] font-medium border transition-colors"
                      style={{
                        backgroundColor: toAccountId === acc.id ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: toAccountId === acc.id ? 'var(--accent)' : 'var(--border)',
                        color: toAccountId === acc.id ? '#fff' : 'var(--text)',
                        opacity: acc.id === accountId ? 0.3 : 1,
                      }}>
                      {acc.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text3)' }}>メモ</label>
                <textarea value={memo} onChange={e => setMemo(e.target.value)} placeholder="メモ（任意）" rows={2}
                  className="w-full rounded-xl border px-4 py-3 text-sm outline-none placeholder:opacity-40"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <div>
                <label className="block text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>カテゴリ<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                {filteredAccounts.length === 0 ? (
                  <p className="text-sm" style={{ color: 'var(--text3)' }}>設定からカテゴリを追加してください</p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {filteredAccounts.map(acc => (
                      <button key={acc.id} type="button" onClick={() => setAccountId(acc.id)}
                        className="min-h-[44px] py-2.5 px-3.5 rounded-xl text-[13px] font-medium border transition-colors"
                        style={{
                          backgroundColor: accountId === acc.id ? 'var(--accent)' : 'var(--bg3)',
                          borderColor: accountId === acc.id ? 'var(--accent)' : pinnedIds.includes(acc.id) ? 'var(--text2)' : 'var(--border)',
                          color: accountId === acc.id ? '#fff' : 'var(--text)',
                        }}>
                        {pinnedIds.includes(acc.id) && <Pin size={11} className="inline mr-1" style={{ verticalAlign: '-1px' }} />}{acc.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {(type === 'expense' || type === 'income') && (
                <div>
                  <label className="block text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>{type === 'expense' ? '支払い方法' : '入金先'}<span className="ml-1 text-[10px] font-bold" style={{ color: '#f87171' }}>必須</span></label>
                  <div className="grid grid-cols-2 gap-2">
                    {paymentMethods.filter(pm => type === 'income' ? pm.kind !== 'credit_card' : true).map(pm => (
                      <button key={pm.id} type="button" onClick={() => setPaymentMethodId(pm.id)}
                        className="min-h-[44px] py-2.5 px-3.5 rounded-xl text-[13px] font-medium border transition-colors"
                        style={{
                          backgroundColor: paymentMethodId === pm.id ? 'var(--accent)' : 'var(--bg3)',
                          borderColor: paymentMethodId === pm.id ? 'var(--accent)' : 'var(--border)',
                          color: paymentMethodId === pm.id ? '#fff' : 'var(--text)',
                        }}>
                        {pm.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* レシート添付（振替以外） */}
          {type !== 'transfer' && (
            <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <label className="block text-xs font-medium mb-2" style={{ color: 'var(--text3)' }}>レシート添付（任意）</label>
              {receiptPreview ? (
                <div className="flex flex-col gap-3">
                  <div className="relative">
                    <img src={receiptPreview} alt="レシート" className="w-full rounded-xl object-cover max-h-48" />
                    <button type="button" aria-label="写真を削除" title="写真を削除" onClick={() => { setReceiptFile(null); setReceiptPreview(null); setOcrResult(null) }}
                      className="absolute top-2 right-2 bg-black bg-opacity-50 text-white rounded-full w-7 h-7 flex items-center justify-center text-xs">✕</button>
                  </div>
                  <button type="button" onClick={runOCR} disabled={ocrLoading}
                    className="w-full rounded-xl py-2.5 text-sm font-medium border disabled:opacity-50 flex items-center justify-center gap-1.5"
                    style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--accent)', color: 'var(--accent)' }}>
                    <ScanText size={15} />{ocrLoading ? '読み取り中...' : 'OCRで自動入力'}
                  </button>
                  <p className="text-[11px]" style={{ color: 'var(--text3)' }}>OCRで自動入力すると、金額・日付・お店は読み取り結果に置き換わります（見つかった分だけ）。</p>
                  {ocrResult && (
                    <p className="text-xs px-1 flex items-center gap-1" style={{ color: 'var(--text3)' }}>
                      {ocrResult === '読み取りに失敗しました' ? <AlertTriangle size={12} /> : null}
                      {ocrResult === '読み取りに失敗しました' ? '読み取りに失敗しました' : '✓ 読み取り完了。内容を確認してください。'}
                    </p>
                  )}
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed py-6 cursor-pointer transition-opacity active:opacity-70"
                  style={{ borderColor: 'var(--border)' }}>
                  <Camera size={26} style={{ color: 'var(--text3)' }} />
                  <span className="text-xs" style={{ color: 'var(--text3)' }}>タップして写真を選択</span>
                  <input type="file" accept="image/*" className="hidden"
                    onChange={e => {
                      const file = e.target.files?.[0]
                      if (file) { setReceiptFile(file); setReceiptPreview(URL.createObjectURL(file)) }
                    }} />
                </label>
              )}
            </div>
          )}

          {error && <p className="text-sm text-center" style={{ color: '#f87171' }}>{error}</p>}

          <div className="sticky-save-bar">
            <button type="submit" disabled={loading}
              className="w-full text-white rounded-2xl py-4 text-sm font-bold disabled:opacity-50 active:scale-[0.99] transition"
              style={{ backgroundColor: 'var(--accent)' }}>
              {loading ? '保存中...' : editId ? '変更を保存する' : '登録する'}
            </button>
          </div>
        </form>
      </main>
    </Page>
  )
}
