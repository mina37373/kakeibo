'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { CalculatorSheet } from '@/components/CalculatorSheet'
import { useHousehold } from '@/lib/household'
import { notifyDataChanged } from '@/lib/events'
import { Camera, ScanText, AlertTriangle, Copy, Pin } from 'lucide-react'

type Account = { id: string; name: string; type: string; is_fixed?: boolean; is_deduction?: boolean }
type PaymentMethod = { id: string; name: string; kind: string; account_id: string }
type TaxRate = 0 | 8 | 10
type Line = { id: number; accountId: string; amount: string; taxRate: TaxRate; taxIncluded: boolean; memo: string }

const RequiredMark = () => <span className="badge-required">必須</span>
const OptionalMark = () => <span className="badge-optional">任意</span>

export default function ReceiptInputPage() {
  return <Suspense><ReceiptInputContent /></Suspense>
}

function ReceiptInputContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const editId = searchParams.get('edit')
  // 取引詳細から編集に来たときの「どこから来たか」を保存後も引き継ぎ、前画面に正しく戻れるようにする
  const fromParam = searchParams.get('from')
  const cardParam = searchParams.get('card')
  const fromQuery = fromParam ? `?from=${fromParam}${cardParam ? `&card=${cardParam}` : ''}` : ''
  const { householdId } = useHousehold()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([])

  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

  const [date, setDate] = useState(todayStr)
  const [description, setDescription] = useState('')
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [mode, setMode] = useState<'expense' | 'income' | 'transfer'>('expense')
  const [incomeAccountId, setIncomeAccountId] = useState('')
  const [grossAmount, setGrossAmount] = useState('')
  const [transferFromId, setTransferFromId] = useState('')
  const [transferToId, setTransferToId] = useState('')
  const [transferAmount, setTransferAmount] = useState('')
  const [transferMemo, setTransferMemo] = useState('')
  const [lines, setLines] = useState<Line[]>([{ id: 1, accountId: '', amount: '', taxRate: 10, taxIncluded: false, memo: '' }])
  const [defaultTaxIncluded, setDefaultTaxIncluded] = useState(false)
  const [receiptTotal, setReceiptTotal] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [memoOpenId, setMemoOpenId] = useState<number | null>(null)
  const [memoSuggestions, setMemoSuggestions] = useState<Record<number, string[]>>({})
  const [receiptFiles, setReceiptFiles] = useState<File[]>([])
  const [receiptPreviews, setReceiptPreviews] = useState<string[]>([])
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [ocrLoading, setOcrLoading] = useState(false)
  const [ocrMessage, setOcrMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [swipedLineId, setSwipedLineId] = useState<number | null>(null)
  const [accountQuery, setAccountQuery] = useState<Record<number, string>>({})
  const [accountOpen, setAccountOpen] = useState<number | null>(null)
  const [calcLineId, setCalcLineId] = useState<number | null>(null)
  let nextId = 100

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else {
        fetchMasters()
        if (editId) {
          loadEditData(editId)
        } else {
          // 新規入力時はフォームをリセット
          setDate(todayStr)
          setDescription('')
          setPaymentMethodId('')
          setMode('expense')
          setIncomeAccountId('')
          setGrossAmount('')
          setTransferFromId('')
          setTransferToId('')
          setTransferAmount('')
          setTransferMemo('')
          setLines([{ id: 1, accountId: '', amount: '', taxRate: 10, taxIncluded: false, memo: '' }])
          setDefaultTaxIncluded(false)
          setReceiptTotal('')
          setError('')
        }
      }
    })
  }, [editId])

  const loadEditData = async (txnId: string) => {
    const { data } = await supabase
      .from('transactions')
      .select('*, journal_entries(id, account_id, debit_amount, credit_amount, memo, tax_rate, tax_included, base_amount, accounts(type))')
      .eq('id', txnId).single()
    if (!data) return
    setDate(data.date)
    setDescription(data.description ?? '')

    const incEntry = data.journal_entries.find((e: any) => e.accounts?.type === 'income' && e.credit_amount > 0)
    if (incEntry) {
      setMode('income')
      setIncomeAccountId(incEntry.account_id)
      setGrossAmount(String(incEntry.credit_amount))
      const assetEntry = data.journal_entries.find((e: any) => e.accounts?.type === 'asset' && e.debit_amount > 0)
      if (assetEntry) {
        const { data: pms } = await supabase.from('payment_methods').select('id, account_id')
        const pm = (pms ?? []).find((p: any) => p.account_id === assetEntry.account_id)
        if (pm) setPaymentMethodId(pm.id)
      }
      const controlEntries = data.journal_entries.filter((e: any) => e.accounts?.type === 'expense' && e.debit_amount !== 0)
      setLines(controlEntries.length > 0
        ? controlEntries.map((e: any, i: number) => ({ id: i + 1, accountId: e.account_id, amount: String(e.debit_amount), taxRate: 0 as TaxRate, taxIncluded: true, memo: e.memo ?? '' }))
        : [{ id: 1, accountId: '', amount: '', taxRate: 0, taxIncluded: true, memo: '' }])
      return
    }
    setMode('expense')

    const expEntries = data.journal_entries.filter((e: any) => e.accounts?.type === 'expense' && (e.debit_amount !== 0 || e.credit_amount !== 0))
    // クレカ払い（負債科目）の場合もあるので資産・負債の両方を対象にする
    const pmEntry = data.journal_entries.find((e: any) => (e.accounts?.type === 'asset' || e.accounts?.type === 'liability') && (e.credit_amount > 0 || e.debit_amount > 0))
    if (pmEntry) {
      const { data: pms } = await supabase.from('payment_methods').select('id, account_id')
      const pm = (pms ?? []).find((p: any) => p.account_id === pmEntry.account_id)
      if (pm) setPaymentMethodId(pm.id)
    }
    if (expEntries.length > 0) {
      const firstTaxIncluded = expEntries[0].base_amount != null ? false : true
      setDefaultTaxIncluded(firstTaxIncluded)
      setLines(expEntries.map((e: any, i: number) => {
        const taxRate: TaxRate = (e.tax_rate ?? 10) as TaxRate
        // 貸方に入っている行はポイント値引きなどのマイナス金額
        const isNegative = e.credit_amount > 0
        const storedAmt = isNegative ? e.credit_amount : e.debit_amount
        // base_amountがあれば税抜き入力時の元の金額をそのまま復元（丸め誤差なし）。
        // 無ければ古いデータなので税込みの保存額をそのまま使う
        const hasBase = e.base_amount != null
        const amount = hasBase ? e.base_amount : storedAmt
        return {
          id: i + 1,
          accountId: e.account_id,
          amount: String(isNegative ? -amount : amount),
          taxRate,
          taxIncluded: !hasBase,
          memo: e.memo ?? '',
        }
      }))
    }
  }

  const fetchMasters = async () => {
    const { data: accs } = await supabase.from('accounts').select('*').order('display_order')
    if (accs) setAccounts(accs)
    const { data: pms } = await supabase.from('payment_methods').select('*').order('created_at')
    if (pms) {
      const kindOrder: Record<string, number> = { cash: 0, bank: 1, debit: 2, credit_card: 3, e_money: 4, other: 5 }
      setPaymentMethods([...pms].sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9)))
    }
  }

  const parseReceiptText = (text: string) => {
    const lineArr = text.split('\n').map(l => l.trim()).filter(Boolean)
    // 合計金額：「合計」行を見つけて、同じ行か次の行から金額を取得
    let total = ''
    for (let i = 0; i < lineArr.length; i++) {
      const line = lineArr[i]
      // 同じ行に金額: "合計 ¥943" or "合計 943"
      const m1 = line.match(/^合計\s*[¥￥]?\s*([\d,]+)/)
      if (m1) { total = m1[1].replace(/,/g, ''); break }
      // 「合計」単独行→次の行が金額でないこともある（dポイントが間に入る場合）
      // "合計" → "dポイント" → "¥943" → "¥43" の順なので小計から取る
      const m2 = line.match(/^小計\s*[¥￥]?\s*([\d,]+)/)
      if (m2) { total = m2[1].replace(/,/g, ''); break }
      // 次の行が金額パターン
      if (line === '合計') {
        // 次数行を探す（金額が出るまで最大3行先まで）
        for (let j = i + 1; j <= i + 3 && j < lineArr.length; j++) {
          const m3 = lineArr[j].match(/^[¥￥]?([\d,]+)$/)
          if (m3 && Number(m3[1].replace(/,/g, '')) > 100) {
            total = m3[1].replace(/,/g, '')
            break
          }
        }
        if (total) break
      }
    }
    // 見つからなければ小計・税込合計も試す
    if (!total) {
      for (const line of lineArr) {
        const m = line.match(/(税込合計|お買上合計|請求合計)\s*[¥￥]?\s*([\d,]+)/)
        if (m) { total = m[2].replace(/,/g, ''); break }
      }
    }
    // 日付
    const dateMatch = text.match(/(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})/)
    const parsedDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2].padStart(2,'0')}-${dateMatch[3].padStart(2,'0')}` : ''
    // お店（数字だけでない最初の行）
    const storeLine = lineArr.find(l => /[^\d\s¥￥,.-]/.test(l) && l.length > 1 && l.length < 30)
    return { total, date: parsedDate, store: storeLine ?? '' }
  }

  const parseLineItems = (text: string) => {
    const lineArr = text.split('\n').map(l => l.trim()).filter(Boolean)
    const items: { memo: string; amount: string; taxRate: TaxRate; taxIncluded: boolean }[] = []
    const seen = new Set<string>()
    const skipPattern = /合計|小計|税額|税対象|ポイント|クレジ|お釣|割引|おつり|領収|レシート|店番|レジ|年中|^\d{4}年|^<|^T\d{13}|^\d+点$/
    const amountOnlyPattern = /^[¥￥]?([\d,]+)(◆|外|●)?$/
    const itemWithAmountPattern = /^(?:\d{2}\s+)?(.+?)\s+[¥￥]([\d,]+)(◆|外|●)?$/

    for (let i = 0; i < lineArr.length; i++) {
      const line = lineArr[i]

      // 同じ行に金額がある場合: "商品名 ¥金額◆"
      const m1 = line.match(itemWithAmountPattern)
      if (m1) {
        const memo = m1[1].trim()
        const amount = m1[2].replace(/,/g, '')
        const marker = m1[3] ?? ''
        if (!skipPattern.test(memo) && memo.length >= 2 && Number(amount) > 0) {
          const key = `${memo}:${amount}`
          if (!seen.has(key)) {
            seen.add(key)
            items.push({ memo, amount, taxRate: marker === '◆' ? 8 : 10, taxIncluded: marker !== '外' })
          }
        }
        continue
      }

      // 商品名だけの行で次の行が金額の場合
      const nextLine = lineArr[i + 1] ?? ''
      const m2 = nextLine.match(amountOnlyPattern)
      if (m2 && /^(?:\d{2}\s+)?[^\d¥￥(@]/.test(line) && !skipPattern.test(line)) {
        const memo = line.replace(/^\d{2}\s+/, '').trim()
        const amount = m2[1].replace(/,/g, '')
        const marker = m2[2] ?? ''
        if (memo.length >= 2 && Number(amount) > 0) {
          const key = `${memo}:${amount}`
          if (!seen.has(key)) {
            seen.add(key)
            items.push({ memo, amount, taxRate: marker === '◆' ? 8 : 10, taxIncluded: marker !== '外' })
            i++
          }
        }
      }
    }
    return items
  }

  const guessAccountId = async (memo: string): Promise<string> => {
    if (!memo) return ''
    // 同じmemoで過去に使った科目を探す（完全一致優先、部分一致も試みる）
    const { data: exact } = await supabase
      .from('journal_entries')
      .select('account_id, accounts!inner(type)')
      .eq('accounts.type', 'expense')
      .eq('memo', memo)
      .order('created_at', { ascending: false })
      .limit(10)
    if (exact && exact.length > 0) {
      const counts: Record<string, number> = {}
      exact.forEach((e: any) => { if (e.account_id) counts[e.account_id] = (counts[e.account_id] ?? 0) + 1 })
      return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
    }
    // 部分一致で検索
    const keyword = memo.slice(0, 6)
    const { data: partial } = await supabase
      .from('journal_entries')
      .select('account_id, accounts!inner(type)')
      .eq('accounts.type', 'expense')
      .ilike('memo', `%${keyword}%`)
      .order('created_at', { ascending: false })
      .limit(10)
    if (partial && partial.length > 0) {
      const counts: Record<string, number> = {}
      partial.forEach((e: any) => { if (e.account_id) counts[e.account_id] = (counts[e.account_id] ?? 0) + 1 })
      return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
    }
    return ''
  }

  // お店名から過去の税率傾向を学習
  const learnStoreTaxRate = (storeName: string): { taxRate: TaxRate; taxIncluded: boolean } | null => {
    if (!storeName) return null
    const stored = localStorage.getItem('store_tax_map')
    const map: Record<string, { taxRate: TaxRate; taxIncluded: boolean }> = stored ? JSON.parse(stored) : {}
    return map[storeName] ?? null
  }

  const saveStoreTaxRate = (storeName: string, taxRate: TaxRate, taxIncluded: boolean) => {
    if (!storeName) return
    const stored = localStorage.getItem('store_tax_map')
    const map: Record<string, { taxRate: TaxRate; taxIncluded: boolean }> = stored ? JSON.parse(stored) : {}
    map[storeName] = { taxRate, taxIncluded }
    localStorage.setItem('store_tax_map', JSON.stringify(map))
  }

  const toBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve((reader.result as string).split(',')[1])
      reader.onerror = reject
      reader.readAsDataURL(file)
    })

  const runOCR = async () => {
    if (receiptFiles.length === 0) return
    setOcrLoading(true)
    setOcrMessage(null)
    try {
      // 複数枚を順番にOCRしてテキストを結合
      let combinedText = ''
      for (const file of receiptFiles) {
        const base64 = await toBase64(file)
        const res = await fetch('/api/ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: base64 }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || typeof data?.text !== 'string') throw new Error('OCR failed')
        combinedText += data.text + '\n'
      }

      const { total, date: parsedDate, store } = parseReceiptText(combinedText)
      if (total) setReceiptTotal(total)
      if (parsedDate) setDate(parsedDate)
      const storeName = store && !description ? store : description
      if (store && !description) setDescription(store)

      // お店の税率履歴を参照
      const storedTax = learnStoreTaxRate(storeName)
      if (storedTax) {
        setDefaultTaxIncluded(storedTax.taxIncluded)
      }

      // 明細を自動入力
      const items = parseLineItems(combinedText)
      if (items.length > 0) {
        const newLines: Line[] = await Promise.all(items.map(async (item, i) => ({
          id: Date.now() + i,
          accountId: await guessAccountId(item.memo),
          amount: item.amount,
          taxRate: item.taxRate,
          taxIncluded: storedTax ? storedTax.taxIncluded : item.taxIncluded,
          memo: item.memo,
        })))
        setLines(newLines)
        setOcrMessage({ ok: true, text: `読み取り完了：明細${newLines.length}件を入力しました。科目と金額が合っているか確認してください。` })
      } else if (total || parsedDate || store) {
        setOcrMessage({ ok: true, text: '読み取り完了：明細は見つからなかったので明細はそのままです。見つかった合計・日付・お店のうち、反映できる分だけ反映しました。' })
      } else {
        setOcrMessage({ ok: false, text: '読み取れる内容が見つかりませんでした。明細はそのままです。手入力してください。' })
      }
    } catch (e) {
      console.error(e)
      setOcrMessage({ ok: false, text: '読み取りに失敗しました。明細はそのままです。もう一度試すか、手入力してください。' })
    }
    setOcrLoading(false)
  }

  const fetchSuggestions = async (q: string) => {
    if (!q.trim()) { setSuggestions([]); return }
    const { data } = await supabase
      .from('transactions').select('description')
      .ilike('description', `%${q}%`).not('description', 'is', null).neq('description', '')
      .order('created_at', { ascending: false }).limit(30)
    if (data) {
      const unique = [...new Set(data.map((d: any) => d.description as string))].slice(0, 5)
      setSuggestions(unique)
    }
  }

  // 明細行の「内容」欄：同じ商品をよく買う人向けに、過去に入力したメモから予測変換を出す
  const fetchMemoSuggestions = async (lineId: number, q: string) => {
    if (!q.trim()) { setMemoSuggestions(prev => ({ ...prev, [lineId]: [] })); return }
    const { data } = await supabase
      .from('journal_entries').select('memo')
      .ilike('memo', `%${q}%`).not('memo', 'is', null).neq('memo', '')
      .limit(30)
    if (data) {
      const unique = [...new Set(data.map((d: any) => d.memo as string).filter(Boolean))].slice(0, 5)
      setMemoSuggestions(prev => ({ ...prev, [lineId]: unique }))
    }
  }

  const pinnedIds: string[] = typeof window !== 'undefined' ? JSON.parse(localStorage.getItem('pinned_accounts') ?? '[]') : []
  const sortPinned = (list: Account[]) => [
    ...list.filter(a => pinnedIds.includes(a.id)),
    ...list.filter(a => !pinnedIds.includes(a.id)),
  ]
  const expenseAccounts = sortPinned(accounts.filter(a => a.type === 'expense'))
  const incomeAccounts = sortPinned(accounts.filter(a => a.type === 'income'))
  const transferAccounts = accounts.filter(a => a.type === 'asset' || a.type === 'liability')

  // インボイス制度のルールに合わせて、税抜き入力の明細は「税率ごとに1回だけ」端数処理する
  // （行ごとに切り捨てて合計すると、明細が複数行あるとき実際のレシートの合計と数円ズレることがあるため）。
  // 差分（通常0円、複数行が同じ税率のときだけ1〜数円）は、その税率グループの中で一番金額が大きい行に寄せる。
  const taxAdjustedTotals: Record<number, number> = (() => {
    const result: Record<number, number> = {}
    const groups: Record<number, Line[]> = {}
    lines.forEach(l => {
      if (l.taxIncluded || l.taxRate === 0) {
        result[l.id] = Number(l.amount) || 0
        return
      }
      if (!groups[l.taxRate]) groups[l.taxRate] = []
      groups[l.taxRate].push(l)
    })
    Object.entries(groups).forEach(([rateStr, groupLines]) => {
      const rate = Number(rateStr)
      const amounts = groupLines.map(l => Number(l.amount) || 0)
      const subtotal = amounts.reduce((s, a) => s + a, 0)
      const groupTotal = Math.floor(subtotal * (1 + rate / 100))
      const perLine = amounts.map(a => Math.floor(a * (1 + rate / 100)))
      const diff = groupTotal - perLine.reduce((s, v) => s + v, 0)
      if (diff !== 0) {
        const maxIdx = amounts.indexOf(Math.max(...amounts))
        perLine[maxIdx] += diff
      }
      groupLines.forEach((l, i) => { result[l.id] = perLine[i] })
    })
    return result
  })()
  // 各行の税込金額（保存・表示両方でこれを使う）
  const calcTaxIncluded = (line: Line) => taxAdjustedTotals[line.id] ?? (Number(line.amount) || 0)
  const calcTax = (line: Line) => {
    const base = Number(line.amount) || 0
    if (line.taxRate === 0) return 0
    if (line.taxIncluded) {
      // 税込価格から消費税を逆算: 税額 = 税込 - floor(税込 / (1 + 税率))
      return base - Math.floor(base / (1 + line.taxRate / 100))
    }
    return calcTaxIncluded(line) - base
  }

  const subtotal = lines.reduce((s, l) => s + calcTaxIncluded(l), 0)
  const pretotal = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
  const controlsSum = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
  const grossNum = Number(grossAmount) || 0
  const netAmount = grossNum - controlsSum
  const tax8 = lines.filter(l => l.taxRate === 8).reduce((s, l) => s + calcTax(l), 0)
  const tax10 = lines.filter(l => l.taxRate === 10).reduce((s, l) => s + calcTax(l), 0)
  // 科目か金額が欠けたまま登録すると黙って捨てられてしまう行（収入モードで最初から並ぶ控除科目の空欄行は除く）
  const incompleteLineNumbers = lines
    .map((l, i) => {
      const complete = !!l.accountId && !!l.amount && Number(l.amount) !== 0
      const started = mode === 'income'
        ? !!l.amount || !!l.memo.trim()
        : !!l.accountId || !!l.amount || !!l.memo.trim()
      return started && !complete ? i + 1 : null
    })
    .filter((n): n is number => n !== null)
  const confirmExcludeIncompleteLines = () =>
    incompleteLineNumbers.length === 0 ||
    window.confirm(`${incompleteLineNumbers.join('・')}行目は科目か金額が未入力のため、このままでは登録されません。\n\n「OK」：その行を除いて登録する\n「キャンセル」：戻って直す`)
  const receiptTotalNum = Number(receiptTotal) || 0
  const matched = receiptTotal !== '' && receiptTotalNum === subtotal

  const addLine = (insertBeforeId?: number) => {
    const newLine = mode === 'income'
      ? { id: Date.now(), accountId: '', amount: '', taxRate: 0 as TaxRate, taxIncluded: true, memo: '' }
      : { id: Date.now(), accountId: '', amount: '', taxRate: 10 as TaxRate, taxIncluded: defaultTaxIncluded, memo: '' }
    if (insertBeforeId === undefined) {
      setLines(prev => [...prev, newLine])
    } else {
      setLines(prev => {
        const idx = prev.findIndex(l => l.id === insertBeforeId)
        const next = [...prev]
        next.splice(idx, 0, newLine)
        return next
      })
    }
  }

  const removeLine = (id: number) => {
    setLines(prev => prev.filter(l => l.id !== id))
  }

  // 同じ科目の行を複製（食費など何度も同じ科目を選び直す手間を省くため、金額と内容だけ空にして直後に追加）
  const duplicateLine = (id: number) => {
    setLines(prev => {
      const idx = prev.findIndex(l => l.id === id)
      if (idx === -1) return prev
      const src = prev[idx]
      const newLine: Line = { ...src, id: Date.now(), amount: '', memo: '' }
      const next = [...prev]
      next.splice(idx + 1, 0, newLine)
      return next
    })
  }

  const updateLine = (id: number, field: keyof Line, value: any) => {
    setLines(prev => prev.map(l => l.id === id ? { ...l, [field]: value } : l))
  }

  const handleSubmitIncome = async () => {
    if (!description) { setError('収入元を入力してください'); return }
    if (!incomeAccountId) { setError('収入科目を選択してください'); return }
    const gross = Number(grossAmount) || 0
    if (gross <= 0) { setError('収入の金額（天引き前）を入力してください'); return }
    if (!paymentMethodId) { setError('入金先を選択してください'); return }
    const controlLines = lines.filter(l => l.accountId && l.amount && Number(l.amount) !== 0)
    const controlsSum = controlLines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
    const net = gross - controlsSum
    if (net < 0) { setError('天引き合計が収入の金額を超えています'); return }
    if (!confirmExcludeIncompleteLines()) return

    setLoading(true); setError('')
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setError('ログイン状態を確認できませんでした。ページを読み直してから、もう一度お試しください。'); setLoading(false); return }
    const pm = paymentMethods.find(p => p.id === paymentMethodId)
    if (!pm) { setError('入金先を確認できませんでした。選び直してから、もう一度お試しください。'); setLoading(false); return }

    let txnId: string
    if (editId) {
      const { error: updateError } = await supabase.from('transactions').update({ date, description }).eq('id', editId)
      if (updateError) { console.error(updateError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      await supabase.from('journal_entries').delete().eq('transaction_id', editId)
      txnId = editId
    } else {
      const { data: txn } = await supabase.from('transactions')
        .insert({ date, description, created_by: session.user.id, household_id: householdId })
        .select().single()
      if (!txn) { setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      txnId = txn.id
    }

    const entries: any[] = [
      { transaction_id: txnId, account_id: incomeAccountId, debit_amount: 0, credit_amount: gross, tax_rate: 0, tax_included: true },
      { transaction_id: txnId, account_id: pm.account_id, debit_amount: net, credit_amount: 0, tax_rate: 0, tax_included: true },
    ]
    for (const line of controlLines) {
      entries.push({
        transaction_id: txnId, account_id: line.accountId,
        debit_amount: Number(line.amount), credit_amount: 0,
        memo: line.memo || null, tax_rate: 0, tax_included: true,
      })
    }
    const { error: entriesError } = await supabase.from('journal_entries').insert(entries)
    if (entriesError) {
      if (!editId) await supabase.from('transactions').delete().eq('id', txnId)
      console.error(entriesError); setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。')
      setLoading(false)
      return
    }

    notifyDataChanged()
    router.push(editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard/transactions')
    setLoading(false)
  }

  const handleSubmitTransfer = async () => {
    if (!transferFromId) { setError('振替元を選択してください'); return }
    if (!transferToId) { setError('振替先を選択してください'); return }
    if (transferFromId === transferToId) { setError('振替元と振替先が同じです'); return }
    const amt = Number(transferAmount) || 0
    if (amt <= 0) { setError('金額を入力してください'); return }

    setLoading(true); setError('')
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setError('ログイン状態を確認できませんでした。ページを読み直してから、もう一度お試しください。'); setLoading(false); return }

    const desc = description || '振替'
    let txnId: string
    if (editId) {
      const { error: updateError } = await supabase.from('transactions').update({ date, description: desc, memo: transferMemo }).eq('id', editId)
      if (updateError) { console.error(updateError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      await supabase.from('journal_entries').delete().eq('transaction_id', editId)
      txnId = editId
    } else {
      const { data: txn } = await supabase.from('transactions')
        .insert({ date, description: desc, memo: transferMemo, created_by: session.user.id, household_id: householdId })
        .select().single()
      if (!txn) { setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      txnId = txn.id
    }

    const { error: entriesError } = await supabase.from('journal_entries').insert([
      { transaction_id: txnId, account_id: transferToId, debit_amount: amt, credit_amount: 0, tax_rate: 0, tax_included: true },
      { transaction_id: txnId, account_id: transferFromId, debit_amount: 0, credit_amount: amt, tax_rate: 0, tax_included: true },
    ])
    if (entriesError) {
      if (!editId) await supabase.from('transactions').delete().eq('id', txnId)
      console.error(entriesError); setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。')
      setLoading(false)
      return
    }

    notifyDataChanged()
    router.push(editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard/transactions')
    setLoading(false)
  }

  const handleSubmit = async () => {
    if (mode === 'income') { await handleSubmitIncome(); return }
    if (mode === 'transfer') { await handleSubmitTransfer(); return }
    if (!description) { setError('お店を入力してください'); return }
    if (!paymentMethodId) { setError('支払い方法を選択してください'); return }
    const validLines = lines.filter(l => l.accountId && l.amount && Number(l.amount) !== 0)
    if (validLines.length === 0) { setError('科目と金額がそろった明細を1行以上入力してください'); return }
    if (!confirmExcludeIncompleteLines()) return

    setLoading(true); setError('')

    // お店の税率傾向を保存（最も多い税率を記録）
    if (description && validLines.length > 0) {
      const tax8count = validLines.filter(l => l.taxRate === 8).length
      const tax10count = validLines.filter(l => l.taxRate === 10).length
      const dominantRate: TaxRate = tax8count > tax10count ? 8 : 10
      const dominantIncluded = validLines.filter(l => l.taxIncluded).length >= validLines.length / 2
      saveStoreTaxRate(description, dominantRate, dominantIncluded)
    }

    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setError('ログイン状態を確認できませんでした。ページを読み直してから、もう一度お試しください。'); setLoading(false); return }

    const pm = paymentMethods.find(p => p.id === paymentMethodId)
    if (!pm) { setError('支払い方法を確認できませんでした。選び直してから、もう一度お試しください。'); setLoading(false); return }

    let txnId: string
    if (editId) {
      // 編集モード: transactionを更新、journal_entriesを削除して再登録
      const { error: updateError } = await supabase.from('transactions').update({ date, description }).eq('id', editId)
      if (updateError) { console.error(updateError); setError('保存に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      await supabase.from('journal_entries').delete().eq('transaction_id', editId)
      txnId = editId
    } else {
      const { data: txn } = await supabase.from('transactions')
        .insert({ date, description, created_by: session.user.id, household_id: householdId })
        .select().single()
      if (!txn) { setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。'); setLoading(false); return }
      txnId = txn.id
    }

    const entries: any[] = []
    for (const line of validLines) {
      const amt = calcTaxIncluded(line)
      const abs = Math.abs(amt)
      // ポイント値引きなどマイナス金額の行は、費用を貸方に・支払い方法を借方に入れて金額を減らす
      const isNegative = amt < 0
      entries.push({
        transaction_id: txnId, account_id: line.accountId,
        debit_amount: isNegative ? 0 : abs, credit_amount: isNegative ? abs : 0,
        memo: line.memo || null, tax_rate: line.taxRate, tax_included: line.taxIncluded,
        // 税抜き入力時、レシート通りに入力した元の金額を丸め誤差なく復元できるよう保存しておく
        base_amount: line.taxIncluded ? null : (Number(line.amount) || 0),
      })
      entries.push({
        transaction_id: txnId, account_id: pm.account_id,
        debit_amount: isNegative ? abs : 0, credit_amount: isNegative ? 0 : abs,
        tax_rate: 0, tax_included: true,
      })
    }
    const { error: entriesError } = await supabase.from('journal_entries').insert(entries)
    if (entriesError) {
      if (!editId) await supabase.from('transactions').delete().eq('id', txnId)
      console.error(entriesError); setError('登録に失敗しました。通信状況を確認して、もう一度お試しください。')
      setLoading(false)
      return
    }

    if (!editId && receiptFiles.length > 0) {
      const urls: string[] = []
      for (let i = 0; i < receiptFiles.length; i++) {
        const file = receiptFiles[i]
        const ext = file.name.split('.').pop()
        const path = `${session.user.id}/${txnId}_${i}.${ext}`
        const { data: uploaded } = await supabase.storage.from('receipts').upload(path, file)
        if (uploaded) {
          const { data: { publicUrl } } = supabase.storage.from('receipts').getPublicUrl(path)
          urls.push(publicUrl)
        }
      }
      if (urls.length > 0) {
        await supabase.from('transactions').update({ receipt_url: urls[0] }).eq('id', txnId)
      }
    }

    notifyDataChanged()
    router.push(editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard/transactions')
    setLoading(false)
  }

  // 支出/収入/振替の切替は明細・金額・支払い方法などを初期化するため、入力中は確認する（日付と摘要は残る）
  const switchMode = (m: 'expense' | 'income' | 'transfer') => {
    if (m === mode) return
    const hasInput = !!paymentMethodId || !!incomeAccountId || !!grossAmount
      || !!transferFromId || !!transferToId || !!transferAmount || !!transferMemo
      || lines.some(l => !!l.amount || !!l.memo.trim()
        || (!!l.accountId && (mode !== 'income' || !accounts.find(a => a.id === l.accountId)?.is_deduction)))
    if (hasInput && !window.confirm('入力中の内容があります。切り替えると、明細・金額・支払い方法などの入力が消えます（日付とお店／収入元／摘要は残ります）。\n\n切り替えますか？')) return
    setMode(m); setPaymentMethodId('')
    setIncomeAccountId(''); setGrossAmount('')
    setTransferFromId(''); setTransferToId(''); setTransferAmount(''); setTransferMemo('')
    setError('')
    if (m === 'income') {
      // 控除項目として登録済みの科目（所得税・社会保険料など）を最初から並べておく
      const deductionExpenses = accounts.filter(a => a.type === 'expense' && a.is_deduction)
      setLines(deductionExpenses.length > 0
        ? deductionExpenses.map((a, i) => ({ id: Date.now() + i, accountId: a.id, amount: '', taxRate: 0 as TaxRate, taxIncluded: true, memo: '' }))
        : [{ id: 1, accountId: '', amount: '', taxRate: 0, taxIncluded: true, memo: '' }])
    } else {
      setLines([{ id: 1, accountId: '', amount: '', taxRate: 10, taxIncluded: false, memo: '' }])
    }
  }

  return (
    <Page>
      <Header title={editId ? '取引を編集' : '仕訳入力'} backPath={editId ? `/dashboard/transactions/${editId}${fromQuery}` : '/dashboard'} />
      <main className="max-w-lg mx-auto px-4 py-5 flex flex-col gap-5">

        {/* 支出/収入/振替 切り替え */}
        <div className="card-surface flex rounded-full p-1.5 border" role="group" aria-label="入力の種類">
          {(['expense', 'income', 'transfer'] as const).map(m => {
            const modeColor = m === 'expense' ? '#dc2626' : m === 'income' ? '#15803d' : '#64748b'
            const selected = mode === m
            return (
              <button key={m} type="button" onClick={() => switchMode(m)} aria-pressed={selected}
                className="flex-1 min-h-[52px] py-3 text-[15px] font-bold rounded-full transition-colors"
                style={{
                  backgroundColor: selected ? modeColor : 'transparent',
                  color: selected ? '#fff' : 'var(--text3)',
                  boxShadow: selected ? `0 6px 14px color-mix(in srgb, ${modeColor} 35%, transparent)` : 'none',
                }}>
                {m === 'expense' ? '支出' : m === 'income' ? '収入' : '振替'}
              </button>
            )
          })}
        </div>

        {/* ヘッダー情報 */}
        <div className="card-surface rounded-[20px] border p-5 flex flex-col gap-4">
          <div>
            <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>日付<RequiredMark /></label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)}
              className="field w-full min-w-0 px-4 py-2.5 min-h-[52px] text-sm tabular-nums"
              style={{ boxSizing: 'border-box', WebkitAppearance: 'none', appearance: 'none' }} />
          </div>
          <div className="relative">
            <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>{mode === 'income' ? '収入元' : mode === 'transfer' ? '摘要' : 'お店'}{mode === 'transfer' ? <OptionalMark /> : <RequiredMark />}</label>
            <input type="text" inputMode="text" lang="ja" value={description}
              onChange={e => { setDescription(e.target.value); fetchSuggestions(e.target.value); setShowSuggestions(true) }}
              onFocus={() => { if (description) { fetchSuggestions(description); setShowSuggestions(true) } }}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              placeholder={mode === 'income' ? '例: 株式会社〇〇' : mode === 'transfer' ? '例: ATM引き出し' : '例: イオン、コンビニ'}
              className="field w-full px-4 py-2.5 min-h-[52px] text-sm placeholder:opacity-50" />
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1.5 rounded-2xl border shadow-xl z-10 overflow-hidden p-1"
                style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                {suggestions.map(s => (
                  <button key={s} type="button"
                    onMouseDown={() => { setDescription(s); setSuggestions([]); setShowSuggestions(false) }}
                    className="w-full text-left px-3.5 min-h-[48px] py-3 text-sm rounded-xl active:opacity-70"
                    style={{ color: 'var(--text)' }}>{s}</button>
                ))}
              </div>
            )}
          </div>
          {mode === 'income' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>収入科目<RequiredMark /></label>
              <div className="grid grid-cols-2 gap-2">
                {incomeAccounts.map(acc => (
                  <button key={acc.id} type="button" aria-pressed={incomeAccountId === acc.id} onClick={() => setIncomeAccountId(acc.id)}
                    className="min-h-[52px] py-2.5 px-3.5 rounded-2xl text-sm font-semibold border transition-colors"
                    style={{
                      backgroundColor: incomeAccountId === acc.id ? 'var(--accent)' : 'var(--field-bg)',
                      borderColor: incomeAccountId === acc.id ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: incomeAccountId === acc.id ? '0 6px 14px color-mix(in srgb, var(--accent) 30%, transparent)' : 'none',
                      color: incomeAccountId === acc.id ? '#fff' : 'var(--text)',
                    }}>{acc.name}</button>
                ))}
              </div>
            </div>
          )}
          {mode === 'income' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>収入の金額（天引き前）<RequiredMark /></label>
              <div className="field-shell flex items-center gap-1.5 px-4 min-h-[56px]">
                <span className="text-sm font-semibold" style={{ color: 'var(--text3)' }}>¥</span>
                <input type="text" inputMode="numeric"
                  value={grossAmount ? Number(grossAmount).toLocaleString() : ''}
                  onChange={e => setGrossAmount(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="0"
                  className="flex-1 min-w-0 bg-transparent outline-none text-right text-lg font-bold tabular-nums" style={{ color: 'var(--text)' }} />
              </div>
              <p className="text-[11px] mt-1" style={{ color: 'var(--text3)' }}>給与の場合は総支給額です。天引きがない収入は、受け取る額をそのまま入れてください。</p>
            </div>
          )}
          {mode === 'transfer' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>振替元（出る口座）<RequiredMark /></label>
              <div className="grid grid-cols-2 gap-2">
                {transferAccounts.map(acc => (
                  <button key={acc.id} type="button" aria-pressed={transferFromId === acc.id} onClick={() => setTransferFromId(acc.id)}
                    className="min-h-[52px] py-2.5 px-3.5 rounded-2xl text-sm font-semibold border transition-colors"
                    style={{
                      backgroundColor: transferFromId === acc.id ? 'var(--accent)' : 'var(--field-bg)',
                      borderColor: transferFromId === acc.id ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: transferFromId === acc.id ? '0 6px 14px color-mix(in srgb, var(--accent) 30%, transparent)' : 'none',
                      color: transferFromId === acc.id ? '#fff' : 'var(--text)',
                    }}>{acc.name}</button>
                ))}
              </div>
            </div>
          )}
          {mode === 'transfer' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>振替先（入る口座）<RequiredMark /></label>
              <div className="grid grid-cols-2 gap-2">
                {transferAccounts.map(acc => (
                  <button key={acc.id} type="button" aria-pressed={transferToId === acc.id} disabled={acc.id === transferFromId} onClick={() => setTransferToId(acc.id)}
                    className="min-h-[52px] py-2.5 px-3.5 rounded-2xl text-sm font-semibold border transition-colors disabled:opacity-30"
                    style={{
                      backgroundColor: transferToId === acc.id ? 'var(--accent)' : 'var(--field-bg)',
                      borderColor: transferToId === acc.id ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: transferToId === acc.id ? '0 6px 14px color-mix(in srgb, var(--accent) 30%, transparent)' : 'none',
                      color: transferToId === acc.id ? '#fff' : 'var(--text)',
                    }}>{acc.name}</button>
                ))}
              </div>
            </div>
          )}
          {mode === 'transfer' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>金額<RequiredMark /></label>
              <div className="field-shell flex items-center gap-1.5 px-4 min-h-[56px]">
                <span className="text-sm font-semibold" style={{ color: 'var(--text3)' }}>¥</span>
                <input type="text" inputMode="numeric"
                  value={transferAmount ? Number(transferAmount).toLocaleString() : ''}
                  onChange={e => setTransferAmount(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="0"
                  className="flex-1 min-w-0 bg-transparent outline-none text-right text-lg font-bold tabular-nums" style={{ color: 'var(--text)' }} />
              </div>
            </div>
          )}
          {mode === 'transfer' && (
            <div>
              <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>メモ<OptionalMark /></label>
              <textarea value={transferMemo} onChange={e => setTransferMemo(e.target.value)} rows={2}
                className="field w-full px-4 py-3 text-sm placeholder:opacity-50" />
            </div>
          )}
          {mode !== 'transfer' && (
          <div>
            <label className="block text-[13px] font-semibold mb-2" style={{ color: 'var(--text2)' }}>{mode === 'income' ? '入金先' : '支払い方法'}<RequiredMark /></label>
            <div className="grid grid-cols-2 gap-2">
              {paymentMethods.filter(pm => mode === 'income' ? pm.kind !== 'credit_card' : true).map(pm => (
                <button key={pm.id} type="button" aria-pressed={paymentMethodId === pm.id} onClick={() => setPaymentMethodId(pm.id)}
                  className="min-h-[52px] py-2.5 px-3.5 rounded-2xl text-sm font-semibold border transition-colors"
                  style={{
                    backgroundColor: paymentMethodId === pm.id ? 'var(--accent)' : 'var(--field-bg)',
                    borderColor: paymentMethodId === pm.id ? 'var(--accent)' : 'var(--border-strong)',
                    boxShadow: paymentMethodId === pm.id ? '0 6px 14px color-mix(in srgb, var(--accent) 30%, transparent)' : 'none',
                    color: paymentMethodId === pm.id ? '#fff' : 'var(--text)',
                  }}>{pm.name}</button>
              ))}
            </div>
          </div>
          )}
        </div>

        {/* レシート写真 */}
        {mode === 'expense' && <div className="flex flex-col gap-2">
          {receiptPreviews.length > 0 && (
            <div className={`grid gap-2 ${receiptPreviews.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {receiptPreviews.map((preview, i) => (
                <div key={i} className="relative rounded-[20px] overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
                  <img src={preview} alt={`レシート${i + 1}`} className="w-full object-cover max-h-48 cursor-pointer" onClick={() => setLightboxIndex(i)} />
                  <button type="button" aria-label={`${i + 1}枚目の写真を削除`} title={`${i + 1}枚目の写真を削除`} onClick={() => {
                    setReceiptFiles(prev => prev.filter((_, j) => j !== i))
                    setReceiptPreviews(prev => prev.filter((_, j) => j !== i))
                    setOcrMessage(null)
                  }}
                    className="absolute top-2 right-2 w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shadow"
                    style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}>✕</button>
                  <span className="absolute bottom-2 left-2 text-xs px-1.5 py-0.5 rounded-full font-bold"
                    style={{ backgroundColor: 'var(--bg)', color: 'var(--text3)' }}>{i + 1}枚目</span>
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <label className="flex-1 border-2 border-dashed rounded-[20px] py-5 min-h-[88px] flex flex-col items-center justify-center gap-1.5 cursor-pointer"
              style={{ borderColor: 'color-mix(in srgb, var(--accent) 45%, var(--border))', backgroundColor: 'var(--accent-softer)' }}>
              <Camera size={24} style={{ color: 'var(--accent)' }} />
              <span className="text-[13px] font-semibold" style={{ color: 'var(--text2)' }}>{receiptPreviews.length === 0 ? '写真を追加' : '+ もう1枚追加'}</span>
              <input type="file" accept="image/*" multiple className="hidden" onChange={e => {
                const files = Array.from(e.target.files ?? [])
                if (files.length === 0) return
                setReceiptFiles(prev => [...prev, ...files])
                setReceiptPreviews(prev => [...prev, ...files.map(f => URL.createObjectURL(f))])
                setOcrMessage(null)
              }} />
            </label>
            {receiptPreviews.length > 0 && (
              <button type="button" onClick={runOCR} disabled={ocrLoading}
                className="flex-1 rounded-[20px] py-5 min-h-[88px] text-sm font-bold border disabled:opacity-50 flex items-center justify-center gap-1.5"
                style={{ borderColor: 'var(--accent)', color: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}>
                <ScanText size={16} />{ocrLoading ? '読み取り中...' : 'OCRで自動入力'}
              </button>
            )}
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text3)' }}>
            写真は任意です。{editId
              ? '編集時は写真を追加しても保存されません（既存の写真はそのままです）。OCRの読み取りには使えます。'
              : '保存されるのは1枚目だけです。2枚目以降はOCR読み取り用で、登録後は残りません。'}
          </p>
          {receiptPreviews.length > 0 && (
            <p className="text-[11px]" style={{ color: 'var(--text3)' }}>
              OCRで自動入力すると、今の明細は読み取り結果に置き換わります。日付とレシート合計も上書きされます（お店は未入力のときだけ入ります）。
            </p>
          )}
          {ocrMessage && (
            <p role={ocrMessage.ok ? 'status' : 'alert'} className="text-xs font-medium flex items-center gap-1"
              style={{ color: ocrMessage.ok ? 'var(--accent)' : '#b91c1c' }}>
              {!ocrMessage.ok && <AlertTriangle size={13} />}{ocrMessage.text}
            </p>
          )}
        </div>}

        {/* 明細行（科目の候補が枠に隠れてスクロールできなくなるのを防ぐため overflow-hidden にはしない） */}
        {mode !== 'transfer' && <div className="card-surface rounded-[20px] border">
          <div className="px-5 py-4 border-b rounded-t-[20px] flex items-start justify-between gap-3" style={{ backgroundColor: 'var(--accent-softer)', borderColor: 'var(--border)' }}>
            <div className="min-w-0">
              <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{mode === 'income' ? '控除項目（天引き）' : '明細'}</p>
              <p className="text-[11px] leading-relaxed mt-0.5" style={{ color: 'var(--text3)' }}>{mode === 'income'
                ? '所得税・住民税・社会保険料など。金額を入れた行は科目も必須、使わない行は空欄のままでOKです'
                : '各行、科目と金額は必須・内容は任意。金額をタップすると電卓が開きます（マイナスや計算もOK）。「金額は税抜き／税込み」の切り替えは全行に適用されます'}</p>
            </div>
            {mode === 'expense' && <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
              <span className="text-xs font-semibold" style={{ color: 'var(--text3)' }}>金額は（全行）</span>
              {(['税抜き', '税込み'] as const).map(v => (
                <button key={v} type="button"
                  onClick={() => {
                    const inc = v === '税込み'
                    setDefaultTaxIncluded(inc)
                    setLines(prev => prev.map(l => ({ ...l, taxIncluded: inc })))
                  }}
                  aria-pressed={(v === '税込み') === defaultTaxIncluded}
                  className="text-xs font-bold px-3.5 min-h-[44px] rounded-full border"
                  style={{
                    backgroundColor: (v === '税込み') === defaultTaxIncluded ? 'var(--accent)' : 'var(--bg2)',
                    borderColor: (v === '税込み') === defaultTaxIncluded ? 'var(--accent)' : 'var(--border-strong)',
                    color: (v === '税込み') === defaultTaxIncluded ? '#fff' : 'var(--text3)',
                  }}>{v}</button>
              ))}
            </div>}
          </div>
          <div className="rounded-b-[20px]" style={{ backgroundColor: 'var(--bg2)' }}>
            {lines.map((line, i) => {
              const taxAmt = calcTax(line)
              const totalAmt = calcTaxIncluded(line)
              return (
                <div key={line.id}
                  onTouchStart={e => { (e.currentTarget as any)._tx = e.touches[0].clientX }}
                  onTouchEnd={e => {
                    const dx = e.changedTouches[0].clientX - (e.currentTarget as any)._tx
                    if (dx < -40) setSwipedLineId(line.id)
                    else if (dx > 40) setSwipedLineId(null)
                  }}>
                  {/* PC用挿入ボタン */}
                  <button type="button" onClick={() => addLine(line.id)}
                    className="w-full py-0.5 text-xs hidden md:flex items-center justify-center gap-1 opacity-0 hover:opacity-100 transition-opacity"
                    style={{ color: 'var(--accent)' }}>
                    <span>─────</span><span>＋ ここに行を挿入</span><span>─────</span>
                  </button>
                  {/* スマホ用スワイプ後の挿入ボタン */}
                  {swipedLineId === line.id && (
                    <div className="flex gap-2 px-3 py-1.5 md:hidden">
                      <button type="button" onClick={() => { addLine(line.id); setSwipedLineId(null) }}
                        className="flex-1 min-h-[44px] py-2 rounded-full text-xs font-bold"
                        style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>＋ この上に行を挿入</button>
                      <button type="button" onClick={() => setSwipedLineId(null)}
                        className="px-4 min-h-[44px] py-2 rounded-full text-xs font-semibold border"
                        style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>戻す</button>
                    </div>
                  )}
                <div className="px-4 py-3.5 border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                  {/* 1行目: 科目・金額・削除 */}
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold w-6 h-6 rounded-full shrink-0 flex items-center justify-center tabular-nums"
                      style={{ color: 'var(--text3)', backgroundColor: 'var(--bg3)' }}>{i + 1}</span>
                    {/* 科目コンボボックス */}
                    <div className="flex-1 relative min-w-0">
                      <input
                        type="text"
                        inputMode="text"
                        lang="ja"
                        value={accountOpen === line.id
                          ? (accountQuery[line.id] ?? '')
                          : (expenseAccounts.find(a => a.id === line.accountId)?.name ?? '')}
                        placeholder="科目（必須）"
                        onFocus={() => {
                          setAccountOpen(line.id)
                          setAccountQuery(q => ({ ...q, [line.id]: '' }))
                        }}
                        onChange={e => setAccountQuery(q => ({ ...q, [line.id]: e.target.value }))}
                        onBlur={() => setTimeout(() => setAccountOpen(null), 150)}
                        className="field w-full px-3 py-1.5 min-h-[52px] text-sm min-w-0"
                        style={{ color: line.accountId ? 'var(--text)' : 'var(--text3)' }}
                      />
                      {accountOpen === line.id && (() => {
                        const q = (accountQuery[line.id] ?? '').toLowerCase()
                        const filtered = expenseAccounts.filter(a => a.name.includes(q))
                        return filtered.length > 0 ? (
                          <div className="absolute left-0 right-0 top-full mt-1.5 rounded-2xl border shadow-xl z-30 overflow-y-auto p-1"
                            style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)', maxHeight: '14rem' }}>
                            {filtered.map(a => (
                              <button key={a.id} type="button"
                                onMouseDown={() => {
                                  const updates: Partial<Line> = { accountId: a.id }
                                  if (a.name === '食費' || a.name === 'おやつ代') updates.taxRate = 8
                                  setLines(prev => prev.map(l => l.id === line.id ? { ...l, ...updates } : l))
                                  setAccountOpen(null)
                                }}
                                className="w-full text-left px-3 min-h-[44px] py-2 text-sm rounded-xl"
                                style={{ color: 'var(--text)', backgroundColor: a.id === line.accountId ? 'var(--accent-soft)' : 'transparent', fontWeight: a.id === line.accountId ? 700 : 400 }}>
                                {pinnedIds.includes(a.id) && <Pin size={11} className="inline mr-1" style={{ verticalAlign: '-1px' }} />}{a.name}
                              </button>
                            ))}
                          </div>
                        ) : null
                      })()}
                    </div>
                    <button type="button" aria-label={`${i + 1}行目の金額を入力`} title="金額を入力" onClick={() => setCalcLineId(line.id)}
                      className="field flex items-center gap-1 px-3 py-1.5 min-h-[52px] w-32 shrink-0">
                      <span className="text-xs font-semibold shrink-0" style={{ color: 'var(--text3)' }}>¥</span>
                      <span className="flex-1 text-[15px] font-bold tabular-nums text-right min-w-0 truncate" style={{ color: line.amount ? 'var(--text)' : 'var(--text3)' }}>
                        {line.amount ? Number(line.amount).toLocaleString() : '0'}
                      </span>
                    </button>
                    {line.accountId && (
                      <button type="button" onClick={() => duplicateLine(line.id)}
                        className="text-xs shrink-0 w-9 h-11 flex items-center justify-center rounded-full"
                        style={{ color: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }} title="同じ科目でもう1件" aria-label="同じ科目でもう1件追加">
                        <Copy size={14} />
                      </button>
                    )}
                    {lines.length > 1 && (
                      <button type="button" aria-label={`${i + 1}行目を削除`} title={`${i + 1}行目を削除`} onClick={() => removeLine(line.id)}
                        className="text-xs shrink-0 w-9 h-11 flex items-center justify-center rounded-full"
                        style={{ color: 'var(--text3)', backgroundColor: 'var(--bg3)' }}>✕</button>
                    )}
                  </div>
                  {/* 2行目: 内容 */}
                  <div className="relative mt-2 pl-8">
                    <input type="text" inputMode="text" lang="ja" value={line.memo}
                      onChange={e => { updateLine(line.id, 'memo', e.target.value); fetchMemoSuggestions(line.id, e.target.value); setMemoOpenId(line.id) }}
                      onFocus={() => { if (line.memo) fetchMemoSuggestions(line.id, line.memo); setMemoOpenId(line.id) }}
                      onBlur={() => setTimeout(() => setMemoOpenId(null), 150)}
                      placeholder="内容（任意）"
                      className="field w-full px-3 py-1 min-h-[48px] text-sm placeholder:opacity-50 min-w-0" />
                    {memoOpenId === line.id && (memoSuggestions[line.id] ?? []).length > 0 && (
                      <div className="absolute left-0 right-0 top-full mt-1.5 rounded-2xl border shadow-xl z-30 overflow-y-auto p-1"
                        style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)', maxHeight: '12rem' }}>
                        {(memoSuggestions[line.id] ?? []).map(s => (
                          <button key={s} type="button"
                            onMouseDown={() => { updateLine(line.id, 'memo', s); setMemoOpenId(null) }}
                            className="w-full text-left px-3 min-h-[44px] py-1.5 text-sm rounded-xl"
                            style={{ color: 'var(--text)' }}>
                            {s}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* 3行目: 税率・税額 */}
                  {mode === 'expense' && <div className="flex items-center gap-1.5 mt-2 pl-8 flex-wrap">
                    {([0, 8, 10] as TaxRate[]).map(r => (
                      <button key={r} type="button" aria-pressed={line.taxRate === r} onClick={() => updateLine(line.id, 'taxRate', r)}
                        className="text-xs font-bold px-3.5 min-h-[40px] rounded-full border shrink-0 tabular-nums"
                        style={{
                          backgroundColor: line.taxRate === r ? 'var(--accent)' : 'var(--field-bg)',
                          borderColor: line.taxRate === r ? 'var(--accent)' : 'var(--border-strong)',
                          color: line.taxRate === r ? '#fff' : 'var(--text3)',
                        }}>{r === 0 ? '税なし' : `${r}%`}</button>
                    ))}
                    {line.taxRate > 0 && line.amount && (
                      <span className="text-xs tabular-nums shrink-0" style={{ color: 'var(--text3)' }}>
                        {line.taxIncluded
                          ? `税 ¥${taxAmt.toLocaleString()}`
                          : `税 ¥${taxAmt.toLocaleString()} → ¥${totalAmt.toLocaleString()}`}
                      </span>
                    )}
                  </div>}
                </div>
                </div>
              )
            })}
            <button type="button" onClick={() => addLine()}
              className="w-full min-h-[56px] py-3 text-sm font-bold border-t rounded-b-[20px]"
              style={{ color: 'var(--accent)', borderColor: 'var(--border)', backgroundColor: 'var(--accent-softer)' }}>
              ＋ 行を追加
            </button>
          </div>
        </div>}

        {/* 合計チェック */}
        {mode === 'transfer' ? null : mode === 'income' ? (
          <div className="card-surface rounded-[20px] border p-5 flex flex-col gap-2.5"
            style={netAmount < 0 ? { borderColor: '#f3b8b8' } : undefined}>
            <div className="flex justify-between items-baseline gap-3">
              <span className="text-sm" style={{ color: 'var(--text3)' }}>天引き前の金額</span>
              <span className="text-[15px] font-semibold tabular-nums" style={{ color: 'var(--text)' }}>¥{grossNum.toLocaleString()}</span>
            </div>
            <div className="flex justify-between items-baseline gap-3">
              <span className="text-sm" style={{ color: 'var(--text3)' }}>天引き合計（控除）</span>
              <span className="text-[15px] font-semibold tabular-nums" style={{ color: 'var(--text)' }}>−¥{controlsSum.toLocaleString()}</span>
            </div>
            <div className="flex justify-between items-end gap-3 border-t pt-3 mt-1" style={{ borderColor: 'var(--border)' }}>
              <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>実際に受け取る額<span className="text-[11px] font-normal ml-1" style={{ color: 'var(--text3)' }}>（給与の手取り）</span></span>
              <span className="text-[26px] leading-none font-extrabold tabular-nums tracking-tight" style={{ color: netAmount < 0 ? '#dc2626' : 'var(--text)' }}>¥{netAmount.toLocaleString()}</span>
            </div>
          </div>
        ) : (
        <div className="card-surface rounded-[20px] border p-5 flex flex-col gap-3.5"
          style={matched ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent)' } : undefined}>
          {defaultTaxIncluded ? (
            <>
              <div className="flex justify-between items-end">
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>合計（税込）</span>
                <span className="text-[26px] leading-none font-extrabold tabular-nums tracking-tight" style={{ color: 'var(--text)' }}>¥{subtotal.toLocaleString()}</span>
              </div>
              <div className="flex flex-col gap-1 pl-1">
                <div className="flex justify-between text-[13px] tabular-nums" style={{ color: 'var(--text3)' }}>
                  <span>うち消費税（8%）</span><span>¥{tax8.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-[13px] tabular-nums" style={{ color: 'var(--text3)' }}>
                  <span>うち消費税（10%）</span><span>¥{tax10.toLocaleString()}</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex justify-between items-center">
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>税抜き合計</span>
                <span className="text-lg font-bold tabular-nums" style={{ color: 'var(--text)' }}>¥{pretotal.toLocaleString()}</span>
              </div>
              <div className="flex flex-col gap-1 pl-1">
                <div className="flex justify-between text-[13px] tabular-nums" style={{ color: 'var(--text3)' }}>
                  <span>消費税（8%）</span><span>¥{tax8.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-[13px] tabular-nums" style={{ color: 'var(--text3)' }}>
                  <span>消費税（10%）</span><span>¥{tax10.toLocaleString()}</span>
                </div>
              </div>
              <div className="flex justify-between items-end border-t pt-3 mt-1" style={{ borderColor: 'var(--border)' }}>
                <span className="text-sm font-bold" style={{ color: 'var(--text)' }}>合計（税込）</span>
                <span className="text-[26px] leading-none font-extrabold tabular-nums tracking-tight" style={{ color: 'var(--text)' }}>¥{subtotal.toLocaleString()}</span>
              </div>
            </>
          )}
          <div>
            <label className="block text-[13px] font-semibold mb-1" style={{ color: 'var(--text2)' }}>照合用：レシートの合計<OptionalMark /></label>
            <p className="text-[11px] leading-relaxed mb-2" style={{ color: 'var(--text3)' }}>明細の合計と合っているか確かめるためだけの欄で、登録される金額には影響しません。</p>
            <div className="field-shell flex items-center gap-1.5 px-4 min-h-[56px]">
              <span className="text-sm font-semibold" style={{ color: 'var(--text3)' }}>¥</span>
              <input type="text" inputMode="numeric" aria-label="照合用：レシートの合計（任意）"
                value={receiptTotal ? Number(receiptTotal).toLocaleString() : ''}
                onChange={e => setReceiptTotal(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="レシートの合計金額"
                className="flex-1 min-w-0 bg-transparent outline-none text-right text-lg font-bold tabular-nums placeholder:opacity-50 placeholder:text-sm placeholder:font-normal"
                style={{ color: 'var(--text)' }} />
            </div>
          </div>
          {receiptTotal !== '' && (
            <p className="text-sm font-semibold text-center flex items-center justify-center gap-1.5 rounded-2xl px-4 py-3"
              style={{
                color: matched ? 'var(--accent)' : '#b91c1c',
                backgroundColor: matched ? 'var(--accent-soft)' : 'rgba(220, 38, 38, 0.08)',
              }}>
              {matched
                ? '✓ 明細の合計とレシートが一致しました'
                : <><AlertTriangle size={14} />明細の合計がレシートより{Math.abs(subtotal - receiptTotalNum).toLocaleString()}円{subtotal > receiptTotalNum ? '多い' : '少ない'}です。このまま登録もできます。</>}
            </p>
          )}
        </div>
        )}

        {mode !== 'transfer' && incompleteLineNumbers.length > 0 && (
          <p role="alert" className="text-[13px] font-semibold flex items-center gap-1.5 rounded-2xl px-4 py-3"
            style={{ color: '#92400e', backgroundColor: '#fef3c7' }}>
            <AlertTriangle size={13} />{incompleteLineNumbers.join('・')}行目は科目か金額が未入力です。このまま登録すると、その行は登録されません（登録前に確認します）。
          </p>
        )}
        {error && <p role="alert" className="text-sm font-semibold text-center rounded-2xl px-4 py-3"
          style={{ color: '#b91c1c', backgroundColor: 'rgba(220, 38, 38, 0.08)' }}>{error}</p>}

        <div className="sticky-save-bar">
        <button onClick={handleSubmit} disabled={loading}
          className="w-full text-white rounded-full min-h-[60px] py-4 text-base font-bold disabled:opacity-50 active:scale-[0.99] transition tabular-nums"
          style={{ backgroundColor: 'var(--accent)', boxShadow: '0 10px 22px color-mix(in srgb, var(--accent) 35%, transparent)' }}>
          {loading
            ? (editId ? '保存中...' : '登録中...')
            : mode === 'income'
              ? `${editId ? '変更を保存する' : '登録する'}（実際に受け取る額¥${netAmount.toLocaleString()}）`
              : mode === 'transfer'
                ? (editId ? '変更を保存する' : '振替を登録する')
                : `${editId ? '変更を保存する' : '登録する'}（${lines.filter(l => l.accountId && l.amount && Number(l.amount) !== 0).length}件）`}
        </button>
        </div>
      </main>

      {calcLineId !== null && (
        <CalculatorSheet
          initialValue={lines.find(l => l.id === calcLineId)?.amount ?? ''}
          onConfirm={value => updateLine(calcLineId, 'amount', value === 0 ? '' : String(value))}
          onClose={() => setCalcLineId(null)}
        />
      )}

      {lightboxIndex !== null && receiptPreviews[lightboxIndex] && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black bg-opacity-95"
          onClick={() => setLightboxIndex(null)}>
          {/* 枚数インジケーター */}
          {receiptPreviews.length > 1 && (
            <div className="flex justify-center gap-1.5 pt-4">
              {receiptPreviews.map((_, i) => (
                <div key={i} className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: i === lightboxIndex ? '#fff' : 'rgba(255,255,255,0.4)' }} />
              ))}
            </div>
          )}
          {/* 画像 */}
          <div className="flex-1 flex items-center justify-center overflow-hidden"
            onClick={e => e.stopPropagation()}
            onTouchStart={e => { (e.currentTarget as any)._tx = e.touches[0].clientX }}
            onTouchEnd={e => {
              const dx = e.changedTouches[0].clientX - (e.currentTarget as any)._tx
              if (dx < -50 && lightboxIndex < receiptPreviews.length - 1) setLightboxIndex(lightboxIndex + 1)
              else if (dx > 50 && lightboxIndex > 0) setLightboxIndex(lightboxIndex - 1)
              else setLightboxIndex(null)
            }}>
            <img src={receiptPreviews[lightboxIndex]} alt="レシート" className="max-w-full max-h-full p-4" />
          </div>
          {/* 左右ボタン（PC用） */}
          {receiptPreviews.length > 1 && (
            <div className="absolute inset-y-0 left-0 right-0 flex items-center justify-between px-3 pointer-events-none">
              <button aria-label="前の写真" title="前の写真" onClick={e => { e.stopPropagation(); if (lightboxIndex > 0) setLightboxIndex(lightboxIndex - 1) }}
                className="pointer-events-auto w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-lg"
                style={{ backgroundColor: lightboxIndex > 0 ? 'rgba(255,255,255,0.2)' : 'transparent' }}>
                {lightboxIndex > 0 ? '‹' : ''}
              </button>
              <button aria-label="次の写真" title="次の写真" onClick={e => { e.stopPropagation(); if (lightboxIndex < receiptPreviews.length - 1) setLightboxIndex(lightboxIndex + 1) }}
                className="pointer-events-auto w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-lg"
                style={{ backgroundColor: lightboxIndex < receiptPreviews.length - 1 ? 'rgba(255,255,255,0.2)' : 'transparent' }}>
                {lightboxIndex < receiptPreviews.length - 1 ? '›' : ''}
              </button>
            </div>
          )}
          <div className="text-center pb-6">
            <span className="text-xs text-white opacity-50">タップして閉じる</span>
          </div>
        </div>
      )}
    </Page>
  )
}
