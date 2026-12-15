import { supabase } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAll'

export type UnpaidDetail = { key: string; txnId: string; date: string; description: string; amount: number; totalAmount: number }

// クレカの「未払い分だけ」の明細を返す。
// 取引は残高（貸方−借方）で管理していて、どの引き落としがどの利用分を支払ったかの紐づけは持っていない。
// そのため、支払い済みの合計を「古い利用分から順に」充当し、充当しきれずに残った分を未払いとして出す。
// 締め日（endDate）より後の利用分は「今サイクル」側に出るので、ここでは含めない。
export async function fetchUnpaidDetails(accountId: string, endDate: string): Promise<UnpaidDetail[]> {
  const d = new Date()
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  // 未来日付の引き落とし登録は、その日が来るまで残高に反映しない（残高計算と同じ扱い）
  const rows = await fetchAllRows<any>(() => supabase
    .from('journal_entries')
    .select('debit_amount, credit_amount, transactions!inner(id, date, description)')
    .eq('account_id', accountId)
    .lte('transactions.date', todayStr)
    .order('id'))

  let paid = 0
  const purchases: UnpaidDetail[] = []
  const byTxn: Record<string, UnpaidDetail> = {}
  rows.forEach(e => {
    paid += e.debit_amount ?? 0
    // 値引き・ポイント利用のマイナス貸方明細も含めて取引合計を出す
    if ((e.credit_amount ?? 0) !== 0) {
      const t = e.transactions
      const key = t?.id ?? ''
      if (!byTxn[key]) {
        byTxn[key] = { key, txnId: key, date: t?.date ?? '', description: t?.description ?? '', amount: 0, totalAmount: 0 }
        purchases.push(byTxn[key])
      }
      byTxn[key].amount += e.credit_amount
    }
  })

  purchases.forEach(p => { p.totalAmount = p.amount })
  purchases.sort((a, b) => a.date.localeCompare(b.date))
  const unpaid: UnpaidDetail[] = []
  for (const p of purchases.filter(p => p.amount > 0)) {
    if (paid >= p.amount) { paid -= p.amount; continue }
    unpaid.push({ ...p, amount: p.amount - paid })
    paid = 0
  }
  return unpaid.filter(p => p.date <= endDate).sort((a, b) => b.date.localeCompare(a.date))
}
