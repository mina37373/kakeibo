import { NextRequest, NextResponse } from 'next/server'
import {
  authorizeShiro,
  dbError,
  fetchAllRows,
  filterHouseholdRows,
  isErrorResponse,
  rowNum,
  rowStr,
} from '@/lib/shiro-api'

/**
 * シロが分析のために月別・勘定科目別の集計を読むためのエンドポイント
 * （読み取り専用）。認証は `x-shiro-secret` ヘッダー。
 * 既存データの変更・削除は行わない。
 *
 * クエリ:
 * - month: YYYY-MM。指定時はその月のみ、未指定時は直近12ヶ月
 *   （今月を含む。月判定は Asia/Tokyo）
 *
 * 実スキーマに無いカラム名をクエリに書かないよう select('*') で取得し、
 * 月の切り分けと集計はすべてJS側で行う。
 */

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/** Asia/Tokyo の今月を YYYY-MM で返す。 */
function currentMonthJst(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date())
  const year = parts.find((p) => p.type === 'year')?.value ?? ''
  const month = parts.find((p) => p.type === 'month')?.value ?? ''
  return `${year}-${month}`
}

/** YYYY-MM を delta ヶ月ずらす。 */
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const total = y * 12 + (m - 1) + delta
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  return `${ny}-${String(nm).padStart(2, '0')}`
}

export async function GET(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  const monthParam = req.nextUrl.searchParams.get('month')
  let months: string[]
  if (monthParam !== null) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam)) {
      return badRequest('month は YYYY-MM 形式で指定してください')
    }
    months = [monthParam]
  } else {
    const current = currentMonthJst()
    months = Array.from({ length: 12 }, (_, i) => shiftMonth(current, i - 11))
  }
  const monthSet = new Set(months)

  const [txns, entries, accounts] = await Promise.all([
    fetchAllRows(supabase, 'transactions'),
    fetchAllRows(supabase, 'journal_entries'),
    fetchAllRows(supabase, 'accounts'),
  ])
  if (txns.error) return dbError('取引の取得に失敗しました', txns.error)
  if (entries.error) return dbError('仕訳明細の取得に失敗しました', entries.error)
  if (accounts.error) return dbError('勘定科目の取得に失敗しました', accounts.error)

  const accountById = new Map<string, { name: string | null; type: string | null }>()
  for (const a of accounts.data ?? []) {
    const id = rowStr(a, 'id')
    if (id) {
      accountById.set(id, { name: rowStr(a, 'name'), type: rowStr(a, 'type') })
    }
  }

  // 対象月の取引だけ、取引ID → 月 の対応を作る
  const monthByTxn = new Map<string, string>()
  for (const t of filterHouseholdRows(txns.data ?? [], householdId)) {
    const id = rowStr(t, 'id')
    const month = (rowStr(t, 'date') ?? '').slice(0, 7)
    if (id && monthSet.has(month)) monthByTxn.set(id, month)
  }

  type Totals = { debit: number; credit: number }
  const byMonth = new Map<string, Map<string, Totals>>()
  for (const month of months) byMonth.set(month, new Map())

  for (const e of entries.data ?? []) {
    const txnId = rowStr(e, 'transaction_id')
    const month = txnId ? monthByTxn.get(txnId) : undefined
    if (!month) continue
    const accountId = rowStr(e, 'account_id') ?? ''
    const bucket = byMonth.get(month)!
    const totals = bucket.get(accountId) ?? { debit: 0, credit: 0 }
    totals.debit += rowNum(e, 'debit_amount')
    totals.credit += rowNum(e, 'credit_amount')
    bucket.set(accountId, totals)
  }

  return NextResponse.json({
    months: months.map((month) => {
      const bucket = byMonth.get(month)!
      const accountRows = [...bucket.entries()]
        .map(([accountId, totals]) => ({
          account: accountById.get(accountId)?.name ?? null,
          type: accountById.get(accountId)?.type ?? null,
          debit: totals.debit,
          credit: totals.credit,
          net: totals.debit - totals.credit,
        }))
        .sort((a, b) => {
          const at = a.type ?? ''
          const bt = b.type ?? ''
          if (at !== bt) return at < bt ? -1 : 1
          const an = a.account ?? ''
          const bn = b.account ?? ''
          return an < bn ? -1 : an > bn ? 1 : 0
        })
      return {
        month,
        debit_total: accountRows.reduce((sum, r) => sum + r.debit, 0),
        credit_total: accountRows.reduce((sum, r) => sum + r.credit, 0),
        accounts: accountRows,
      }
    }),
  })
}
