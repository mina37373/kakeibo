import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

/**
 * シロ（Muse）入力用APIの共通処理。
 *
 * 必要な環境変数（すべてサーバー側のみ。NEXT_PUBLIC_ は付けない）:
 * - SHIRO_API_SECRET: 共有シークレット。未設定の間、このAPIは無効（503）。
 * - SUPABASE_SERVICE_ROLE_KEY: RLSを迂回して書き込むためのサービスロールキー。
 * - SHIRO_HOUSEHOLD_ID: 入力先の世帯ID（households.id）。
 * - SHIRO_USER_ID: transactions.created_by に入れるユーザーID（auth.users.id）。
 * - SUPABASE_URL: 任意。未設定なら lib/supabase.ts と同じURLを使う。
 *
 * 既存データの変更・削除は一切行わない。追加するのは新規取引のみ。
 */

export type ShiroContext = {
  supabase: SupabaseClient
  householdId: string
  userId: string
}

function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 認証と環境変数の確認。問題があれば NextResponse を、正常なら context を返す。 */
export function authorizeShiro(req: NextRequest): ShiroContext | NextResponse {
  const secret = process.env.SHIRO_API_SECRET
  if (!secret) {
    return NextResponse.json(
      { error: 'SHIRO_API_SECRET が未設定のため、このAPIは無効です' },
      { status: 503 },
    )
  }
  if (!secretMatches(req.headers.get('x-shiro-secret'), secret)) {
    return NextResponse.json({ error: '認証に失敗しました' }, { status: 401 })
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const householdId = process.env.SHIRO_HOUSEHOLD_ID
  const userId = process.env.SHIRO_USER_ID
  if (!serviceRoleKey || !householdId || !userId) {
    return NextResponse.json(
      {
        error:
          'SUPABASE_SERVICE_ROLE_KEY / SHIRO_HOUSEHOLD_ID / SHIRO_USER_ID のいずれかが未設定です',
      },
      { status: 503 },
    )
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? 'https://webyskbzzlsxujpwvxgd.supabase.co'
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return { supabase, householdId, userId }
}

export function isErrorResponse(
  value: ShiroContext | NextResponse,
): value is NextResponse {
  return value instanceof NextResponse
}
