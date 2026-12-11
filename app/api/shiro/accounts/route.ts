import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, isErrorResponse } from '@/lib/shiro-api'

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
  if (accError || pmError) {
    return NextResponse.json({ error: 'マスタの取得に失敗しました' }, { status: 500 })
  }

  return NextResponse.json({
    accounts: accounts ?? [],
    payment_methods: pms ?? [],
  })
}
