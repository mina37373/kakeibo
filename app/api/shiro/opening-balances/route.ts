import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, dbError, fetchMaster, isErrorResponse } from '@/lib/shiro-api'

/**
 * Muse連携の合言葉で繰越残高（使い始め時点の残高）を口座ごとに設定するAPI。
 *
 * 設定画面の「繰越残高管理」は保存時に全口座分を置き換えるが、
 * このAPIは指定した1口座分だけを置き換え、他の口座の繰越残高は消さない。
 * 保存形式は設定画面と同じ: date 2000-01-01 / description「繰越残高」の
 * 取引1件＋仕訳1件（資産は借方、負債は貸方）。
 * 対象は合言葉の世帯の資産・負債科目だけ。他世帯・支出・収入科目は拒否する。
 */

type AccountRow = {
  id: string
  name: string
  type: string
}

type OpeningEntry = {
  id: string
  transaction_id: string
  account_id: string
  debit_amount: number | null
  credit_amount: number | null
}

function badRequest(message: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status: 400 })
}

function amountOf(entry: OpeningEntry, type: string): number {
  return type === 'liability'
    ? (entry.credit_amount ?? 0)
    : (entry.debit_amount ?? 0)
}

/** 合言葉の世帯の繰越仕訳をすべて取得する（読み取りのみ）。 */
async function fetchOpeningEntries(
  supabase: Parameters<typeof fetchMaster>[0],
  householdId: string,
): Promise<{ data: OpeningEntry[] | null; error: { message?: string } | null }> {
  const { data: txns, error: txnError } = await supabase
    .from('transactions')
    .select('id')
    .eq('description', '繰越残高')
    .eq('household_id', householdId)
  if (txnError) return { data: null, error: txnError }
  const ids = (txns ?? []).map((t: { id: string }) => t.id)
  if (ids.length === 0) return { data: [], error: null }

  const entries: OpeningEntry[] = []
  // in() の件数が増えても漏れないよう分割して取得する
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('journal_entries')
      .select('id, transaction_id, account_id, debit_amount, credit_amount')
      .in('transaction_id', ids.slice(i, i + 200))
    if (error) return { data: null, error }
    entries.push(...((data ?? []) as OpeningEntry[]))
  }
  return { data: entries, error: null }
}

async function listOpeningBalances(
  supabase: Parameters<typeof fetchMaster>[0],
  householdId: string,
) {
  const { data: accounts, error: accError } = await fetchMaster<AccountRow>(
    supabase, 'accounts', householdId,
  )
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)

  const { data: entries, error: entryError } = await fetchOpeningEntries(supabase, householdId)
  if (entryError || !entries) {
    return dbError('繰越残高の取得に失敗しました', entryError ?? {})
  }

  const byAccount = new Map<string, number>()
  const accountById = new Map((accounts ?? []).map((a) => [a.id, a]))
  for (const e of entries) {
    const acc = accountById.get(e.account_id)
    if (!acc) continue
    byAccount.set(e.account_id, (byAccount.get(e.account_id) ?? 0) + amountOf(e, acc.type))
  }

  return NextResponse.json({
    opening_balances: (accounts ?? [])
      .filter((a) => a.type === 'asset' || a.type === 'liability')
      .map((a) => ({
        account: a.name,
        type: a.type,
        amount: byAccount.get(a.id) ?? 0,
        has_opening_balance: byAccount.has(a.id),
      })),
  })
}

/** 合言葉の世帯の資産・負債科目ごとの現在の繰越残高一覧（読み取り専用）。 */
export async function GET(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  return listOpeningBalances(ctx.supabase, ctx.householdId)
}

/**
 * 繰越残高を1口座分だけ設定する。他の口座の繰越残高は変更しない。
 * { "account": "現金", "amount": 12345 }
 * amount は0以上の整数（円）。0を指定するとその口座の繰越残高だけを取り除く。
 * 既存の繰越残高があればその口座分だけ置き換える。
 */
