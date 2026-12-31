import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { hashApiKey, serviceClient } from '@/lib/shiro-api'

/**
 * Muse連携用の合言葉（世帯ごとのAPIキー）の発行・一覧・失効。
 * ログイン中の本人（Supabaseのアクセストークン）だけが、自分の世帯の
 * 合言葉を扱える。合言葉の平文は発行時に一度だけ返し、DBには
 * SHA-256ハッシュだけを保存する。
 */

async function currentUser(req: NextRequest) {
  const supabase = serviceClient()
  if (!supabase) return { error: NextResponse.json({ error: 'サーバー設定が未完了です' }, { status: 503 }) }
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return { error: NextResponse.json({ error: 'ログインが必要です' }, { status: 401 }) }
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) {
    return { error: NextResponse.json({ error: 'ログインが必要です' }, { status: 401 }) }
  }
  const { data: member } = await supabase
    .from('household_members')
    .select('household_id')
    .eq('user_id', data.user.id)
    .order('joined_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (!member) {
    return { error: NextResponse.json({ error: '世帯が見つかりません' }, { status: 404 }) }
  }
  return { supabase, userId: data.user.id, householdId: member.household_id as string }
}

export async function GET(req: NextRequest) {
  const ctx = await currentUser(req)
  if ('error' in ctx) return ctx.error
  const { data, error } = await ctx.supabase
    .from('household_api_keys')
    .select('id, label, created_at, revoked_at')
    .eq('household_id', ctx.householdId)
    .order('created_at', { ascending: false })
  if (error) {
    return NextResponse.json(
      { error: '合言葉の一覧を取得できませんでした（準備中かもしれません）' },
      { status: 500 },
    )
  }
  return NextResponse.json({ keys: data ?? [] })
}

export async function POST(req: NextRequest) {
  const ctx = await currentUser(req)
  if ('error' in ctx) return ctx.error
  let label = 'Muse連携'
  try {
    const body = (await req.json()) as Record<string, unknown>
    if (typeof body.label === 'string' && body.label.trim()) label = body.label.trim().slice(0, 50)
  } catch {
    // ラベルなしでも発行できる
  }
  const key = 'kb_' + randomBytes(32).toString('base64url')
  const { data, error } = await ctx.supabase
    .from('household_api_keys')
    .insert({
      household_id: ctx.householdId,
      user_id: ctx.userId,
      key_hash: hashApiKey(key),
      label,
    })
    .select('id, label, created_at')
    .single()
  if (error || !data) {
    return NextResponse.json(
      { error: '合言葉を発行できませんでした（準備中かもしれません）' },
      { status: 500 },
    )
  }
  // 平文はこの一度だけ返す。再表示はできない。
  return NextResponse.json({ ...data, key }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const ctx = await currentUser(req)
  if ('error' in ctx) return ctx.error
  let id = ''
  try {
    const body = (await req.json()) as Record<string, unknown>
    if (typeof body.id === 'string') id = body.id
  } catch {
    // id なしは下で 400
  }
  if (!id) return NextResponse.json({ error: 'id が必要です' }, { status: 400 })
  const { data, error } = await ctx.supabase
    .from('household_api_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('household_id', ctx.householdId)
    .is('revoked_at', null)
    .select('id')
  if (error) return NextResponse.json({ error: '失効できませんでした' }, { status: 500 })
  if (!data || data.length === 0) {
    return NextResponse.json({ error: '対象の合言葉が見つかりません' }, { status: 404 })
  }
  return NextResponse.json({ revoked: id })
}
