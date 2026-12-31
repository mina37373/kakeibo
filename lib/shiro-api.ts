import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

/**
 * シロ（Muse）入力用APIの共通処理。
 *
 * 必須の環境変数（すべてサーバー側のみ。NEXT_PUBLIC_ は付けない）:
 * - SHIRO_API_SECRET: 共有シークレット。未設定の間、このAPIは無効（503）。
 * - SUPABASE_SERVICE_ROLE_KEY: RLSを迂回して書き込むためのサービスロールキー。
 *
 * 任意の環境変数:
 * - SHIRO_HOUSEHOLD_ID: 入力先の世帯ID（households.id）。設定されていれば最優先。
 * - SHIRO_USER_ID: transactions.created_by に入れるユーザーID。設定されていれば最優先。
 * - SUPABASE_URL: 未設定なら lib/supabase.ts と同じURLを使う。
 *
 * 世帯・ユーザーの自動判定について:
 * 本番DBでは household_members の取得や accounts.household_id での絞り込みが
 * Bad Request になる（テーブル/カラムの移行が未完了の可能性）一方、
 * households の取得は通ることが確認されている。既存画面は household_members の
 * エラーを確認していないため、テーブルが無くても画面は動いてしまう。
 * そのためここでは、存在が確認できないカラム名をクエリに書かず、
 * select('*') で取得してJS側で判定する。household_members が読めない場合は
 * transactions / accounts に実際に付いている household_id と
 * households.created_by から判定し、それでも1件に絞れなければ
 * 推測せずエラーにして SHIRO_HOUSEHOLD_ID / SHIRO_USER_ID の設定を促す。
 *
 * 既存データの変更・削除は一切行わない。自動判定の取得は読み取りのみ。
 */

export type ShiroContext = {
  supabase: SupabaseClient
  householdId: string
  userId: string
}

type Row = Record<string, unknown>

function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function configError(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 500 })
}

type SupabaseErrorLike = {
  code?: string
  message?: string
  hint?: string
  details?: string
  status?: number
}

/** DBエラーの詳細付き500。秘密情報は含めない。 */
export function dbError(message: string, error: SupabaseErrorLike): NextResponse {
  return NextResponse.json(
    {
      error: message,
      supabase_error: {
        code: error.code ?? null,
        message: error.message ?? null,
        hint: error.hint ?? null,
        details: error.details ?? null,
        status: error.status ?? null,
      },
    },
    { status: 500 },
  )
}

