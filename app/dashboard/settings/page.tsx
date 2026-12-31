'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { THEMES, useTheme, type ThemeId } from '@/lib/theme'
import { FONT_SIZE_OPTIONS, applyFontSize, getStoredFontSize, type FontSizeId } from '@/lib/fontSize'
import { Page, Header, Card, Btn, Input, Select } from '@/components/ui'
import { useHousehold } from '@/lib/household'
import { notifyDataChanged } from '@/lib/events'
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext, rectSortingStrategy, useSortable, arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Banknote, Smartphone, Landmark, Package, CreditCard, FileText, Pin, PinOff,
  ListPlus, History, RefreshCw, Bell, Wallet, TrendingUp, Palette, ChevronUp, ChevronDown, Type,
} from 'lucide-react'

type CostType = '固定費' | '生活費' | '特別費'
type IncomeType = '定期収入' | '臨時収入'
type Account = { id: string; name: string; type: string; display_order: number; is_fixed?: boolean; is_deduction?: boolean; cost_type?: CostType; income_type?: IncomeType }
type PaymentMethod = { id: string; name: string; kind: string; account_id: string; closing_day?: number | null; payment_day?: number | null; sort_index?: number; debit_pm_id?: string }
type Recurring = { id: string; name: string; amount: number; is_active: boolean }

const KIND_LABELS: Record<string, string> = {
  cash: '現金', emoney: '電子マネー', bank: '銀行口座', other: 'その他', credit_card: 'クレジットカード', other_liability: 'その他',
}
const KIND_ICONS: Record<string, typeof Banknote> = {
  cash: Banknote, emoney: Smartphone, bank: Landmark, other: Package, credit_card: CreditCard, other_liability: FileText,
}

function SortableItem({ id, children }: { id: string; children: (handle: React.ReactNode) => React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1, zIndex: isDragging ? 10 : undefined }
  const handle = (
    <button type="button" {...attributes} {...listeners} aria-label="ドラッグして並び替え" title="ドラッグして並び替え"
      className="cursor-grab active:cursor-grabbing touch-none select-none shrink-0 flex items-center justify-center rounded-lg"
      style={{ color: 'var(--text3)', fontSize: 20, lineHeight: 1, width: 44, height: 44, minWidth: 44, minHeight: 44, margin: '-6px 0 -6px -8px' }}>≡</button>
  )
  return <div ref={setNodeRef} style={style}>{children(handle)}</div>
}

const TYPE_CONFIG: Record<string, { label: string; color: string }> = {
  expense: { label: '支出科目', color: '#ef4444' },
  income:  { label: '収入科目', color: '#22c55e' },
}

