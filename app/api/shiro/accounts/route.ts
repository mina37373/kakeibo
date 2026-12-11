import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, dbError, isErrorResponse } from '@/lib/shiro-api'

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
      supabase
        .from('accounts')
        .select('name, type')
        .eq('household_id', householdId)
        .order('display_order'),
      supabase
        .from('payment_methods')
        .select('name, kind')
        .eq('household_id', householdId)
        .order('created_at'),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  return NextResponse.json({
    accounts: accounts ?? [],
    payment_methods: pms ?? [],
  })
}