export async function POST(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId, userId } = ctx

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return badRequest('JSONとして読み取れませんでした')
  }

  const accountName = typeof body.account === 'string' ? body.account.trim() : ''
  if (!accountName) return badRequest('account は必須です（資産・負債科目の名前）')

  const amount = body.amount
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0) {
    return badRequest('amount は0以上の整数（円）で指定してください')
  }

  const { data: accounts, error: accError } = await fetchMaster<AccountRow>(
    supabase, 'accounts', householdId,
  )
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)

  const matches = (accounts ?? []).filter((a) => a.name === accountName)
  if (matches.length === 0) {
    return badRequest('その名前の科目が合言葉の世帯にありません', { account: accountName })
  }
  if (matches.length > 1) {
    return NextResponse.json(
      { error: '同名の科目が複数あるため特定できません', account: accountName },
      { status: 409 },
    )
  }
  const account = matches[0]
  if (account.type !== 'asset' && account.type !== 'liability') {
    return badRequest('繰越残高を設定できるのは資産・負債科目だけです', {
      account: accountName,
      type: account.type,
    })
  }
  const isLiability = account.type === 'liability'
  const debit = isLiability ? 0 : amount
  const credit = isLiability ? amount : 0

  const { data: entries, error: entryError } = await fetchOpeningEntries(supabase, householdId)
  if (entryError || !entries) {
    return dbError('繰越残高の取得に失敗しました', entryError ?? {})
  }
  const mine = entries.filter((e) => e.account_id === account.id)
  const previousAmount = mine.reduce((s, e) => s + amountOf(e, account.type), 0)

  if (amount === 0) {
    // この口座の繰越仕訳だけを取り除く（他の口座はそのまま）
    if (mine.length > 0) {
      const { error: delEntryError } = await supabase
        .from('journal_entries')
        .delete()
        .in('id', mine.map((e) => e.id))
      if (delEntryError) return dbError('繰越残高の削除に失敗しました', delEntryError)
      // 仕訳が無くなった繰越取引だけを消す（他口座の仕訳が残る取引は残す）
      for (const txnId of [...new Set(mine.map((e) => e.transaction_id))]) {
        const { data: rest, error: restError } = await supabase
          .from('journal_entries')
          .select('id')
          .eq('transaction_id', txnId)
          .limit(1)
        if (restError) return dbError('繰越残高の削除に失敗しました', restError)
        if (!rest || rest.length === 0) {
          const { error: delTxnError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', txnId)
            .eq('household_id', householdId)
            .eq('description', '繰越残高')
          if (delTxnError) return dbError('繰越残高の削除に失敗しました', delTxnError)
        }
      }
    }
  } else if (mine.length > 0) {
    // 既存の仕訳をその場で書き換える（取引・他口座には触らない）。
    // 同じ口座に複数ある場合は1件目に寄せ、残りの繰越仕訳だけを取り除く。
    const [first, ...extra] = mine
    const { error: updateError } = await supabase
      .from('journal_entries')
      .update({ debit_amount: debit, credit_amount: credit })
      .eq('id', first.id)
    if (updateError) return dbError('繰越残高の更新に失敗しました', updateError)
    if (extra.length > 0) {
      const { error: delEntryError } = await supabase
        .from('journal_entries')
        .delete()
        .in('id', extra.map((e) => e.id))
      if (delEntryError) return dbError('繰越残高の更新に失敗しました', delEntryError)
      for (const txnId of [...new Set(extra.map((e) => e.transaction_id))]) {
        if (txnId === first.transaction_id) continue
        const { data: rest, error: restError } = await supabase
          .from('journal_entries')
          .select('id')
          .eq('transaction_id', txnId)
          .limit(1)
        if (restError) return dbError('繰越残高の更新に失敗しました', restError)
        if (!rest || rest.length === 0) {
          const { error: delTxnError } = await supabase
            .from('transactions')
            .delete()
            .eq('id', txnId)
            .eq('household_id', householdId)
            .eq('description', '繰越残高')
          if (delTxnError) return dbError('繰越残高の更新に失敗しました', delTxnError)
        }
      }
    }
  } else {
    const { data: txn, error: txnError } = await supabase
      .from('transactions')
      .insert({
        date: '2000-01-01',
        description: '繰越残高',
        created_by: userId,
        household_id: householdId,
      })
      .select('id')
      .single()
    if (txnError || !txn) {
      return txnError
        ? dbError('繰越残高の登録に失敗しました', txnError)
        : NextResponse.json({ error: '繰越残高の登録に失敗しました' }, { status: 500 })
    }
    const { error: insertError } = await supabase.from('journal_entries').insert([
      {
        transaction_id: txn.id,
        account_id: account.id,
        debit_amount: debit,
        credit_amount: credit,
      },
    ])
    if (insertError) {
      // 仕訳のない繰越取引を残さない
      await supabase.from('transactions').delete().eq('id', txn.id)
      return dbError('繰越残高の登録に失敗しました', insertError)
    }
  }

  // 読み返して確認できる形で返す
  const { data: after, error: afterError } = await fetchOpeningEntries(supabase, householdId)
  if (afterError || !after) {
    return dbError('繰越残高の読み返しに失敗しました', afterError ?? {})
  }
  const currentAmount = after
    .filter((e) => e.account_id === account.id)
    .reduce((s, e) => s + amountOf(e, account.type), 0)

  return NextResponse.json({
    account: account.name,
    type: account.type,
    amount: currentAmount,
    previous_amount: previousAmount,
    has_opening_balance: amount > 0,
  })
}
