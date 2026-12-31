'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { useHousehold } from '@/lib/household'
import { notifyDataChanged } from '@/lib/events'
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Banknote, ArrowLeftRight, PencilLine, Pencil } from 'lucide-react'

type Account = { id: string; name: string; type: string }
type PaymentMethod = { id: string; name: string }
type Recurring = {
  id: string; name: string; amount: number; frequency: string
  day_of_month: number; is_active: boolean; kind: string
  expense_account_id: string; payment_method_id: string; last_executed_date?: string | null
  accounts?: { name: string }; payment_methods?: { name: string }
}

const isVariable = (rec: Recurring) => rec.amount === 0

// date.toISOString()はUTCに変換されるため、日本時間などUTCより進んだタイムゾーンでは
// ローカル日付の0時が前日にずれてしまう。ローカルの年月日をそのまま文字列化する
const toDateStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function SortableCard({ id, children }: { id: string; children: (handle: React.ReactNode) => React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }
  const handle = (
    <span {...attributes} {...listeners}
      className="cursor-grab active:cursor-grabbing touch-none select-none shrink-0 self-start mt-0.5"
      style={{ color: 'var(--text3)', fontSize: 18, lineHeight: 1, paddingRight: 6 }}>≡</span>
  )
  return <div id={`recurring-${id}`} ref={setNodeRef} style={style}>{children(handle)}</div>
}

