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
 * シロが分析のために直近の取引を読むためのエンドポイント（読み取り専用）。
 * 認証は `x-shiro-secret` ヘッダー。既存データの変更・削除は行わない。
 *
 * クエリ:
 * - limit: 返す件数（既定50、最大500）
 * - from / to: YYYY-MM-DD で日付範囲を絞る（両端含む）
 *
 * 実スキーマに無いカラム名をクエリに書かないよう select('*') で取得し、
 * 絞り込み・並び替え・明細の結合はすべてJS側で行う。
 */

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

function isValidDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
}

export async function GET(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  const params = req.nextUrl.searchParams
  const limitParam = params.get('limit')
  const from = params.get('from')
  const to = params.get('to')

  let limit = 50
  if (limitParam !== null) {
    const parsed = Number(limitParam)
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return badRequest('limit は正の整数で指定してください')
    }
    limit = Math.min(parsed, 500)
  }
  if (from !== null && !isValidDate(from)) {
    return badRequest('from は YYYY-MM-DD 形式で指定してください')
  }
  if (to !== null && !isValidDate(to)) {
    return badRequest('to は YYYY-MM-DD 形式で指定してください')
  }
  if (from !== null && to !== null && from > to) {
    return badRequest('from は to 以前の日付を指定してください')
  }

  const [txns, entries, accounts] = await Promise.all([
    fetchAllRows(supabase, 'transactions'),
    fetchAllRows(supabase, 'journal_entries'),
    fetchAllRows(supabase, 'accounts'),
  ])
  if (txns.error) return dbError('取引の取得に失敗しました', txns.error)
  if (entries.error) return dbError('仕訳明細の取得に失敗しました', entries.error)
  if (accounts.error) return dbError('勘定科目の取得に失敗しました', accounts.error)

  const accountNameById = new Map<string, string>()
  for (const a of accounts.data ?? []) {
    const id = rowStr(a, 'id')
    const name = rowStr(a, 'name')
    if (id && name) accountNameById.set(id, name)
  }

  const entriesByTxn = new Map<string, NonNullable<typeof entries.data>>()
  for (const e of entries.data ?? []) {
    const txnId = rowStr(e, 'transaction_id')
    if (!txnId) continue
    const list = entriesByTxn.get(txnId) ?? []
    list.push(e)
    entriesByTxn.set(txnId, list)
  }

  const mine = filterHouseholdRows(txns.data ?? [], householdId)
  const filtered = mine.filter((t) => {
    const date = (rowStr(t, 'date') ?? '').slice(0, 10)
    if (!date) return false
    if (from !== null && date < from) return false
    if (to !== null && date > to) return false
    return true
  })

  // 日付の新しい順。同日は created_at（あれば）、最後に id で安定させる
  const sorted = [...filtered].sort((a, b) => {
    const ad = (rowStr(a, 'date') ?? '').slice(0, 10)
    const bd = (rowStr(b, 'date') ?? '').slice(0, 10)
    if (ad !== bd) return ad < bd ? 1 : -1
    const ac = rowStr(a, 'created_at') ?? ''
    const bc = rowStr(b, 'created_at') ?? ''
    if (ac !== bc) return ac < bc ? 1 : -1
    const ai = rowStr(a, 'id') ?? ''
    const bi = rowStr(b, 'id') ?? ''
    return ai < bi ? 1 : ai > bi ? -1 : 0
  })

  const transactions = sorted.slice(0, limit).map((t) => {
    const id = rowStr(t, 'id')
    return {
      id,
      date: (rowStr(t, 'date') ?? '').slice(0, 10),
      description: rowStr(t, 'description'),
      memo: rowStr(t, 'memo'),
      entries: (id ? (entriesByTxn.get(id) ?? []) : []).map((e) => ({
        account: accountNameById.get(rowStr(e, 'account_id') ?? '') ?? null,
        debit_amount: rowNum(e, 'debit_amount'),
        credit_amount: rowNum(e, 'credit_amount'),
        memo: rowStr(e, 'memo'),
      })),
    }
  })

  return NextResponse.json({
    transactions,
    count: transactions.length,
    total_matched: filtered.length,
  })
}
