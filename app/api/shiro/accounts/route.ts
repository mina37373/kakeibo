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
      fetchMaster<{ name: string; type: string; cost_type?: string | null; income_type?: string | null }>(
        supabase, 'accounts', householdId,
      ),
      fetchMaster<{ name: string; kind: string }>(supabase, 'payment_methods', householdId),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  return NextResponse.json({
    accounts: (accounts ?? []).map((a) => ({
      name: a.name,
      type: a.type,
      cost_type: a.type === 'expense' ? (a.cost_type ?? '生活費') : null,
      income_type: a.type === 'income' ? (a.income_type ?? '定期収入') : null,
    })),
    payment_methods: (pms ?? []).map((p) => ({ name: p.name, kind: p.kind })),
  })
}

const PM_KINDS = ['cash', 'emoney', 'bank', 'other', 'credit_card', 'other_liability'] as const
type PmKind = (typeof PM_KINDS)[number]

function badRequest(message: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status: 400 })
}

/**
 * 支払い方法（＋紐づく勘定科目）を新規作成する。本人の指示で口座を増やす場合のみ使う。
 * { "name": "すもとペイ（美奈）", "kind": "emoney" }
 * kind は設定画面の支払い方法追加と同じ区分。credit_card / other_liability は
 * 負債科目、それ以外は資産科目として作る（設定画面の addPaymentMethod と同じ形）。
 * 同名の支払い方法が既にあれば作らずに既存を返す（冪等）。kind が違う場合は 409。
 * 同名の科目だけが既にある場合は、その科目に支払い方法を紐づける。
 */
export async function POST(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return badRequest('JSONとして読み取れませんでした')
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) return badRequest('name は必須です')
  const kind = (typeof body.kind === 'string' ? body.kind : 'emoney') as PmKind
  if (!(PM_KINDS as readonly string[]).includes(kind)) {
    return badRequest(`kind は ${PM_KINDS.join(' / ')} のいずれかで指定してください`)
  }
  const accountType = kind === 'credit_card' || kind === 'other_liability' ? 'liability' : 'asset'
  const closingDay =
    kind === 'credit_card' && Number.isInteger(body.closing_day) ? (body.closing_day as number) : null
  const paymentDay =
    kind === 'credit_card' && Number.isInteger(body.payment_day) ? (body.payment_day as number) : null
  if (
    (closingDay !== null && (closingDay < 1 || closingDay > 31)) ||
    (paymentDay !== null && (paymentDay < 1 || paymentDay > 31))
  ) {
    return badRequest('closing_day / payment_day は1〜31で指定してください')
  }

  const [{ data: accounts, error: accError }, { data: pms, error: pmError }] =
    await Promise.all([
      fetchMaster<{ id: string; name: string; type: string }>(supabase, 'accounts', householdId),
      fetchMaster<{ id: string; name: string; kind: string; account_id: string }>(
        supabase, 'payment_methods', householdId,
      ),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  const existingPm = (pms ?? []).find((p) => p.name === name)
  if (existingPm) {
    if (existingPm.kind !== kind) {
      return NextResponse.json(
        { error: '同名の支払い方法が別の区分で存在します', existing_kind: existingPm.kind },
        { status: 409 },
      )
    }
    return NextResponse.json({
      name,
      kind,
      account_type: accountType,
      created: false,
    })
  }

  // 同名科目があれば流用、無ければ新規作成（設定画面と同じ display_order: 99）
  let accountId: string
  let createdAccount = false
  const existingAccount = (accounts ?? []).find((a) => a.name === name)
  if (existingAccount) {
    if (existingAccount.type !== accountType) {
      return NextResponse.json(
        { error: '同名の科目が別の区分で存在します', existing_type: existingAccount.type },
        { status: 409 },
      )
    }
    accountId = existingAccount.id
  } else {
    let { data: acc, error: insertError } = await supabase
      .from('accounts')
      .insert({ name, type: accountType, display_order: 99, household_id: householdId })
      .select('id')
      .single()
    if (insertError) {
      // household_id 列が無い環境向けに、列なしで再試行する
      const retry = await supabase
        .from('accounts')
        .insert({ name, type: accountType, display_order: 99 })
        .select('id')
        .single()
      acc = retry.data
      insertError = retry.error
    }
    if (insertError || !acc) {
      return insertError
        ? dbError('勘定科目の登録に失敗しました', insertError)
        : NextResponse.json({ error: '勘定科目の登録に失敗しました' }, { status: 500 })
    }
    accountId = acc.id
    createdAccount = true
  }

  let { error: pmInsertError } = await supabase.from('payment_methods').insert({
    name,
    kind,
    account_id: accountId,
    household_id: householdId,
    closing_day: closingDay,
    payment_day: paymentDay,
  })
  if (pmInsertError) {
    const retry = await supabase.from('payment_methods').insert({
      name,
      kind,
      account_id: accountId,
      closing_day: closingDay,
      payment_day: paymentDay,
    })
    pmInsertError = retry.error
  }
  if (pmInsertError) {
    // 今回作った科目だけを取り消す（既存データには触れない）
    if (createdAccount) {
      await supabase.from('accounts').delete().eq('id', accountId)
    }
    return dbError('支払方法の登録に失敗しました', pmInsertError)
  }

  return NextResponse.json(
    { name, kind, account_type: accountType, created: true },
    { status: 201 },
  )
}

/**
 * 支払い方法（＋紐づく勘定科目）を削除する。本人の指示で不要な口座を消す場合のみ使う。
 * { "name": "すもとペイ" }
 * 設定画面の削除と同じ形だが安全側に倒し、紐づく科目に仕訳が1件でもあれば
 * 支払い方法も科目も消さずに 409 を返す（過去の取引を壊さないため）。
 * 仕訳が無ければ支払い方法と科目の両方を削除する。
 */
export async function DELETE(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return badRequest('JSONとして読み取れませんでした')
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) return badRequest('name は必須です')

  const [{ data: accounts, error: accError }, { data: pms, error: pmError }] =
    await Promise.all([
      fetchMaster<{ id: string; name: string; type: string }>(supabase, 'accounts', householdId),
      fetchMaster<{ id: string; name: string; kind: string; account_id: string }>(
        supabase, 'payment_methods', householdId,
      ),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  const pm = (pms ?? []).find((p) => p.name === name)
  const account = (accounts ?? []).find((a) => a.name === name)
  if (!pm && !account) {
    return NextResponse.json({ error: '同名の支払い方法・科目がありません' }, { status: 404 })
  }

  // 紐づく科目（支払い方法の account_id と同名科目の両方）に仕訳があれば消さない
  const accountIds = [...new Set([pm?.account_id, account?.id].filter(Boolean) as string[])]
  for (const accountId of accountIds) {
    const { count, error: countError } = await supabase
      .from('journal_entries')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if (countError) return dbError('仕訳の確認に失敗しました', countError)
    if (count) {
      return NextResponse.json(
        { error: '仕訳が残っているため削除できません', entries: count },
        { status: 409 },
      )
    }
  }

  if (pm) {
    const { error: pmDeleteError } = await supabase
      .from('payment_methods')
      .delete()
      .eq('id', pm.id)
    if (pmDeleteError) return dbError('支払方法の削除に失敗しました', pmDeleteError)
  }
  for (const accountId of accountIds) {
    const { error: accDeleteError } = await supabase
      .from('accounts')
      .delete()
      .eq('id', accountId)
    if (accDeleteError) return dbError('勘定科目の削除に失敗しました', accDeleteError)
  }

  return NextResponse.json({ name, deleted: true })
}