export default function RecurringPage() {
  const router = useRouter()
  const [recurrings, setRecurrings] = useState<Recurring[]>([])
  const [order, setOrder] = useState<string[]>([]) // localStorage で順番管理
  const [expenseAccounts, setExpenseAccounts] = useState<Account[]>([])
  const [assetAccounts, setAssetAccounts] = useState<Account[]>([])
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([])
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [recurringKind, setRecurringKind] = useState<'expense' | 'transfer'>('expense')
  const [name, setName] = useState('')
  const [amountType, setAmountType] = useState<'fixed' | 'variable'>('fixed')
  const [amount, setAmount] = useState('')
  const [frequency, setFrequency] = useState('monthly')
  const [dayOfMonth, setDayOfMonth] = useState('1')
  const [expenseAccountId, setExpenseAccountId] = useState('')
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [transferToAccountId, setTransferToAccountId] = useState('')
  const [execAmounts, setExecAmounts] = useState<Record<string, string>>({})
  const [execDates, setExecDates] = useState<Record<string, string>>({})
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const { householdId } = useHousehold()

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  )

  const loadOrder = () => {
    const o: string[] = JSON.parse(localStorage.getItem('recurring_order') ?? '[]')
    setOrder(o)
    return o
  }
  const saveOrder = (o: string[]) => {
    localStorage.setItem('recurring_order', JSON.stringify(o))
    setOrder(o)
  }

  // ホーム画面・設定画面の「＋追加」からは新規登録フォームを直接開き、フォームを開いている間だけ
  // 登録済み一覧を隠して邪魔にならないようにする（入力メニューからは付けないので一覧表示のまま）
  const [addParam, setAddParam] = useState(false)
  // ホーム画面の「引き落とし予定」通知から ?highlight=<id> 付きで来た場合、その項目までスクロールして枠を強調する
  const [highlightId, setHighlightId] = useState<string | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else {
        fetchData()
        const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
        if (params?.get('add') === '1') {
          setAddParam(true)
          openAddForm()
        }
        const h = params?.get('highlight')
        if (h) {
          setHighlightId(h)
          setTimeout(() => {
            document.getElementById(`recurring-${h}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }, 200)
        }
      }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, householdId])

  const fetchData = async () => {
    if (!householdId) return
    loadOrder()
    const { data: recs } = await supabase
      .from('recurring_transactions')
      .select('*, accounts(name), payment_methods(name)')
      .eq('household_id', householdId)
      .order('created_at')
    if (recs) setRecurrings(recs)
    const { data: accs } = await supabase.from('accounts').select('*').eq('household_id', householdId).order('display_order')
    if (accs) {
      setExpenseAccounts(accs.filter((a: Account) => a.type === 'expense'))
      setAssetAccounts(accs.filter((a: Account) => a.type === 'asset'))
    }
    const { data: pms } = await supabase.from('payment_methods').select('*').eq('household_id', householdId)
    if (pms) setPaymentMethods(pms)
  }

  // orderに従って並び替えたrecurrings
  const sortedRecurrings = (list: Recurring[]) => {
    if (order.length === 0) return list
    const map = Object.fromEntries(list.map(r => [r.id, r]))
    const sorted = order.filter(id => map[id]).map(id => map[id])
    const rest = list.filter(r => !order.includes(r.id))
    return [...sorted, ...rest]
  }

  const handleDragEnd = (event: DragEndEvent, list: Recurring[]) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const ids = list.map(r => r.id)
    const oldIdx = ids.indexOf(active.id as string)
    const newIdx = ids.indexOf(over.id as string)
    // 全体orderを更新
    const allIds = sortedAll.map(r => r.id)
    const globalOldIdx = allIds.indexOf(active.id as string)
    const globalNewIdx = allIds.indexOf(over.id as string)
    saveOrder(arrayMove(allIds, globalOldIdx, globalNewIdx))
  }

  const openAddForm = () => {
    setEditingId(null)
    setRecurringKind('expense')
    setName(''); setAmountType('fixed'); setAmount(''); setFrequency('monthly'); setDayOfMonth('1')
    setExpenseAccountId(''); setPaymentMethodId(''); setTransferToAccountId('')
    setFormErrors({}); setFormError('')
    setShowForm(true)
  }

  const openEditForm = (rec: Recurring) => {
    setEditingId(rec.id)
    setRecurringKind(rec.kind === 'transfer' ? 'transfer' : 'expense')
    setName(rec.name)
    setAmountType(isVariable(rec) ? 'variable' : 'fixed')
    setAmount(isVariable(rec) ? '' : String(rec.amount))
    setFrequency(rec.frequency)
    setDayOfMonth(String(rec.day_of_month))
    setExpenseAccountId(rec.expense_account_id)
    setPaymentMethodId(rec.payment_method_id)
    setTransferToAccountId(rec.expense_account_id)
    setFormErrors({}); setFormError('')
    setShowForm(true)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSave = async () => {
    // 必須未入力で無言で終わらないよう、欄ごとにエラーを出す
    const errors: Record<string, string> = {}
    if (!name.trim()) errors.name = '名前を入力してください'
    if (amountType === 'fixed' && (!amount || Number(amount) <= 0)) errors.amount = '金額を入力してください（金額が毎回変わる場合は「都度入力」を選んでください）'
    const day = Number(dayOfMonth)
    if (!dayOfMonth || !Number.isInteger(day) || day < 1 || day > 31) errors.dayOfMonth = '日は1〜31で入力してください'
    if (recurringKind === 'expense') {
      if (!expenseAccountId) errors.expenseAccountId = '費用科目を選んでください'
      if (!paymentMethodId) errors.paymentMethodId = '支払い口座を選んでください'
    } else {
      if (!paymentMethodId) errors.paymentMethodId = '振替元（出る口座）を選んでください'
      if (!transferToAccountId) errors.transferToAccountId = '振替先（入る口座）を選んでください'
    }
    setFormErrors(errors)
    setFormError('')
    if (Object.keys(errors).length > 0) return

    const saveAmount = amountType === 'variable' ? 0 : Number(amount)
    const saveExpenseId = recurringKind === 'transfer' ? transferToAccountId : expenseAccountId

    const { error } = editingId
      ? await supabase.from('recurring_transactions').update({
          name: name.trim(), amount: saveAmount, frequency,
          day_of_month: day,
          expense_account_id: saveExpenseId,
          payment_method_id: paymentMethodId,
          kind: recurringKind,
        }).eq('id', editingId)
      : await supabase.from('recurring_transactions').insert({
          name: name.trim(), amount: saveAmount, frequency,
          day_of_month: day,
          expense_account_id: saveExpenseId,
          payment_method_id: paymentMethodId,
          kind: recurringKind,
          household_id: householdId,
        })
    if (error) {
      setFormError('保存できませんでした。通信状況を確認して、もう一度お試しください。')
      return
    }

    setShowForm(false); setEditingId(null)
    fetchData()
  }

  // 選んだ引き落とし日が属する期間（毎月ならその月、毎年ならその年）に既に登録済みか。
  // 判定材料は型に残る last_executed_date のみなので、手入力した取引や削除済みの取引までは分からない
  const registeredInPeriod = (rec: Recurring, dateStr: string) => {
    const last = rec.last_executed_date
    if (!last) return false
    return rec.frequency === 'yearly' ? last.slice(0, 4) === dateStr.slice(0, 4) : last.slice(0, 7) === dateStr.slice(0, 7)
  }
  const periodWord = (rec: Recurring, dateStr: string) => {
    if (rec.frequency === 'yearly') return dateStr.slice(0, 4) === String(new Date().getFullYear()) ? '今年分' : `${dateStr.slice(0, 4)}年分`
    const now = new Date()
    return dateStr.slice(0, 7) === toDateStr(now).slice(0, 7) ? '今月分' : `${Number(dateStr.slice(5, 7))}月分`
  }

  const handleExecute = async (rec: Recurring, execAmount?: number) => {
    if (!rec.is_active) return
    const amt = isVariable(rec) ? execAmount : rec.amount
    if (!amt || amt <= 0) { alert('金額を入力してください'); return }
    const date = execDates[rec.id] || toDateStr(new Date())
    if (registeredInPeriod(rec, date)) {
      const last = rec.last_executed_date!
      const ok = confirm(`「${rec.name}」は${periodWord(rec, date)}（${Number(last.slice(5, 7))}月${Number(last.slice(8, 10))}日分）として既に登録済みです。もう一度登録すると二重登録になります。それでも登録しますか？`)
      if (!ok) return
    }
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { alert('ログインが切れているようです。ログインし直してください。'); return }
    const { data: pmFull } = await supabase.from('payment_methods').select('*, accounts(id)').eq('id', rec.payment_method_id).single()
    if (!pmFull?.accounts?.id) { alert('支払い口座が見つかりませんでした。型の内容を確認してください。'); return }
    const { data: txn, error: txnError } = await supabase.from('transactions').insert({ date, description: rec.name, created_by: session.user.id, household_id: householdId }).select().single()
    if (txnError || !txn) { alert('登録できませんでした。通信状況を確認して、もう一度お試しください。'); return }
    const { error: entryError } = await supabase.from('journal_entries').insert([
      { transaction_id: txn.id, account_id: rec.expense_account_id, debit_amount: amt, credit_amount: 0 },
      { transaction_id: txn.id, account_id: pmFull.accounts.id, debit_amount: 0, credit_amount: amt },
    ])
    if (entryError) { alert('登録が途中で失敗しました。取引履歴を確認してください。'); fetchData(); return }
    await supabase.from('recurring_transactions').update({ last_executed_date: date }).eq('id', rec.id)
    setExecAmounts(prev => { const n = { ...prev }; delete n[rec.id]; return n })
    setExecDates(prev => { const n = { ...prev }; delete n[rec.id]; return n })
    alert(`「${rec.name}」¥${amt.toLocaleString()} を取引履歴に登録しました`)
    fetchData()
    notifyDataChanged()
  }

  const handleToggle = async (rec: Recurring) => {
    const { error } = await supabase.from('recurring_transactions').update({ is_active: !rec.is_active }).eq('id', rec.id)
    if (error) { alert('変更できませんでした。通信状況を確認して、もう一度お試しください。'); return }
    fetchData()
  }

  const handleDelete = async (id: string) => {
    if (!confirm(`「${recurrings.find(r => r.id === id)?.name ?? ''}」の型を削除しますか？（登録済みの取引履歴は消えません）`)) return
    const { error } = await supabase.from('recurring_transactions').delete().eq('id', id)
    if (error) { alert('削除できませんでした。通信状況を確認して、もう一度お試しください。'); return }
    saveOrder(order.filter(i => i !== id))
    fetchData()
  }

  const FieldLabel = ({ children }: { children: React.ReactNode }) => (
    <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>{children} <span style={{ color: '#ef4444' }}>*必須</span></label>
  )
  const FieldError = ({ errorKey }: { errorKey: string }) => formErrors[errorKey] ? (
    <p className="text-xs mt-1" style={{ color: '#ef4444' }}>{formErrors[errorKey]}</p>
  ) : null
  const clearError = (key: string) => setFormErrors(prev => { const n = { ...prev }; delete n[key]; return n })

  const inputStyle = { backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }

  const hideLists = addParam && showForm

  const sortedAll = sortedRecurrings(recurrings)
  const transfers = sortedAll.filter(r => r.kind === 'transfer')
  const nonTransfers = sortedAll.filter(r => r.kind !== 'transfer')
  const fixed = nonTransfers.filter(r => !isVariable(r))
  const variable = nonTransfers.filter(r => isVariable(r))

  // 金額固定の定期支払い合計（アクティブなもの）
  const fixedTotal = fixed.filter(r => r.is_active).reduce((s, r) => s + r.amount, 0)

  const renderButtons = (rec: Recurring, isVar = false) => {
    const execDate = execDates[rec.id] ?? toDateStr(new Date())
    const registered = registeredInPeriod(rec, execDate)
    const last = rec.last_executed_date
    return (
    <div className="flex flex-col gap-2 mt-3">
      <div className="flex items-center gap-2">
        <label className="text-xs shrink-0" style={{ color: 'var(--text3)' }}>引き落とし日</label>
        <input type="date" value={execDate} disabled={!rec.is_active}
          onChange={e => setExecDates(prev => ({ ...prev, [rec.id]: e.target.value }))}
          className="flex-1 rounded-lg border px-2 py-1.5 text-xs outline-none disabled:opacity-40"
          style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)', boxSizing: 'border-box' }} />
      </div>
      {!rec.is_active && (
        <p className="text-xs" style={{ color: 'var(--text3)' }}>停止中のため登録できません。再開すると登録できるようになります。</p>
      )}
      {rec.is_active && registered && last && (
        <p className="text-xs" style={{ color: 'var(--accent)' }}>
          ✓ {periodWord(rec, execDate)}は登録済みです（{Number(last.slice(5, 7))}月{Number(last.slice(8, 10))}日分）
        </p>
      )}
      <div className="flex gap-2">
        <button onClick={() => isVar ? handleExecute(rec, Number(execAmounts[rec.id] ?? 0)) : handleExecute(rec)}
          disabled={!rec.is_active || (isVar && (!execAmounts[rec.id] || Number(execAmounts[rec.id]) <= 0))}
          className="flex-1 rounded-xl py-2 text-sm font-medium border disabled:opacity-40"
          style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--accent)' }}>
          {!rec.is_active ? '停止中' : `${periodWord(rec, execDate)}を取引履歴に登録`}
        </button>
        <button onClick={() => openEditForm(rec)} className="px-3 py-2 border rounded-xl text-sm"
          style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>編集</button>
        <button onClick={() => handleToggle(rec)} className="px-3 py-2 border rounded-xl text-sm"
          style={{ borderColor: 'var(--border)', color: 'var(--text2)' }}>
          {rec.is_active ? '停止' : '再開'}
        </button>
        <button onClick={() => handleDelete(rec.id)} className="px-3 py-2 border rounded-xl text-sm"
          style={{ borderColor: 'var(--border)', color: 'var(--text3)' }}>削除</button>
      </div>
    </div>
    )
  }

  return (
    <Page>
      <Header title="定期支払い" backPath="/dashboard" right={
        <button onClick={openAddForm} className="text-white rounded-xl px-4 py-2 text-sm font-medium"
          style={{ backgroundColor: 'var(--accent)' }}>＋ 追加</button>
      } />
      <main className="max-w-lg md:max-w-3xl mx-auto p-4 flex flex-col gap-4">

        {/* フォーム */}
        {showForm && (
          <div className="rounded-2xl border p-4 flex flex-col gap-3 md:max-w-lg md:mx-auto w-full"
            style={{ backgroundColor: 'var(--bg2)', borderColor: editingId ? 'var(--accent)' : 'var(--border)' }}>
            <div className="flex items-center justify-between">
              <h2 className="font-medium text-sm flex items-center gap-1.5" style={{ color: 'var(--text)' }}>
                {editingId ? <><Pencil size={13} />定期支払いの型を編集</> : '定期支払いの型を追加'}
              </h2>
              <button onClick={() => setShowForm(false)} className="text-xs" style={{ color: 'var(--text3)' }}>✕ キャンセル</button>
            </div>
            <p className="text-xs" style={{ color: 'var(--text3)' }}>ここで保存するのは「型」だけです。取引履歴には入りません。実際のお金の動きは、一覧の「今月分を取引履歴に登録」ボタンで登録します。</p>
            {formError && <p className="text-xs rounded-xl border px-3 py-2" style={{ color: '#ef4444', borderColor: '#ef4444' }}>{formError}</p>}

            <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
              {(['expense', 'transfer'] as const).map(k => (
                <button key={k} type="button" onClick={() => setRecurringKind(k)}
                  className="flex-1 py-2 text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
                  style={{ backgroundColor: recurringKind === k ? 'var(--accent)' : 'var(--bg3)', color: recurringKind === k ? '#fff' : 'var(--text3)' }}>
                  {k === 'expense' ? <Banknote size={14} /> : <ArrowLeftRight size={14} />}{k === 'expense' ? '支出' : '振替'}
                </button>
              ))}
            </div>

            <div>
              <FieldLabel>名前</FieldLabel>
              <input type="text" value={name} onChange={e => { setName(e.target.value); clearError('name') }}
                placeholder={recurringKind === 'expense' ? '例: 水道代、電気代' : '例: 積み立て、貯蓄'}
                className="w-full rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40"
                style={{ ...inputStyle, borderColor: formErrors.name ? '#ef4444' : 'var(--border)' }} />
              <FieldError errorKey="name" />
            </div>

            <div>
              <FieldLabel>金額の決まり方</FieldLabel>
            <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
              {(['fixed', 'variable'] as const).map(t => (
                <button key={t} type="button" onClick={() => setAmountType(t)}
                  className="flex-1 py-2 text-xs font-medium transition-colors"
                  style={{ backgroundColor: amountType === t ? 'var(--accent)' : 'var(--bg3)', color: amountType === t ? '#fff' : 'var(--text3)' }}>
                  {t === 'fixed' ? '金額固定（同じ金額）' : '都度入力（毎回入力）'}
                </button>
              ))}
            </div>
            </div>

            {amountType === 'fixed' && (
              <div>
                <FieldLabel>金額</FieldLabel>
                <div className="flex gap-2 items-center">
                  <span style={{ color: 'var(--text3)' }}>¥</span>
                  <input type="text" inputMode="numeric" value={amount ? Number(amount).toLocaleString() : ''} onChange={e => { setAmount(e.target.value.replace(/[^0-9]/g, '')); clearError('amount') }}
                    placeholder="金額" className="flex-1 rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40"
                    style={{ ...inputStyle, borderColor: formErrors.amount ? '#ef4444' : 'var(--border)' }} />
                </div>
                <FieldError errorKey="amount" />
              </div>
            )}
            {amountType === 'variable' && (
              <p className="text-xs px-1" style={{ color: 'var(--text3)' }}>一覧で取引履歴に登録するときに、その都度金額を入力します</p>
            )}

            <div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <FieldLabel>頻度</FieldLabel>
                  <select value={frequency} onChange={e => setFrequency(e.target.value)}
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none" style={inputStyle}>
                    <option value="monthly">毎月</option>
                    <option value="yearly">毎年</option>
                  </select>
                </div>
                <div>
                  <FieldLabel>引き落とし日</FieldLabel>
                  <div className="flex items-center gap-1">
                    <input type="number" value={dayOfMonth} onChange={e => { setDayOfMonth(e.target.value); clearError('dayOfMonth') }}
                      min="1" max="31" className="w-16 rounded-xl border px-3 py-2 text-sm outline-none"
                      style={{ ...inputStyle, borderColor: formErrors.dayOfMonth ? '#ef4444' : 'var(--border)' }} />
                    <span className="text-sm" style={{ color: 'var(--text3)' }}>日</span>
                  </div>
                </div>
              </div>
              <FieldError errorKey="dayOfMonth" />
            </div>

            {recurringKind === 'expense' ? (
              <>
                <div>
                  <FieldLabel>費用科目</FieldLabel>
                  <select value={expenseAccountId} onChange={e => { setExpenseAccountId(e.target.value); clearError('expenseAccountId') }}
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ ...inputStyle, borderColor: formErrors.expenseAccountId ? '#ef4444' : 'var(--border)' }}>
                    <option value="">費用科目を選択</option>
                    {expenseAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <FieldError errorKey="expenseAccountId" />
                </div>
                <div>
                  <FieldLabel>支払い口座</FieldLabel>
                  <select value={paymentMethodId} onChange={e => { setPaymentMethodId(e.target.value); clearError('paymentMethodId') }}
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ ...inputStyle, borderColor: formErrors.paymentMethodId ? '#ef4444' : 'var(--border)' }}>
                    <option value="">支払い口座を選択</option>
                    {paymentMethods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <FieldError errorKey="paymentMethodId" />
                </div>
              </>
            ) : (
              <>
                <div>
                  <FieldLabel>振替元（出る口座）</FieldLabel>
                  <select value={paymentMethodId} onChange={e => { setPaymentMethodId(e.target.value); clearError('paymentMethodId') }}
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ ...inputStyle, borderColor: formErrors.paymentMethodId ? '#ef4444' : 'var(--border)' }}>
                    <option value="">振替元（出る口座）</option>
                    {paymentMethods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <FieldError errorKey="paymentMethodId" />
                </div>
                <div>
                  <FieldLabel>振替先（入る口座）</FieldLabel>
                  <select value={transferToAccountId} onChange={e => { setTransferToAccountId(e.target.value); clearError('transferToAccountId') }}
                    className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ ...inputStyle, borderColor: formErrors.transferToAccountId ? '#ef4444' : 'var(--border)' }}>
                    <option value="">振替先（入る口座）</option>
                    {assetAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <FieldError errorKey="transferToAccountId" />
                </div>
              </>
            )}

            <button onClick={handleSave}
              className="w-full text-white rounded-xl py-2.5 text-sm font-medium"
              style={{ backgroundColor: 'var(--accent)' }}>
              {editingId ? '型の変更を保存する' : '型を保存する'}
            </button>
          </div>
        )}

        {!hideLists && <>

        {recurrings.length === 0 && !showForm && (
          <p className="text-center py-8" style={{ color: 'var(--text3)' }}>定期支払いはまだありません</p>
        )}

        {/* 金額固定 */}
        {fixed.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2 px-1">
              <p className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text2)' }}><Banknote size={14} />金額固定</p>
              <p className="text-xs font-semibold" style={{ color: 'var(--text2)' }}>
                合計 <span className="text-sm" style={{ color: 'var(--accent)' }}>¥{fixedTotal.toLocaleString()}</span>
                <span style={{ color: 'var(--text3)', fontWeight: 'normal' }}>/月</span>
              </p>
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handleDragEnd(e, fixed)}>
              <SortableContext items={fixed.map(r => r.id)} strategy={rectSortingStrategy}>
                <div className="flex flex-col gap-3 md:grid md:grid-cols-2 md:items-start">
                  {fixed.map(rec => (
                    <SortableCard key={rec.id} id={rec.id}>
                      {handle => (
                        <div className="rounded-2xl border p-4"
                          style={{ backgroundColor: 'var(--bg2)', borderColor: rec.id === highlightId ? 'var(--accent)' : 'var(--border)', opacity: rec.is_active ? 1 : 0.6 }}>
                          <div className="flex items-start gap-2">
                            {handle}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between mb-1">
                                <div>
                                  <p className="font-medium" style={{ color: 'var(--text)' }}>{rec.name}{!rec.is_active && <span className="text-xs ml-2 px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg3)', color: 'var(--text3)' }}>停止中</span>}</p>
                                  <p className="text-xs mt-0.5" style={{ color: 'var(--text3)' }}>
                                    {rec.frequency === 'monthly' ? '毎月' : '毎年'}{rec.day_of_month}日 ・ {rec.accounts?.name} ・ {rec.payment_methods?.name}
                                  </p>
                                </div>
                                <p className="font-bold shrink-0 ml-2" style={{ color: 'var(--text)' }}>¥{rec.amount.toLocaleString()}</p>
                              </div>
                              {renderButtons(rec)}
                            </div>
                          </div>
                        </div>
                      )}
                    </SortableCard>
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}

        {/* 都度入力 */}
        {variable.length > 0 && (
          <div>
            <p className="text-xs font-semibold mb-2 px-1 flex items-center gap-1.5" style={{ color: 'var(--text2)' }}><PencilLine size={14} />都度入力</p>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handleDragEnd(e, variable)}>
              <SortableContext items={variable.map(r => r.id)} strategy={rectSortingStrategy}>
                <div className="flex flex-col gap-3 md:grid md:grid-cols-2 md:items-start">
                  {variable.map(rec => (
                    <SortableCard key={rec.id} id={rec.id}>
                      {handle => (
                        <div className="rounded-2xl border p-4"
                          style={{ backgroundColor: 'var(--bg2)', borderColor: rec.id === highlightId ? 'var(--accent)' : 'var(--border)', opacity: rec.is_active ? 1 : 0.6 }}>
                          <div className="flex items-start gap-2">
                            {handle}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between mb-3">
                                <div>
                                  <p className="font-medium" style={{ color: 'var(--text)' }}>{rec.name}{!rec.is_active && <span className="text-xs ml-2 px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg3)', color: 'var(--text3)' }}>停止中</span>}</p>
                                  <p className="text-xs mt-0.5" style={{ color: 'var(--text3)' }}>
                                    {rec.frequency === 'monthly' ? '毎月' : '毎年'}{rec.day_of_month}日ごろ ・ {rec.accounts?.name} ・ {rec.payment_methods?.name}
                                  </p>
                                </div>
                                <span className="text-xs px-2 py-1 rounded-lg shrink-0 ml-2" style={{ backgroundColor: 'var(--bg3)', color: 'var(--text3)' }}>都度入力</span>
                              </div>
                              <div className="flex items-center gap-2 mb-2">
                                <span className="text-sm" style={{ color: 'var(--text3)' }}>¥</span>
                                <input type="text" inputMode="numeric" value={execAmounts[rec.id] ? Number(execAmounts[rec.id]).toLocaleString() : ''} onChange={e => setExecAmounts(prev => ({ ...prev, [rec.id]: e.target.value.replace(/[^0-9]/g, '') }))}
                                  placeholder={rec.frequency === 'yearly' ? '今年の金額を入力' : '今月の金額を入力'} disabled={!rec.is_active}
                                  className="flex-1 rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40 disabled:opacity-40"
                                  style={inputStyle} />
                              </div>
                              {renderButtons(rec, true)}
                            </div>
                          </div>
                        </div>
                      )}
                    </SortableCard>
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}

        {/* 振替 */}
        {transfers.length > 0 && (
          <div>
            <p className="text-xs font-semibold mb-2 px-1" style={{ color: 'var(--text2)' }}>↔️ 振替</p>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handleDragEnd(e, transfers)}>
              <SortableContext items={transfers.map(r => r.id)} strategy={rectSortingStrategy}>
                <div className="flex flex-col gap-3 md:grid md:grid-cols-2 md:items-start">
                  {transfers.map(rec => (
                    <SortableCard key={rec.id} id={rec.id}>
                      {handle => (
                        <div className="rounded-2xl border p-4"
                          style={{ backgroundColor: 'var(--bg2)', borderColor: rec.id === highlightId ? 'var(--accent)' : 'var(--border)', opacity: rec.is_active ? 1 : 0.6 }}>
                          <div className="flex items-start gap-2">
                            {handle}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between mb-1">
                                <div>
                                  <p className="font-medium" style={{ color: 'var(--text)' }}>{rec.name}{!rec.is_active && <span className="text-xs ml-2 px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg3)', color: 'var(--text3)' }}>停止中</span>}</p>
                                  <p className="text-xs mt-0.5" style={{ color: 'var(--text3)' }}>
                                    {rec.frequency === 'monthly' ? '毎月' : '毎年'}{rec.day_of_month}日 ・ {rec.payment_methods?.name} → {rec.accounts?.name}
                                  </p>
                                </div>
                                {rec.amount > 0
                                  ? <p className="font-bold shrink-0 ml-2" style={{ color: 'var(--accent)' }}>¥{rec.amount.toLocaleString()}</p>
                                  : <span className="text-xs px-2 py-1 rounded-lg shrink-0 ml-2" style={{ backgroundColor: 'var(--bg3)', color: 'var(--text3)' }}>都度入力</span>
                                }
                              </div>
                              {isVariable(rec) && (
                                <div className="flex items-center gap-2 my-2">
                                  <span className="text-sm" style={{ color: 'var(--text3)' }}>¥</span>
                                  <input type="number" value={execAmounts[rec.id] ?? ''}
                                    onChange={e => setExecAmounts(prev => ({ ...prev, [rec.id]: e.target.value }))}
                                    placeholder={rec.frequency === 'yearly' ? '今年の金額を入力' : '今月の金額を入力'} disabled={!rec.is_active}
                                    className="flex-1 rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40 disabled:opacity-40"
                                    style={inputStyle} />
                                </div>
                              )}
                              {renderButtons(rec, isVariable(rec))}
                            </div>
                          </div>
                        </div>
                      )}
                    </SortableCard>
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}

        </>}
      </main>
    </Page>
  )
}