export default function SettingsPage() {
  const router = useRouter()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([])
  const [recurrings, setRecurrings] = useState<Recurring[]>([])
  const [newAccountName, setNewAccountName] = useState('')
  const [newAccountType, setNewAccountType] = useState('expense')
  const [newAccountCostType, setNewAccountCostType] = useState<CostType>('生活費')
  const [newAccountIncomeType, setNewAccountIncomeType] = useState<IncomeType>('定期収入')
  const [newAccountDeduction, setNewAccountDeduction] = useState(false)
  const [newPmName, setNewPmName] = useState('')
  const [newPmKind, setNewPmKind] = useState('cash')
  const [newClosingDay, setNewClosingDay] = useState('25')
  const [newPaymentDay, setNewPaymentDay] = useState('10')
  const [newDebitPmId, setNewDebitPmId] = useState('')
  const [pmError, setPmError] = useState('')
  const [tab, setTab] = useState<'accounts' | 'payments' | 'theme' | 'opening' | 'alert' | 'muse' | 'fontsize'>('accounts')
  const [view, setView] = useState<'menu' | 'tabs'>('menu')
  // どのメニュー項目から来たかで、タブバーに出す項目を絞る
  const [tabScope, setTabScope] = useState<string[]>(['accounts', 'payments', 'opening', 'theme', 'alert'])
  // 支払い方法タブの中身を「資産科目」（現金・銀行など）と「クレジットカード」で分けて表示する
  const [pmScope, setPmScope] = useState<'asset' | 'credit'>('asset')
  const [pinnedIds, setPinnedIds] = useState<string[]>([])
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editingAccountName, setEditingAccountName] = useState('')

  useEffect(() => {
    setPinnedIds(JSON.parse(localStorage.getItem('pinned_accounts') ?? '[]'))
    setRecurringAlertDays(Number(localStorage.getItem('alert_recurring_days') ?? 7))
    setRecurringUrgentDays(Number(localStorage.getItem('alert_recurring_urgent') ?? 1))
    setCreditAlertDays(Number(localStorage.getItem('alert_credit_days') ?? 7))
    setCreditUrgentDays(Number(localStorage.getItem('alert_credit_urgent') ?? 1))
  }, [])

  const togglePin = (id: string) => {
    const next = pinnedIds.includes(id) ? pinnedIds.filter(p => p !== id) : [...pinnedIds, id]
    setPinnedIds(next)
    localStorage.setItem('pinned_accounts', JSON.stringify(next))
  }
  const [recurringAlertDays, setRecurringAlertDays] = useState(7)
  const [recurringUrgentDays, setRecurringUrgentDays] = useState(1)
  const [creditAlertDays, setCreditAlertDays] = useState(7)
  const [creditUrgentDays, setCreditUrgentDays] = useState(1)
  const { themeId, setThemeId } = useTheme()
  const [fontSize, setFontSizeState] = useState<FontSizeId>('standard')
  useEffect(() => { setFontSizeState(getStoredFontSize()) }, [])
  const changeFontSize = (id: FontSizeId) => {
    applyFontSize(id)
    setFontSizeState(id)
  }
  const { householdId, inviteCode, members, joinHousehold } = useHousehold()
  const [joinCode, setJoinCode] = useState('')
  const [joinError, setJoinError] = useState('')
  const [joinSuccess, setJoinSuccess] = useState(false)
  const [joining, setJoining] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
      else if (householdId) fetchData()
    })
    // householdId が決まってから取得する。複数世帯に属していると
    // RLSで見える全世帯の科目が混ざり、同名の現金などが重複して見えるため、
    // 合言葉APIと同じ「一番古い世帯」だけに絞る。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, householdId])

  const fetchData = async () => {
    if (!householdId) return
    const { data: accs } = await supabase.from('accounts').select('*').eq('household_id', householdId).order('display_order').order('created_at')
    if (accs) setAccounts(accs)
    const { data: pms } = await supabase.from('payment_methods').select('*').eq('household_id', householdId).order('created_at')
    if (pms) {
      // 並び替えを保存した科目（display_order が資産2000番台／負債3000番台）が
      // あれば、その順番を優先する（別の端末で並び替えた場合も反映される）。
      // まだ並び替えていない場合は従来どおりこの端末の保存順を使う。
      const orderByAccount = new Map((accs ?? []).map((a: Account) => [a.id, a.display_order]))
      const hasSavedBand = pms.some((p: PaymentMethod) => (orderByAccount.get(p.account_id) ?? 0) >= 2000)
      const savedOrder: string[] = JSON.parse(localStorage.getItem('pm_order') ?? '[]')
      if (hasSavedBand) {
        const savedIdx = new Map(savedOrder.map((id, i) => [id, i]))
        const bandKey = (p: PaymentMethod) => {
          const d = orderByAccount.get(p.account_id)
          return typeof d === 'number' && d >= 2000 ? d : 100000 + (savedIdx.get(p.id) ?? 9999)
        }
        setPaymentMethods([...pms].sort((a: PaymentMethod, b: PaymentMethod) => bandKey(a) - bandKey(b)))
      } else if (savedOrder.length > 0) {
        const map = Object.fromEntries(pms.map((p: PaymentMethod) => [p.id, p]))
        const ordered = [
          ...savedOrder.filter(id => map[id]).map(id => map[id]),
          ...pms.filter((p: PaymentMethod) => !savedOrder.includes(p.id)),
        ]
        setPaymentMethods(ordered)
      } else {
        setPaymentMethods(pms)
      }
    }
    const { data: recs } = await supabase.from('recurring_transactions').select('id, name, amount, is_active').eq('household_id', householdId).order('created_at')
    if (recs) setRecurrings(recs)
  }

  const handleJoin = async () => {
    if (!joinCode.trim()) return
    setJoining(true); setJoinError('')
    const { error } = await joinHousehold(joinCode)
    if (error) setJoinError(error)
    else { setJoinSuccess(true); setJoinCode('') }
    setJoining(false)
  }

  const addAccount = async () => {
    if (!newAccountName.trim()) return
    const { error } = await supabase.from('accounts').insert({
      name: newAccountName.trim(), type: newAccountType, display_order: accounts.length, household_id: householdId,
      cost_type: newAccountType === 'expense' ? newAccountCostType : null,
      income_type: newAccountType === 'income' ? newAccountIncomeType : null,
      is_fixed: newAccountType === 'expense' ? newAccountCostType === '固定費' : false,
      is_deduction: newAccountType === 'expense' ? newAccountDeduction : false,
    })
    if (error) { alert('科目を追加できませんでした。通信状態を確認して、もう一度お試しください。'); return }
    setNewAccountName('')
    setNewAccountCostType('生活費')
    setNewAccountIncomeType('定期収入')
    setNewAccountDeduction(false)
    fetchData()
  }

  const deleteAccount = async (id: string) => {
    const target = accounts.find(a => a.id === id)
    const name = target?.name ?? 'この科目'
    if (!confirm(`科目「${name}」を削除しますか？\n\n・過去の取引で使われている科目は、削除できない場合があります（その場合、取引はそのまま残ります）。\n・削除できた場合、元に戻すことはできません。`)) return
    const { error } = await supabase.from('accounts').delete().eq('id', id)
    if (error) {
      alert(`科目「${name}」を削除できませんでした。過去の取引で使われている科目は削除できないことがあります。`)
      return
    }
    fetchData()
  }

  const startEditAccountName = (acc: Account) => {
    setEditingAccountId(acc.id)
    setEditingAccountName(acc.name)
  }

  const saveAccountName = async (id: string) => {
    const name = editingAccountName.trim()
    setEditingAccountId(null)
    if (!name) return
    const target = accounts.find(a => a.id === id)
    if (target && target.name === name) return
    setAccounts(prev => prev.map(a => a.id === id ? { ...a, name } : a))
    const { error } = await supabase.from('accounts').update({ name }).eq('id', id)
    if (error) { alert('保存できませんでした。通信状態を確認して、もう一度お試しください。'); fetchData() }
  }

  const setAccountCostType = async (acc: Account, next: CostType) => {
    setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, cost_type: next, is_fixed: next === '固定費' } : a))
    const { error } = await supabase.from('accounts').update({ cost_type: next, is_fixed: next === '固定費' }).eq('id', acc.id)
    if (error) {
      alert('保存できませんでした。通信状態を確認して、もう一度お試しください。')
      setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, cost_type: acc.cost_type, is_fixed: acc.is_fixed } : a))
    }
  }

  const setAccountIncomeType = async (acc: Account, next: IncomeType) => {
    setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, income_type: next } : a))
    const { error } = await supabase.from('accounts').update({ income_type: next }).eq('id', acc.id)
    if (error) {
      alert('保存できませんでした。通信状態を確認して、もう一度お試しください。')
      setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, income_type: acc.income_type } : a))
    }
  }

  const toggleAccountDeduction = async (acc: Account) => {
    const next = !acc.is_deduction
    setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, is_deduction: next } : a))
    const { error } = await supabase.from('accounts').update({ is_deduction: next }).eq('id', acc.id)
    if (error) {
      alert('保存できませんでした。通信状態を確認して、もう一度お試しください。')
      setAccounts(prev => prev.map(a => a.id === acc.id ? { ...a, is_deduction: !next } : a))
    }
  }

  const addPaymentMethod = async () => {
    if (!newPmName.trim()) return
    setPmError('')
    const accountType = (newPmKind === 'credit_card' || newPmKind === 'other_liability') ? 'liability' : 'asset'
    const { data: acc, error: accError } = await supabase
      .from('accounts').insert({ name: newPmName.trim(), type: accountType, display_order: 99, household_id: householdId }).select().single()
    if (accError) { setPmError('登録できませんでした。通信状態を確認して、もう一度お試しください。'); return }
    if (acc) {
      const { data: pm, error: pmInsertError } = await supabase.from('payment_methods').insert({
        name: newPmName.trim(), kind: newPmKind, account_id: acc.id, household_id: householdId,
        closing_day: newPmKind === 'credit_card' ? Number(newClosingDay) : null,
        payment_day: newPmKind === 'credit_card' ? Number(newPaymentDay) : null,
      }).select().single()
      if (pmInsertError) {
        await supabase.from('accounts').delete().eq('id', acc.id)
        setPmError('登録できませんでした。通信状態を確認して、もう一度お試しください。')
        return
      }
      if (pm && newPmKind === 'credit_card' && newDebitPmId) {
        const { error: debitError } = await supabase.from('payment_methods').update({ debit_pm_id: newDebitPmId }).eq('id', pm.id)
        if (debitError) setPmError('引き落とし口座を設定できませんでした。もう一度お試しください。')
      }
    }
    setNewPmName('')
    setNewDebitPmId('')
    fetchData()
  }

  const deletePaymentMethod = async (id: string, accountId: string) => {
    const target = paymentMethods.find(pm => pm.id === id)
    const name = target?.name ?? 'この支払い方法'
    if (!confirm(`「${name}」を削除しますか？\n\n・入力時の支払い方法の選択肢から消えます。\n・過去の取引で使われている場合、取引と科目はそのまま残ります。使われていない場合は、紐づく科目も一緒に削除されます。\n・削除すると元に戻すことはできません。`)) return
    const { error } = await supabase.from('payment_methods').delete().eq('id', id)
    if (error) { setPmError('削除できませんでした。過去の取引で使われている場合は削除できないことがあります。'); return }
    // 使用履歴（仕訳）が無い場合のみ、紐づく勘定科目も一緒に削除する
    // （履歴があるものを消すと過去の取引が壊れるので、未使用の科目が繰越残高などに残らないようにする範囲に留める）
    const { count } = await supabase.from('journal_entries').select('id', { count: 'exact', head: true }).eq('account_id', accountId)
    if (!count) {
      await supabase.from('accounts').delete().eq('id', accountId)
    }
    fetchData()
  }

  const expenseAccounts = accounts.filter(a => a.type === 'expense')
  const incomeAccounts = accounts.filter(a => a.type === 'income')
  const assetAccounts = accounts.filter(a => a.type === 'asset')
  const liabilityAccounts = accounts.filter(a => a.type === 'liability')

  const [openingBalances, setOpeningBalances] = useState<Record<string, string>>({})
  const [openingSaving, setOpeningSaving] = useState(false)
  const [openingSaved, setOpeningSaved] = useState(false)

  // 既存の繰越仕訳を読み込む
  const fetchOpeningBalances = async () => {
    if (!householdId) return
    const { data } = await supabase
      .from('journal_entries')
      .select('account_id, debit_amount, credit_amount, transactions!inner(description, household_id)')
      .eq('transactions.description', '繰越残高')
      .eq('transactions.household_id', householdId)
    if (data) {
      const map: Record<string, string> = {}
      data.forEach((e: any) => {
        if (e.debit_amount > 0) map[e.account_id] = String(e.debit_amount)   // 資産
        if (e.credit_amount > 0) map[e.account_id] = String(e.credit_amount) // 負債
      })
      setOpeningBalances(map)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab === 'opening') fetchOpeningBalances() }, [tab, householdId])

  const saveOpeningBalances = async () => {
    if (!confirm('繰越残高を保存しますか？\n\n今登録されている繰越残高はすべて消えて、この画面の入力内容に置き換わります。空欄・0円の口座は繰越残高なしになります。')) return
    setOpeningSaving(true)
    setOpeningSaved(false)
    const fail = () => {
      setOpeningSaving(false)
      alert('繰越残高を保存できませんでした。一部だけ置き換わっている可能性があるので、この画面を開き直して内容を確認してください。')
      fetchOpeningBalances()
    }
    const { data: { session } } = await supabase.auth.getSession()
    if (!session || !householdId) { setOpeningSaving(false); alert('ログイン状態を確認できませんでした。もう一度お試しください。'); return }

    // 既存の繰越仕訳をすべて削除してから再登録（現在の世帯の分だけ。
    // 他世帯の繰越残高まで消さない）
    const { data: oldTxns, error: oldError } = await supabase
      .from('transactions').select('id').eq('description', '繰越残高').eq('household_id', householdId)
    if (oldError) { fail(); return }
    if (oldTxns && oldTxns.length > 0) {
      const ids = oldTxns.map((t: any) => t.id)
      const { error: delEntriesError } = await supabase.from('journal_entries').delete().in('transaction_id', ids)
      if (delEntriesError) { fail(); return }
      const { error: delTxnsError } = await supabase.from('transactions').delete().in('id', ids)
      if (delTxnsError) { fail(); return }
    }

    // 金額が入力されている口座のみ登録
    const liabilityIds = new Set(liabilityAccounts.map(a => a.id))
    const currentAccountIds = new Set([...assetAccounts, ...liabilityAccounts].map(a => a.id))
    for (const [accountId, amtStr] of Object.entries(openingBalances)) {
      if (!currentAccountIds.has(accountId)) continue
      const amt = Number(amtStr)
      if (!amt || amt <= 0) continue
      const { data: txn, error: txnError } = await supabase.from('transactions')
        .insert({ date: '2000-01-01', description: '繰越残高', created_by: session.user.id, household_id: householdId })
        .select().single()
      if (txnError || !txn) { fail(); return }
      const isLiability = liabilityIds.has(accountId)
      const { error: entryError } = await supabase.from('journal_entries').insert([
        // 資産: 借方に入れる / 負債: 貸方に入れる（残高増加の方向）
        {
          transaction_id: txn.id, account_id: accountId,
          debit_amount: isLiability ? 0 : amt,
          credit_amount: isLiability ? amt : 0,
        },
      ])
      if (entryError) { fail(); return }
    }
    setOpeningSaving(false)
    notifyDataChanged()
    setOpeningSaved(true)
    setTimeout(() => setOpeningSaved(false), 2000)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  )

  const saveAccountOrder = async (type: string, reordered: Account[]) => {
    // 区分ごとに帯を分ける（区分同士で同じ display_order になると
    // 再読み込み時の並びが不定になるため）
    const base = type === 'income' ? 1000 : type === 'asset' ? 2000 : type === 'liability' ? 3000 : 0
    const previous = accounts
    // optimistic update
    setAccounts(prev => {
      const others = prev.filter(a => a.type !== type)
      return [...others, ...reordered.map((a, i) => ({ ...a, display_order: base + i }))]
    })
    // DB更新。現在の世帯の科目だけを対象にし、失敗したら元に戻して知らせる
    // （黙って戻ると「変わらない」に見える）
    const results = await Promise.all(reordered.map((a, i) => {
      const q = supabase.from('accounts').update({ display_order: base + i }).eq('id', a.id)
      return householdId ? q.eq('household_id', householdId) : q
    }))
    if (results.some(r => r.error)) {
      setAccounts(previous)
      alert('並び順を保存できませんでした。通信状態を確認して、もう一度お試しください。')
    }
  }

  const handleAccountDragEnd = async (event: DragEndEvent, type: string) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const list = accounts.filter(a => a.type === type)
    const oldIdx = list.findIndex(a => a.id === active.id)
    const newIdx = list.findIndex(a => a.id === over.id)
    if (oldIdx < 0 || newIdx < 0) return
    await saveAccountOrder(type, arrayMove(list, oldIdx, newIdx))
  }

  // ドラッグが難しいスマホ向けの確実な並び替え（↑↓ボタン）
  const moveAccount = async (acc: Account, type: string, dir: -1 | 1) => {
    const list = accounts.filter(a => a.type === type)
    const idx = list.findIndex(a => a.id === acc.id)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= list.length) return
    await saveAccountOrder(type, arrayMove(list, idx, target))
  }

  const moveButtons = (acc: Account, type: string, idx: number, total: number) => (
    <span className="flex items-center gap-1 shrink-0">
      <button type="button" onClick={() => moveAccount(acc, type, -1)} disabled={idx === 0}
        aria-label={`${acc.name}を上へ`} title="上へ"
        className="flex items-center justify-center rounded-lg border disabled:opacity-30"
        style={{ width: 40, height: 36, borderColor: 'var(--border)', color: 'var(--text2)', backgroundColor: 'var(--bg3)' }}>
        <ChevronUp size={18} />
      </button>
      <button type="button" onClick={() => moveAccount(acc, type, 1)} disabled={idx === total - 1}
        aria-label={`${acc.name}を下へ`} title="下へ"
        className="flex items-center justify-center rounded-lg border disabled:opacity-30"
        style={{ width: 40, height: 36, borderColor: 'var(--border)', color: 'var(--text2)', backgroundColor: 'var(--bg3)' }}>
        <ChevronDown size={18} />
      </button>
    </span>
  )

  // 資産科目・負債科目（クレジットカード等）の並び替え。
  // 種類（現金・銀行など）の中での順番を変え、紐づく科目の display_order に
  // 保存するので、資産・収支画面や月次レポートにも反映される。
  // 保存に失敗したら元の順番に戻して知らせる。
  const ASSET_KIND_ORDER = ['cash', 'bank', 'emoney', 'other']
  const LIABILITY_KIND_ORDER = ['credit_card', 'other_liability']
  const savePmOrder = async (nextPms: PaymentMethod[], kind: string) => {
    const isLiability = LIABILITY_KIND_ORDER.includes(kind)
    const type = isLiability ? 'liability' : 'asset'
    const kindOrder = isLiability ? LIABILITY_KIND_ORDER : ASSET_KIND_ORDER
    const previousPms = paymentMethods
    const previousAccounts = accounts
    const previousSavedOrder = localStorage.getItem('pm_order')
    setPaymentMethods(nextPms)
    localStorage.setItem('pm_order', JSON.stringify(nextPms.map(p => p.id)))
    // 種類の並び順に沿って、その区分の科目すべてに順番を振り直す
    // （支払方法に紐づいていない科目は末尾に今の順番のまま置く）
    const accountById = new Map(accounts.map(a => [a.id, a]))
    const orderedAccounts: Account[] = []
    const seen = new Set<string>()
    for (const k of kindOrder) {
      for (const pm of nextPms.filter(p => p.kind === k)) {
        const acc = accountById.get(pm.account_id)
        if (acc && acc.type === type && !seen.has(acc.id)) {
          orderedAccounts.push(acc)
          seen.add(acc.id)
        }
      }
    }
    for (const acc of accounts.filter(a => a.type === type)) {
      if (!seen.has(acc.id)) orderedAccounts.push(acc)
    }
    const base = isLiability ? 3000 : 2000
    setAccounts(prev => {
      const others = prev.filter(a => a.type !== type)
      return [...others, ...orderedAccounts.map((a, i) => ({ ...a, display_order: base + i }))]
    })
    const results = await Promise.all(orderedAccounts.map((a, i) => {
      const q = supabase.from('accounts').update({ display_order: base + i }).eq('id', a.id)
      return householdId ? q.eq('household_id', householdId) : q
    }))
    if (results.some(r => r.error)) {
      setPaymentMethods(previousPms)
      setAccounts(previousAccounts)
      if (previousSavedOrder === null) localStorage.removeItem('pm_order')
      else localStorage.setItem('pm_order', previousSavedOrder)
      alert('並び順を保存できませんでした。通信状態を確認して、もう一度お試しください。')
    }
  }

  const reorderPmWithinKind = async (kind: string, oldIdx: number, newIdx: number) => {
    const kindItems = paymentMethods.filter(p => p.kind === kind)
    if (oldIdx < 0 || newIdx < 0 || oldIdx >= kindItems.length || newIdx >= kindItems.length || oldIdx === newIdx) return
    const reordered = arrayMove(kindItems, oldIdx, newIdx)
    let i = 0
    const nextPms = paymentMethods.map(p => (p.kind === kind ? reordered[i++] : p))
    await savePmOrder(nextPms, kind)
  }

  const handlePmDragEnd = async (event: DragEndEvent, kind: string) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const kindItems = paymentMethods.filter(p => p.kind === kind)
    const oldIdx = kindItems.findIndex(p => p.id === active.id)
    const newIdx = kindItems.findIndex(p => p.id === over.id)
    await reorderPmWithinKind(kind, oldIdx, newIdx)
  }

  // ドラッグが難しいスマホ向けの確実な並び替え（↑↓ボタン）
  const movePmButtons = (pm: PaymentMethod, idx: number, total: number) => (
    <span className="flex items-center gap-1 shrink-0">
      <button type="button" onClick={() => reorderPmWithinKind(pm.kind, idx, idx - 1)} disabled={idx === 0}
        aria-label={`${pm.name}を上へ`} title="上へ"
        className="flex items-center justify-center rounded-lg border disabled:opacity-30"
        style={{ width: 40, height: 36, borderColor: 'var(--border)', color: 'var(--text2)', backgroundColor: 'var(--bg3)' }}>
        <ChevronUp size={18} />
      </button>
      <button type="button" onClick={() => reorderPmWithinKind(pm.kind, idx, idx + 1)} disabled={idx === total - 1}
        aria-label={`${pm.name}を下へ`} title="下へ"
        className="flex items-center justify-center rounded-lg border disabled:opacity-30"
        style={{ width: 40, height: 36, borderColor: 'var(--border)', color: 'var(--text2)', backgroundColor: 'var(--bg3)' }}>
        <ChevronDown size={18} />
      </button>
    </span>
  )

  const [apiKeys, setApiKeys] = useState<{ id: string; label: string; created_at: string; revoked_at: string | null }[]>([])
  const [issuedKey, setIssuedKey] = useState('')
  const [apiKeyError, setApiKeyError] = useState('')
  const apiKeyHeaders = async () => {
    const { data: { session } } = await supabase.auth.getSession()
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` }
  }
  const fetchApiKeys = async () => {
    try {
      const res = await fetch('/api/api-keys', { headers: await apiKeyHeaders() })
      const json = await res.json()
      if (!res.ok) { setApiKeyError(json.error ?? '取得できませんでした'); return }
      setApiKeys(json.keys ?? []); setApiKeyError('')
    } catch { setApiKeyError('取得できませんでした') }
  }
  const issueApiKey = async () => {
    try {
      const res = await fetch('/api/api-keys', { method: 'POST', headers: await apiKeyHeaders(), body: JSON.stringify({ label: 'Muse連携' }) })
      const json = await res.json()
      if (!res.ok) { setApiKeyError(json.error ?? '発行できませんでした'); return }
      setIssuedKey(json.key); setApiKeyError(''); fetchApiKeys()
    } catch { setApiKeyError('発行できませんでした') }
  }
  const revokeApiKey = async (id: string) => {
    await fetch('/api/api-keys', { method: 'DELETE', headers: await apiKeyHeaders(), body: JSON.stringify({ id }) })
    fetchApiKeys()
  }

  const tabs = [
    { id: 'accounts', label: '費用科目' },
    { id: 'payments', label: '資産科目' },
    { id: 'opening', label: '繰越残高' },
    { id: 'theme', label: 'テーマ' },
    { id: 'fontsize', label: '文字の大きさ' },
    { id: 'alert', label: 'アラート' },
    { id: 'muse', label: 'Muse連携' },
  ] as const

  const openTab = (t: typeof tab, scope: string[], pScope: 'asset' | 'credit' = 'asset') => {
    setTab(t); setTabScope(scope); setPmScope(pScope); setView('tabs')
  }
  const menuItems = [
    { icon: ListPlus, label: '勘定科目追加', onClick: () => { setNewPmKind('cash'); openTab('accounts', ['accounts', 'payments'], 'asset') } },
    { icon: History, label: '繰越残高管理', onClick: () => openTab('opening', ['opening']) },
    { icon: CreditCard, label: 'クレジットカード設定', onClick: () => { setNewPmKind('credit_card'); openTab('payments', ['payments'], 'credit') } },
    { icon: RefreshCw, label: '定期支払設定', onClick: () => router.push('/dashboard/recurring') },
    { icon: Bell, label: 'アラート管理', onClick: () => openTab('alert', ['alert']) },
    { icon: Wallet, label: '予算管理', onClick: () => router.push('/dashboard/budget') },
    { icon: TrendingUp, label: '投資管理', onClick: () => router.push('/dashboard/investments') },
    { icon: Palette, label: 'テーマカラー', onClick: () => openTab('theme', ['theme']) },
    { icon: Type, label: '文字の大きさ', onClick: () => openTab('fontsize', ['fontsize']) },
    { icon: Wallet, label: 'Muse連携（合言葉）', onClick: () => { openTab('muse', ['muse']); fetchApiKeys() } },
  ]
  const visibleTabs = tabs
    .filter(t => tabScope.includes(t.id))
    .map(t => t.id === 'payments' ? { ...t, label: pmScope === 'credit' ? 'クレジットカード' : '資産科目' } : t)

  if (view === 'menu') {
    return (
      <Page>
        <Header title="設定" backPath="/dashboard" />
        <main className="max-w-lg md:max-w-2xl mx-auto p-4">
          <div className="rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg2)' }}>
            {menuItems.map((item, i) => {
              const Icon = item.icon
              return (
                <button
                  key={item.label}
                  onClick={item.onClick}
                  className="w-full px-4 py-3.5 flex items-center gap-3 active:opacity-70 transition-opacity"
                  style={{ borderTop: i > 0 ? '1px solid var(--border)' : 'none' }}
                >
                  <Icon size={18} className="shrink-0" style={{ color: 'var(--text2)' }} strokeWidth={2} />
                  <span className="flex-1 min-w-0 text-left text-sm font-medium break-words" style={{ color: 'var(--text)' }}>{item.label}</span>
                  <span className="text-sm" style={{ color: 'var(--text3)' }}>›</span>
                </button>
              )
            })}
          </div>
        </main>
      </Page>
    )
  }

  return (
    <Page>
      <Header title={visibleTabs.length === 1 ? visibleTabs[0].label : '設定'} onBack={() => setView('menu')} />

      {/* タブ（絞り込んだ結果1つしかない場合は切り替えの必要がないので出さない） */}
      {visibleTabs.length > 1 && (
        <div className="flex border-b" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
          {visibleTabs.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className="flex-1 min-w-0 px-1 py-3 text-xs font-medium transition-colors"
              style={{ color: tab === t.id ? 'var(--accent)' : 'var(--text3)', borderBottom: tab === t.id ? '2px solid var(--accent)' : '2px solid transparent' }}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      <main className="max-w-lg md:max-w-2xl mx-auto p-4 flex flex-col gap-4">

        {/* 費用科目 */}
        {tab === 'accounts' && (
          <>
            <Card>
              <p className="text-xs font-medium mb-3" style={{ color: 'var(--text2)' }}>新しい科目を追加</p>
              <div className="flex gap-2 mb-2">
                <Select value={newAccountType} onChange={setNewAccountType}>
                  <option value="expense">支出</option>
                  <option value="income">収入</option>
                </Select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newAccountName}
                  onChange={e => setNewAccountName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && addAccount()}
                  placeholder="食費、給与..."
                  className="flex-1 min-w-0 rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40"
                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}
                />
                <Btn onClick={addAccount} className="shrink-0 whitespace-nowrap">追加</Btn>
              </div>
              {newAccountType === 'expense' && (
                <>
                  <div className="flex gap-2 mt-2">
                    {(['固定費', '生活費', '特別費'] as const).map(ct => (
                      <button key={ct} type="button" onClick={() => setNewAccountCostType(ct)}
                        className="flex-1 min-w-0 rounded-lg border px-1 py-1.5 text-xs font-medium"
                        style={{ backgroundColor: newAccountCostType === ct ? 'var(--accent)' : 'var(--bg3)', color: newAccountCostType === ct ? '#fff' : 'var(--text2)', borderColor: 'var(--border)' }}>
                        {ct}
                      </button>
                    ))}
                  </div>
                  <button type="button" onClick={() => setNewAccountDeduction(!newAccountDeduction)}
                    className="w-full rounded-lg border py-1.5 text-xs font-medium mt-2"
                    style={{ backgroundColor: newAccountDeduction ? 'var(--accent)' : 'var(--bg3)', color: newAccountDeduction ? '#fff' : 'var(--text2)', borderColor: 'var(--border)' }}>
                    {newAccountDeduction ? '✓ 収入の控除科目にする' : '収入の控除科目にする'}
                  </button>
                </>
              )}
              {newAccountType === 'income' && (
                <div className="flex gap-2 mt-2">
                  {(['定期収入', '臨時収入'] as const).map(it => (
                    <button key={it} type="button" onClick={() => setNewAccountIncomeType(it)}
                      className="flex-1 min-w-0 rounded-lg border px-1 py-1.5 text-xs font-medium"
                      style={{ backgroundColor: newAccountIncomeType === it ? 'var(--accent)' : 'var(--bg3)', color: newAccountIncomeType === it ? '#fff' : 'var(--text2)', borderColor: 'var(--border)' }}>
                      {it}
                    </button>
                  ))}
                </div>
              )}
            </Card>

            {/* 支出科目 */}
            <div>
              <p className="text-xs font-semibold mb-1 px-1" style={{ color: '#ef4444' }}>支出科目</p>
              <p className="text-xs mb-2 px-1" style={{ color: 'var(--text3)' }}>≡をドラッグ、または↑↓ボタンで並び替えできます</p>
              {expenseAccounts.length === 0 ? (
                <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>まだありません</p>
              ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handleAccountDragEnd(e, 'expense')}>
                  <SortableContext items={expenseAccounts.map(a => a.id)} strategy={rectSortingStrategy}>
                    <div className="flex flex-col gap-1.5 md:grid md:grid-cols-2 md:items-start">
                      {expenseAccounts.map((acc, accIdx) => (
                        <SortableItem key={acc.id} id={acc.id}>
                          {handle => (
                            <div className="rounded-xl border px-3 py-2.5 flex flex-col gap-1.5"
                              style={{ backgroundColor: 'var(--bg2)', borderColor: pinnedIds.includes(acc.id) ? 'var(--accent)' : 'var(--border)' }}>
                            <div className="flex items-center gap-2">
                              {handle}
                              <span className="w-2 h-2 rounded-full bg-red-500 inline-block shrink-0" />
                              {editingAccountId === acc.id ? (
                                <input
                                  autoFocus
                                  value={editingAccountName}
                                  onChange={e => setEditingAccountName(e.target.value)}
                                  onBlur={() => saveAccountName(acc.id)}
                                  onKeyDown={e => {
                                    if (e.key === 'Enter') saveAccountName(acc.id)
                                    if (e.key === 'Escape') setEditingAccountId(null)
                                  }}
                                  className="text-sm flex-1 min-w-0 rounded-md border px-1.5 py-0.5 outline-none"
                                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--accent)', color: 'var(--text)' }}
                                />
                              ) : (
                                <span onClick={() => startEditAccountName(acc)}
                                  className="text-sm flex-1 min-w-0 break-words cursor-pointer" style={{ color: 'var(--text)' }}>{acc.name}</span>
                              )}
                              <button onClick={() => togglePin(acc.id)} className="px-1 shrink-0" title="ピン留め" style={{ color: pinnedIds.includes(acc.id) ? 'var(--accent)' : 'var(--text3)' }}>
                                {pinnedIds.includes(acc.id) ? <Pin size={15} fill="currentColor" /> : <PinOff size={15} />}
                              </button>
                              <button onClick={() => deleteAccount(acc.id)} className="text-xs opacity-40 hover:opacity-100 shrink-0 whitespace-nowrap" style={{ color: 'var(--text3)' }}>削除</button>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {moveButtons(acc, 'expense', accIdx, expenseAccounts.length)}
                              <button onClick={() => {
                                const order: CostType[] = ['固定費', '生活費', '特別費']
                                const cur = acc.cost_type ?? '生活費'
                                const next = order[(order.indexOf(cur) + 1) % order.length]
                                setAccountCostType(acc, next)
                              }}
                                title="タップで固定費/生活費/特別費を切り替え"
                                className="text-xs rounded-full px-2 py-1 font-medium shrink-0"
                                style={{
                                  backgroundColor: acc.cost_type === '固定費' ? 'var(--accent)' : acc.cost_type === '特別費' ? '#f59e0b' : 'var(--bg3)',
                                  color: acc.cost_type === '固定費' || acc.cost_type === '特別費' ? '#fff' : 'var(--text3)',
                                }}>
                                {acc.cost_type ?? '生活費'}
                              </button>
                              <button onClick={() => toggleAccountDeduction(acc)}
                                className="text-xs rounded-full px-2 py-1 font-medium shrink-0"
                                style={{ backgroundColor: acc.is_deduction ? 'var(--accent)' : 'var(--bg3)', color: acc.is_deduction ? '#fff' : 'var(--text3)' }}>
                                {acc.is_deduction ? '✓ 控除科目' : '控除科目'}
                              </button>
                            </div>
                            </div>
                          )}
                        </SortableItem>
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}
            </div>

            {/* 収入科目 */}
            <div>
              <p className="text-xs font-semibold mb-2 px-1" style={{ color: '#22c55e' }}>収入科目</p>
              {incomeAccounts.length === 0 ? (
                <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>まだありません</p>
              ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handleAccountDragEnd(e, 'income')}>
                  <SortableContext items={incomeAccounts.map(a => a.id)} strategy={rectSortingStrategy}>
                    <div className="flex flex-col gap-1.5 md:grid md:grid-cols-2 md:items-start">
                      {incomeAccounts.map((acc, accIdx) => (
                        <SortableItem key={acc.id} id={acc.id}>
                          {handle => (
                            <div className="rounded-xl border px-3 py-2.5 flex flex-col gap-1.5"
                              style={{ backgroundColor: 'var(--bg2)', borderColor: pinnedIds.includes(acc.id) ? 'var(--accent)' : 'var(--border)' }}>
                            <div className="flex items-center gap-2">
                              {handle}
                              <span className="w-2 h-2 rounded-full bg-green-500 inline-block shrink-0" />
                              {editingAccountId === acc.id ? (
                                <input
                                  autoFocus
                                  value={editingAccountName}
                                  onChange={e => setEditingAccountName(e.target.value)}
                                  onBlur={() => saveAccountName(acc.id)}
                                  onKeyDown={e => {
                                    if (e.key === 'Enter') saveAccountName(acc.id)
                                    if (e.key === 'Escape') setEditingAccountId(null)
                                  }}
                                  className="text-sm flex-1 min-w-0 rounded-md border px-1.5 py-0.5 outline-none"
                                  style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--accent)', color: 'var(--text)' }}
                                />
                              ) : (
                                <span onClick={() => startEditAccountName(acc)}
                                  className="text-sm flex-1 min-w-0 break-words cursor-pointer" style={{ color: 'var(--text)' }}>{acc.name}</span>
                              )}
                              <button onClick={() => togglePin(acc.id)} className="px-1 shrink-0" title="ピン留め" style={{ color: pinnedIds.includes(acc.id) ? 'var(--accent)' : 'var(--text3)' }}>
                                {pinnedIds.includes(acc.id) ? <Pin size={15} fill="currentColor" /> : <PinOff size={15} />}
                              </button>
                              <button onClick={() => deleteAccount(acc.id)} className="text-xs opacity-40 hover:opacity-100 shrink-0 whitespace-nowrap" style={{ color: 'var(--text3)' }}>削除</button>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {moveButtons(acc, 'income', accIdx, incomeAccounts.length)}
                              <button onClick={() => {
                                const order: IncomeType[] = ['定期収入', '臨時収入']
                                const cur = acc.income_type ?? '定期収入'
                                const next = order[(order.indexOf(cur) + 1) % order.length]
                                setAccountIncomeType(acc, next)
                              }}
                                title="タップで定期収入/臨時収入を切り替え"
                                className="text-xs rounded-full px-2 py-1 font-medium shrink-0"
                                style={{ backgroundColor: acc.income_type === '臨時収入' ? '#f59e0b' : 'var(--bg3)', color: acc.income_type === '臨時収入' ? '#fff' : 'var(--text3)' }}>
                                {acc.income_type ?? '定期収入'}
                              </button>
                            </div>
                            </div>
                          )}
                        </SortableItem>
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              )}
            </div>
          </>
        )}

        {/* 支払い方法 */}
        {tab === 'payments' && (
          <>
            <Card>
              <p className="text-xs font-medium mb-3" style={{ color: 'var(--text2)' }}>
                {pmScope === 'credit' ? '新しいクレジットカードを追加' : '新しい資産科目を追加'}
              </p>
              <div className="flex flex-col gap-2">
                <Select value={newPmKind} onChange={setNewPmKind}>
                  {pmScope === 'asset' ? (
                    <>
                      <option value="cash">現金</option>
                      <option value="emoney">電子マネー</option>
                      <option value="bank">銀行口座</option>
                      <option value="other">その他</option>
                    </>
                  ) : (
                    <>
                      <option value="credit_card">クレジットカード</option>
                      <option value="other_liability">その他</option>
                    </>
                  )}
                </Select>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newPmName}
                    onChange={e => setNewPmName(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && addPaymentMethod()}
                    placeholder="現金、PayPay、楽天カード..."
                    className="flex-1 min-w-0 rounded-xl border px-3 py-2 text-sm outline-none placeholder:opacity-40"
                    style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  />
                  <Btn onClick={addPaymentMethod} className="shrink-0 whitespace-nowrap">追加</Btn>
                </div>
                {pmError && <p className="text-xs" style={{ color: '#f87171' }}>{pmError}</p>}
                {newPmKind === 'credit_card' && (
                  <div className="flex flex-col gap-2 mt-1">
                    <div className="flex gap-2">
                      <div className="flex-1 min-w-0">
                        <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>締め日</label>
                        <div className="flex items-center gap-1">
                          <input type="number" value={newClosingDay} onChange={e => setNewClosingDay(e.target.value)} min="1" max="31"
                            className="w-full min-w-0 rounded-xl border px-3 py-2 text-sm outline-none"
                            style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
                          <span className="text-xs shrink-0" style={{ color: 'var(--text3)' }}>日</span>
                        </div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>引き落とし日</label>
                        <div className="flex items-center gap-1">
                          <input type="number" value={newPaymentDay} onChange={e => setNewPaymentDay(e.target.value)} min="1" max="31"
                            className="w-full min-w-0 rounded-xl border px-3 py-2 text-sm outline-none"
                            style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
                          <span className="text-xs shrink-0" style={{ color: 'var(--text3)' }}>日</span>
                        </div>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--text3)' }}>引き落とし口座（省略可）</label>
                      <select value={newDebitPmId} onChange={e => setNewDebitPmId(e.target.value)}
                        className="w-full min-w-0 rounded-xl border px-3 py-2 text-sm outline-none"
                        style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }}>
                        <option value="">未設定</option>
                        {paymentMethods.filter(p => ['bank', 'cash', 'emoney', 'other'].includes(p.kind)).map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </Card>

            <p className="text-xs px-1" style={{ color: 'var(--text3)' }}>≡をドラッグ、または↑↓ボタンで並び替えできます</p>
            {(pmScope === 'asset' ? ['cash', 'bank', 'emoney', 'other'] as const : ['credit_card', 'other_liability'] as const).map(kind => {
              const items = paymentMethods.filter(pm => pm.kind === kind)
              if (items.length === 0) return null
              return (
                <div key={kind}>
                  <p className="text-xs font-semibold mb-2 px-1 flex items-center gap-1.5" style={{ color: 'var(--text2)' }}>
                    {(() => { const KindIcon = KIND_ICONS[kind]; return <KindIcon size={14} /> })()} {KIND_LABELS[kind]}
                  </p>
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={e => handlePmDragEnd(e, kind)}>
                    <SortableContext items={items.map(p => p.id)} strategy={rectSortingStrategy}>
                      <div className="flex flex-col gap-1.5 md:grid md:grid-cols-2 md:items-start">
                        {items.map((pm, pmIdx) => {
                          const linkedPm = pm.kind === 'credit_card' && pm.debit_pm_id
                            ? paymentMethods.find(p => p.id === pm.debit_pm_id) : null
                          return (
                            <SortableItem key={pm.id} id={pm.id}>
                              {handle => (
                                <div className="rounded-xl border px-3 py-3 flex flex-col gap-1.5"
                                  style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                                  <div className="flex items-center gap-2">
                                  {handle}
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm break-words" style={{ color: 'var(--text)' }}>{pm.name}</p>
                                    {pm.kind === 'credit_card' && pm.closing_day && (
                                      <p className="text-xs flex items-center gap-1" style={{ color: 'var(--text3)' }}>
                                        <span>締め{pm.closing_day}日 / 引き落とし{pm.payment_day}日</span>
                                        {linkedPm && <span className="flex items-center gap-0.5">/ <Landmark size={10} />{linkedPm.name}</span>}
                                      </p>
                                    )}
                                    {pm.kind === 'credit_card' && (
                                      <select
                                        value={pm.debit_pm_id ?? ''}
                                        onChange={async e => {
                                          const { error } = await supabase.from('payment_methods').update({ debit_pm_id: e.target.value || null }).eq('id', pm.id)
                                          if (error) setPmError('引き落とし口座を設定できませんでした。もう一度お試しください。')
                                          fetchData()
                                        }}
                                        className="mt-1 w-full rounded-lg border px-2 py-1 text-xs outline-none"
                                        style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text3)' }}>
                                        <option value="">引き落とし口座：未設定</option>
                                        {paymentMethods.filter(p => ['bank', 'cash', 'emoney', 'other'].includes(p.kind)).map(p => (
                                          <option key={p.id} value={p.id}>{p.name}</option>
                                        ))}
                                      </select>
                                    )}
                                  </div>
                                  <button onClick={() => deletePaymentMethod(pm.id, pm.account_id)} className="text-xs opacity-40 hover:opacity-100 shrink-0" style={{ color: 'var(--text3)' }}>削除</button>
                                  </div>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    {movePmButtons(pm, pmIdx, items.length)}
                                  </div>
                                </div>
                              )}
                            </SortableItem>
                          )
                        })}
                      </div>
                    </SortableContext>
                  </DndContext>
                </div>
              )
            })}

            {/* 定期支払い */}
            <Card>
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs font-medium" style={{ color: 'var(--text2)' }}>定期支払い</p>
                <button onClick={() => router.push('/dashboard/recurring?add=1')}
                  className="text-xs font-bold" style={{ color: 'var(--accent)' }}>＋ 追加</button>
              </div>
              {recurrings.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--text3)' }}>登録されている定期支払いはありません</p>
              ) : (
                <div className="flex flex-col">
                  {recurrings.map((r, i) => (
                    <button key={r.id} onClick={() => router.push('/dashboard/recurring')}
                      className="w-full flex items-center justify-between py-2.5 text-left"
                      style={{ borderTop: i > 0 ? '1px solid var(--border)' : 'none' }}>
                      <span className="text-sm truncate" style={{ color: r.is_active ? 'var(--text)' : 'var(--text3)' }}>{r.name}</span>
                      <span className="text-xs shrink-0 ml-2" style={{ color: 'var(--text3)' }}>
                        {r.amount > 0 ? `¥${r.amount.toLocaleString()}` : '都度入力'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}

        {/* 繰越残高 */}
        {tab === 'opening' && (
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <p className="text-xs" style={{ color: 'var(--text3)' }}>アプリ使い始め時点の各口座の残高を入力してください。資産画面の残高に反映されます。保存すると、今登録されている繰越残高はすべてこの画面の入力内容に置き換わります（空欄・0円の口座は繰越残高なしになります）。</p>
            </div>

            {/* 資産口座 */}
            {assetAccounts.length > 0 && (
              <div>
                <p className="text-xs font-semibold mb-2 px-1" style={{ color: 'var(--accent)' }}>資産口座</p>
                <div className="flex flex-col gap-2 md:grid md:grid-cols-2 md:items-start">
                  {assetAccounts.map(acc => (
                    <div key={acc.id} className="rounded-xl border px-4 py-3 flex items-center gap-3"
                      style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                      <span className="text-sm flex-1 min-w-0 break-words" style={{ color: 'var(--text)' }}>{acc.name}</span>
                      <div className="flex items-center gap-1">
                        <span className="text-sm" style={{ color: 'var(--text3)' }}>¥</span>
                        <input type="number" value={openingBalances[acc.id] ?? ''}
                          onChange={e => setOpeningBalances(prev => ({ ...prev, [acc.id]: e.target.value }))}
                          placeholder="0"
                          className="w-32 max-w-[42vw] min-w-0 rounded-xl border px-3 py-2 text-sm outline-none text-right"
                          style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: 'var(--text)' }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 負債口座（クレカなど） */}
            {liabilityAccounts.length > 0 && (
              <div>
                <p className="text-xs font-semibold mb-2 px-1" style={{ color: '#f87171' }}>クレジットカード・ローン（残高 = 未払い額）</p>
                <div className="flex flex-col gap-2 md:grid md:grid-cols-2 md:items-start">
                  {liabilityAccounts.map(acc => (
                    <div key={acc.id} className="rounded-xl border px-4 py-3 flex items-center gap-3"
                      style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
                      <span className="text-sm flex-1 min-w-0 break-words" style={{ color: 'var(--text)' }}>{acc.name}</span>
                      <div className="flex items-center gap-1">
                        <span className="text-sm" style={{ color: '#f87171' }}>¥</span>
                        <input type="number" value={openingBalances[acc.id] ?? ''}
                          onChange={e => setOpeningBalances(prev => ({ ...prev, [acc.id]: e.target.value }))}
                          placeholder="0"
                          className="w-32 max-w-[42vw] min-w-0 rounded-xl border px-3 py-2 text-sm outline-none text-right"
                          style={{ backgroundColor: 'var(--bg3)', borderColor: 'var(--border)', color: '#f87171' }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {assetAccounts.length === 0 && liabilityAccounts.length === 0 && (
              <p className="text-sm text-center py-4" style={{ color: 'var(--text3)' }}>資産科目を先に追加してください</p>
            )}
            <button onClick={saveOpeningBalances} disabled={openingSaving}
              className="w-full text-white rounded-2xl py-4 text-sm font-bold disabled:opacity-40"
              style={{ backgroundColor: 'var(--accent)' }}>
              {openingSaved ? '✓ 保存しました' : openingSaving ? '保存中...' : '繰越残高を保存'}
            </button>
          </div>
        )}

        {/* 文字の大きさ */}
        {tab === 'fontsize' && (
          <div className="flex flex-col gap-3">
            <p className="text-sm px-1" style={{ color: 'var(--text2)' }}>
              画面の文字の大きさを選べます。選んだ大きさはこの端末に保存され、開き直してもそのままです。他の人の画面には影響しません。
            </p>
            {FONT_SIZE_OPTIONS.map(option => (
              <button
                key={option.id}
                type="button"
                onClick={() => changeFontSize(option.id)}
                aria-pressed={fontSize === option.id}
                className="w-full flex items-center gap-3 p-4 rounded-2xl border text-left transition-all active:scale-[0.99]"
                style={{
                  backgroundColor: 'var(--bg2)',
                  borderColor: fontSize === option.id ? 'var(--accent)' : 'var(--border)',
                  boxShadow: fontSize === option.id ? '0 0 0 1px var(--accent)' : 'none',
                }}
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-base font-bold" style={{ color: 'var(--text)' }}>{option.label}</span>
                  <span className="block text-sm mt-0.5" style={{ color: 'var(--text2)' }}>{option.description}</span>
                </span>
                {fontSize === option.id && (
                  <span className="text-sm font-medium shrink-0" style={{ color: 'var(--accent)' }}>✓ 選択中</span>
                )}
              </button>
            ))}
            <p className="text-sm px-1" style={{ color: 'var(--text2)' }}>
              見本：家計簿の文字はこの大きさで表示されます。
            </p>
          </div>
        )}

        {/* テーマ */}
        {tab === 'theme' && (
          <div className="flex flex-col gap-6">
            {[...new Set(THEMES.map(t => t.category))].map(category => (
              <div key={category}>
                <p className="text-xs font-semibold mb-2 px-1" style={{ color: 'var(--text2)' }}>{category}</p>
                <div className="grid grid-cols-2 gap-2">
                  {THEMES.filter(t => t.category === category).map(theme => (
                    <button
                      key={theme.id}
                      onClick={() => setThemeId(theme.id)}
                      className="flex items-center gap-3 p-3 rounded-xl border text-left transition-all active:scale-95"
                      style={{
                        backgroundColor: 'var(--bg2)',
                        borderColor: themeId === theme.id ? 'var(--accent)' : 'var(--border)',
                        boxShadow: themeId === theme.id ? '0 0 0 1px var(--accent)' : 'none',
                      }}
                    >
                      <div className="w-8 h-8 rounded-lg shrink-0 border" style={{ background: theme.preview, borderColor: 'var(--border)' }} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium truncate" style={{ color: 'var(--text)' }}>{theme.label}</p>
                        {themeId === theme.id && <p className="text-xs" style={{ color: 'var(--accent)' }}>✓ 選択中</p>}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {tab === 'alert' && (
          <div className="flex flex-col gap-4">
            {/* 定期支払いアラート */}
            <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <p className="text-sm font-bold flex items-center gap-1.5" style={{ color: 'var(--text)' }}><Landmark size={16} />銀行引き落とし（定期支払い）</p>
              <div>
                <label className="block text-xs mb-2" style={{ color: 'var(--text3)' }}>何日前から表示する？</label>
                <div className="flex gap-2 flex-wrap">
                  {[3, 5, 7, 10, 14].map(d => (
                    <button key={d} type="button"
                      onClick={() => { setRecurringAlertDays(d); localStorage.setItem('alert_recurring_days', String(d)) }}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium border"
                      style={{
                        backgroundColor: recurringAlertDays === d ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: recurringAlertDays === d ? 'var(--accent)' : 'var(--border)',
                        color: recurringAlertDays === d ? '#fff' : 'var(--text)',
                      }}>{d}日前</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs mb-2" style={{ color: 'var(--text3)' }}>何日前から強調（黄色）表示？</label>
                <div className="flex gap-2 flex-wrap">
                  {[0, 1, 2, 3].map(d => (
                    <button key={d} type="button"
                      onClick={() => { setRecurringUrgentDays(d); localStorage.setItem('alert_recurring_urgent', String(d)) }}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium border"
                      style={{
                        backgroundColor: recurringUrgentDays === d ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: recurringUrgentDays === d ? 'var(--accent)' : 'var(--border)',
                        color: recurringUrgentDays === d ? '#fff' : 'var(--text)',
                      }}>{d === 0 ? '当日のみ' : `${d}日前から`}</button>
                  ))}
                </div>
              </div>
            </div>

            {/* クレカアラート */}
            <div className="rounded-2xl border p-4 flex flex-col gap-4" style={{ backgroundColor: 'var(--bg2)', borderColor: 'var(--border)' }}>
              <p className="text-sm font-bold flex items-center gap-1.5" style={{ color: 'var(--text)' }}><CreditCard size={16} />クレジットカード引き落とし</p>
              <div>
                <label className="block text-xs mb-2" style={{ color: 'var(--text3)' }}>何日前から表示する？</label>
                <div className="flex gap-2 flex-wrap">
                  {[3, 5, 7, 10, 14].map(d => (
                    <button key={d} type="button"
                      onClick={() => { setCreditAlertDays(d); localStorage.setItem('alert_credit_days', String(d)) }}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium border"
                      style={{
                        backgroundColor: creditAlertDays === d ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: creditAlertDays === d ? 'var(--accent)' : 'var(--border)',
                        color: creditAlertDays === d ? '#fff' : 'var(--text)',
                      }}>{d}日前</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs mb-2" style={{ color: 'var(--text3)' }}>何日前から強調（黄色）表示？</label>
                <div className="flex gap-2 flex-wrap">
                  {[0, 1, 2, 3].map(d => (
                    <button key={d} type="button"
                      onClick={() => { setCreditUrgentDays(d); localStorage.setItem('alert_credit_urgent', String(d)) }}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium border"
                      style={{
                        backgroundColor: creditUrgentDays === d ? 'var(--accent)' : 'var(--bg3)',
                        borderColor: creditUrgentDays === d ? 'var(--accent)' : 'var(--border)',
                        color: creditUrgentDays === d ? '#fff' : 'var(--text)',
                      }}>{d === 0 ? '当日のみ' : `${d}日前から`}</button>
                  ))}
                </div>
              </div>
            </div>

            <p className="text-xs text-center" style={{ color: 'var(--text3)' }}>設定はこの端末に保存されます</p>
          </div>
        )}

        {tab === 'muse' && (
          <Card>
            <p className="text-sm font-medium mb-2" style={{ color: 'var(--text)' }}>Muse連携の合言葉</p>
            <p className="text-xs mb-3" style={{ color: 'var(--text2)' }}>
              自分のMuseに家計簿の入力を頼むための合言葉です。発行すると一度だけ表示されます。
              自分のMuseの安全な接続に登録してください。チャットに貼らないでください。
              この合言葉では、自分の家計簿にしか入力できません。
            </p>
            {apiKeyError && <p className="text-xs mb-3" style={{ color: '#ef4444' }}>{apiKeyError}</p>}
            {issuedKey && (
              <div className="mb-3">
                <p className="text-xs mb-1" style={{ color: 'var(--text2)' }}>発行した合言葉（一度だけ表示）</p>
                <p className="text-xs break-all select-all rounded-lg border p-2" style={{ borderColor: 'var(--border)', color: 'var(--text)' }}>{issuedKey}</p>
                <button className="text-xs mt-2" style={{ color: 'var(--accent)' }}
                  onClick={() => navigator.clipboard?.writeText(issuedKey)}>コピーする</button>
              </div>
            )}
            <Btn onClick={issueApiKey}>合言葉を発行する</Btn>
            <div className="mt-4 flex flex-col gap-2">
              {apiKeys.map(k => (
                <div key={k.id} className="flex items-center gap-2 text-xs" style={{ color: 'var(--text2)' }}>
                  <span className="flex-1 min-w-0 break-words">{k.label}（{new Date(k.created_at).toLocaleDateString('ja-JP')}発行）{k.revoked_at ? '・失効済み' : ''}</span>
                  {!k.revoked_at && (
                    <button className="shrink-0 whitespace-nowrap" style={{ color: '#ef4444' }} onClick={() => revokeApiKey(k.id)}>失効する</button>
                  )}
                </div>
              ))}
            </div>
          </Card>
        )}
      </main>
    </Page>
  )
}
