import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

/**
 * シロ（Muse）入力用APIの共通処理。
 *
 * 必須の環境変数（すべてサーバー側のみ。NEXT_PUBLIC_ は付けない）:
 * - SHIRO_API_SECRET: 共有シークレット。未設定の間、このAPIは無効（503）。
 * - SUPABASE_SERVICE_ROLE_KEY: RLSを迂回して書き込むためのサービスロールキー。
 *
 * 任意の環境変数:
 * - SHIRO_HOUSEHOLD_ID: 入力先の世帯ID（households.id）。
 *   未設定なら households が1件だけのときに自動で使う。
 * - SHIRO_USER_ID: transactions.created_by に入れるユーザーID（auth.users.id）。
 *   未設定なら household_members から自動で決める
 *   （メンバーが1人ならその人、複数なら owner ロールが1人のときにその人）。
 * - SUPABASE_URL: 未設定なら lib/supabase.ts と同じURLを使う。
 *
 * 既存データの変更・削除は一切行わない。世帯・メンバーの自動取得は読み取りのみ。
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

function configError(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 500 })
}

/** 世帯IDを決める。環境変数が優先、未設定なら households が1件だけのときに自動取得。 */
async function resolveHouseholdId(
  supabase: SupabaseClient,
): Promise<string | NextResponse> {
  const fromEnv = process.env.SHIRO_HOUSEHOLD_ID
  if (fromEnv) return fromEnv

  const { data, error } = await supabase.from('households').select('id').limit(2)
  if (error) return configError('世帯の取得に失敗しました')
  if (!data || data.length === 0) {
    return configError(
      '世帯が見つかりません。SHIRO_HOUSEHOLD_ID を設定してください',
    )
  }
  if (data.length > 1) {
    return configError(
      '世帯が複数あるため自動で決められません。SHIRO_HOUSEHOLD_ID を設定してください',
    )
  }
  return data[0].id as string
}

/** ユーザーIDを決める。環境変数が優先、未設定なら household_members から自動取得。 */
async function resolveUserId(
  supabase: SupabaseClient,
  householdId: string,
): Promise<string | NextResponse> {
  const fromEnv = process.env.SHIRO_USER_ID
  if (fromEnv) return fromEnv

  const { data, error } = await supabase
    .from('household_members')
    .select('user_id, role')
    .eq('household_id', householdId)
  if (error) return configError('世帯メンバーの取得に失敗しました')
  if (!data || data.length === 0) {
    return configError(
      '世帯メンバーが見つかりません。SHIRO_USER_ID を設定してください',
    )
  }
  if (data.length === 1) return data[0].user_id as string

  const owners = data.filter((m) => m.role === 'owner')
  if (owners.length === 1) return owners[0].user_id as string
  return configError(
    '世帯メンバーが複数いて owner も1人に決まらないため、SHIRO_USER_ID を設定してください',
  )
}

/** 認証と環境変数の確認。問題があれば NextResponse を、正常なら context を返す。 */
export async function authorizeShiro(
  req: NextRequest,
): Promise<ShiroContext | NextResponse> {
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
  if (!serviceRoleKey) {
    return NextResponse.json(
      { error: 'SUPABASE_SERVICE_ROLE_KEY が未設定です' },
      { status: 503 },
    )
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? 'https://webyskbzzlsxujpwvxgd.supabase.co'
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const householdId = await resolveHouseholdId(supabase)
  if (householdId instanceof NextResponse) return householdId

  const userId = await resolveUserId(supabase, householdId)
  if (userId instanceof NextResponse) return userId

  return { supabase, householdId, userId }
}

export function isErrorResponse(
  value: ShiroContext | NextResponse,
): value is NextResponse {
  return value instanceof NextResponse
}