function str(row: Row | undefined, key: string): string | null {
  const v = row?.[key]
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** 読み取りAPI用に行の文字列カラムを取り出す。無ければ null。 */
export function rowStr(row: Row | undefined, key: string): string | null {
  return str(row, key)
}

/** 読み取りAPI用に行の数値カラムを取り出す。数値でなければ 0。 */
export function rowNum(row: Row | undefined, key: string): number {
  const v = row?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/**
 * select('*') で全行取得する（読み取りのみ）。
 * PostgREST の既定上限（1000行）を超えるテーブルでも漏れないよう
 * range でページングする。クエリにはカラム名を書かない
 * （存在未確認のカラムを参照して Bad Request になるのを避けるため）。
 */
export async function fetchAllRows(
  supabase: SupabaseClient,
  table: string,
): Promise<{ data: Row[] | null; error: SupabaseErrorLike | null }> {
  const pageSize = 1000
  const rows: Row[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .range(from, from + pageSize - 1)
    if (error) return { data: null, error }
    const page = (data ?? []) as Row[]
    rows.push(...page)
    if (page.length < pageSize) break
  }
  return { data: rows, error: null }
}

/**
 * 世帯に紐づく行だけに絞る。household_id が付いた行が1件も無ければ
 * 全件を返す（カラム未移行の本番環境でも既存画面と同じ見え方にする）。
 */
export function filterHouseholdRows(rows: Row[], householdId: string): Row[] {
  // 複数世帯が存在する前提では、自分の世帯の行が0件でも他世帯の行を返さない。
  return rows.filter((r) => str(r, 'household_id') === householdId)
}

/** 合言葉は平文で保存せず、SHA-256ハッシュだけを household_api_keys に置く。 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

export function serviceClient(): SupabaseClient | null {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return null
  const supabaseUrl =
    process.env.SUPABASE_URL ?? 'https://webyskbzzlsxujpwvxgd.supabase.co'
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** select('*') で全行取得。失敗したら null（呼び出し側で代替判定に回す）。 */
async function fetchAll(
  supabase: SupabaseClient,
  table: string,
): Promise<Row[] | null> {
  const { data, error } = await fetchAllRows(supabase, table)
  if (error || !data) return null
  return data
}

/**
 * 行の集合から household_id の分布を見る。
 * household_id が付いている行が1つの世帯にだけ属していればその世帯IDを返す。
 * 複数世帯に分散している／全行NULL／カラム自体が無い場合は null。
 */
function soleHouseholdId(rows: Row[] | null): string | null {
  if (!rows) return null
  const ids = new Set<string>()
  for (const row of rows) {
    const id = str(row, 'household_id')
    if (id) ids.add(id)
  }
  return ids.size === 1 ? [...ids][0] : null
}

/** 世帯IDとユーザーIDをまとめて決める。環境変数が最優先。 */
async function resolveHouseholdAndUser(
  supabase: SupabaseClient,
): Promise<{ householdId: string; userId: string } | NextResponse> {
  const envHouseholdId = process.env.SHIRO_HOUSEHOLD_ID || null
  const envUserId = process.env.SHIRO_USER_ID || null
  if (envHouseholdId && envUserId) {
    return { householdId: envHouseholdId, userId: envUserId }
  }

  const households = await fetchAll(supabase, 'households')
  if (households === null) {
    return configError(
      '世帯の取得に失敗しました。SHIRO_HOUSEHOLD_ID と SHIRO_USER_ID を設定してください',
    )
  }
  if (households.length === 0 && !envHouseholdId) {
    return configError(
      '世帯が見つかりません（世帯数: 0）。SHIRO_HOUSEHOLD_ID を設定してください',
    )
  }

  // household_members は本番で読めない場合がある。読めなくても即エラーにせず、
  // 他の実データからの判定に回す。
  const members = await fetchAll(supabase, 'household_members')

  let householdId = envHouseholdId
  if (!householdId) {
    if (households.length === 1) {
      householdId = str(households[0], 'id')
    }
    if (!householdId && members) {
      // owner がいる世帯が1つだけならそれ（空・テスト世帯には owner がいない想定）
      const ownerHouseholds = new Set<string>()
      for (const m of members) {
        if (m.role === 'owner') {
          const id = str(m, 'household_id')
          if (id) ownerHouseholds.add(id)
        }
      }
      if (ownerHouseholds.size === 1) householdId = [...ownerHouseholds][0]
    }
    if (!householdId) {
      // 実際に取引・科目が紐づいている世帯が1つだけならそれ
      const transactions = await fetchAll(supabase, 'transactions')
      householdId = soleHouseholdId(transactions)
      if (!householdId && transactions) {
        // 従来の合言葉は最初に使い始めた世帯のもの。家族の世帯が増えて
        // 取引のある世帯が複数になっても、一番古い取引（繰越残高の
        // 2000-01-01 は除く）がある世帯に寄せる。これが無いと、
        // 母さんの世帯で取引が入った時点で美奈さん側APIが500になる。
        let earliest: { householdId: string; key: string } | null = null
        let tied = false
        for (const t of transactions) {
          const hid = str(t, 'household_id')
          const date = str(t, 'date')
          if (!hid || !date || date <= '2000-01-01') continue
          const key = `${date} ${str(t, 'created_at') ?? ''}`
          if (!earliest || key < earliest.key) {
            earliest = { householdId: hid, key }
            tied = false
          } else if (key === earliest.key && hid !== earliest.householdId) {
            tied = true
          }
        }
        if (earliest && !tied) householdId = earliest.householdId
      }
      if (!householdId) {
        const accounts = await fetchAll(supabase, 'accounts')
        householdId = soleHouseholdId(accounts)
      }
    }
    if (!householdId) {
      return configError(
        '世帯が複数あるため自動で決められません' +
          `（世帯数: ${households.length}）。` +
          'SHIRO_HOUSEHOLD_ID を設定してください（手順はREADME参照）',
      )
    }
  }

  let userId = envUserId
  if (!userId && members) {
    const mine = members.filter((m) => str(m, 'household_id') === householdId)
    if (mine.length === 1) {
      userId = str(mine[0], 'user_id')
    } else if (mine.length > 1) {
      const owners = mine.filter((m) => m.role === 'owner')
      if (owners.length === 1) userId = str(owners[0], 'user_id')
    }
  }
  if (!userId) {
    // households.created_by（既存コードの insert で使われているカラム）
    const household = households.find((h) => str(h, 'id') === householdId)
    userId = str(household, 'created_by')
  }
  if (!userId) {
    // その世帯の取引の created_by が1人だけならその人。
    // 複数いる場合は一番古い取引の作成者（世帯を作った本人）に寄せる。
    const transactions = await fetchAll(supabase, 'transactions')
    if (transactions) {
      const mine = transactions.filter(
        (t) => str(t, 'household_id') === householdId && str(t, 'created_by'),
      )
      const creators = new Set(mine.map((t) => str(t, 'created_by') as string))
      if (creators.size === 1) {
        userId = [...creators][0]
      } else if (mine.length > 0) {
        const sorted = [...mine].sort((a, b) => {
          const ka = `${str(a, 'date') ?? ''} ${str(a, 'created_at') ?? ''}`
          const kb = `${str(b, 'date') ?? ''} ${str(b, 'created_at') ?? ''}`
          return ka < kb ? -1 : ka > kb ? 1 : 0
        })
        userId = str(sorted[0], 'created_by')
      }
    }
  }
  if (!userId) {
    return configError(
      '入力者（ユーザー）を自動で決められません。' +
        'SHIRO_USER_ID を設定してください（手順はREADME参照）',
    )
  }

  return { householdId, userId }
}

/** 認証と環境変数の確認。問題があれば NextResponse を、正常なら context を返す。 */
export async function authorizeShiro(
  req: NextRequest,
): Promise<ShiroContext | NextResponse> {
  const provided = req.headers.get('x-shiro-secret')
  if (!provided) {
    return NextResponse.json({ error: '認証に失敗しました' }, { status: 401 })
  }
  const supabase = serviceClient()
  if (!supabase) {
    return NextResponse.json(
      { error: 'SUPABASE_SERVICE_ROLE_KEY が未設定です' },
      { status: 503 },
    )
  }

  // 1) 従来の環境変数の合言葉（美奈さんの世帯）
  const secret = process.env.SHIRO_API_SECRET
  if (secret && secretMatches(provided, secret)) {
    const resolved = await resolveHouseholdAndUser(supabase)
    if (resolved instanceof NextResponse) return resolved
    return { supabase, householdId: resolved.householdId, userId: resolved.userId }
  }

  // 2) 世帯ごとの合言葉（設定画面で本人が発行。ハッシュ照合のみ）
  const { data: keyRow, error } = await supabase
    .from('household_api_keys')
    .select('household_id, user_id, revoked_at')
    .eq('key_hash', hashApiKey(provided))
    .maybeSingle()
  if (!error && keyRow && !keyRow.revoked_at) {
    // 画面（lib/household.tsx）は一番古い世帯を採用する。合言葉の発行先が
    // ずれていても、同じ世帯を見るよう一番古い所属世帯に寄せる。
    const { data: memberRows } = await supabase
      .from('household_members')
      .select('household_id')
      .eq('user_id', keyRow.user_id as string)
      .order('joined_at', { ascending: true })
      .limit(1)
    const householdId =
      (memberRows?.[0]?.household_id as string | undefined) ??
      (keyRow.household_id as string)
    return {
      supabase,
      householdId,
      userId: keyRow.user_id as string,
    }
  }
  return NextResponse.json({ error: '認証に失敗しました' }, { status: 401 })
}

export function isErrorResponse(
  value: ShiroContext | NextResponse,
): value is NextResponse {
  return value instanceof NextResponse
}

/**
 * マスタ（accounts / payment_methods）を全件取得し、JS側で世帯に絞る。
 * household_id カラムが無い／全行NULLの本番環境でも動くよう、
 * クエリにはカラム名を書かず select('*') のみ使う。並び順もJS側で付ける。
 * 読み取りのみ。
 */
export async function fetchMaster<T>(
  supabase: SupabaseClient,
  table: 'accounts' | 'payment_methods',
  householdId: string,
): Promise<{ data: T[] | null; error: SupabaseErrorLike | null }> {
  // 世帯で絞ってから取得する。全世帯分を取ってJSで絞ると、PostgRESTの
  // 既定上限（1000行）で新しい世帯の科目が切り捨てられて見えなくなる。
  const target: Row[] = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .eq('household_id', householdId)
      .range(from, from + pageSize - 1)
    if (error) return { data: null, error }
    const page = (data ?? []) as Row[]
    target.push(...page)
    if (page.length < pageSize) break
  }

  const sorted = [...target].sort((a, b) => {
    const ao = typeof a.display_order === 'number' ? a.display_order : null
    const bo = typeof b.display_order === 'number' ? b.display_order : null
    if (ao !== null && bo !== null && ao !== bo) return ao - bo
    const ac = str(a, 'created_at') ?? ''
    const bc = str(b, 'created_at') ?? ''
    return ac < bc ? -1 : ac > bc ? 1 : 0
  })
  return { data: sorted as T[], error: null }
}
