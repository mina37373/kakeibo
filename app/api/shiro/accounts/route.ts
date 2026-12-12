import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, dbError, fetchMaster, isErrorResponse } from '@/lib/shiro-api'

/**
 * シロが入力前に既存の科目名・支払方法名を確認するための一覧（読み取り専用）。
 * 認証は POST /api/shiro/entries と同じ `x-shiro-secret` ヘッダー。
 */
export async function GET(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  const [{ data: accounts, error: accError }, { data: pms, error: pmError }] =
    await Promise.all([
      fetchMaster<{ name: string; type: string }>(supabase, 'accounts', householdId),
      fetchMaster<{ name: string; kind: string }>(supabase, 'payment_methods', householdId),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  return NextResponse.json({
    accounts: (accounts ?? []).map((a) => ({ name: a.name, type: a.type })),
    payment_methods: (pms ?? []).map((p) => ({ name: p.name, kind: p.kind })),
  })
}
