import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, dbError, fetchMaster, isErrorResponse } from '@/lib/shiro-api'

/**
 * シロ（Muse）がチャット経由で家計簿に支出を入力するためのエンドポイント。
 *
 * 認証: ヘッダー `x-shiro-secret` が環境変数 SHIRO_API_SECRET と一致すること。
 *       SHIRO_API_SECRET 未設定の間は 503 で無効。
 *
 * リクエスト例:
 * {
 *   "date": "2026-12-12",              // 必須 YYYY-MM-DD
 *   "description": "業務スーパー洲本店", // 必須 店名/摘要
 *   "memo": "レシートから入力",          // 任意
 *   "payment_method": "現金",            // 必須 payment_methods.name と完全一致
 *   "lines": [                          // 必須 借方明細（1行以上）
 *     { "account": "食費", "amount": 3240, "memo": "任意" }
 *   ]
 * }
 *
 * 仕訳は既存のレシート入力（app/dashboard/new/receipt）と同じ形:
 *   借方: lines の各科目 / 貸方: 支払方法に紐づく科目（payment_methods.account_id）
 * クレジットカード払いでも貸方はカード科目にする（クレカ引き落とし画面の残高計算に合わせる）。
 *
 * 科目名・支払方法名が既存にない場合は自動作成せず 400 エラーを返す
 * （科目を増やすのは設定画面から本人が行う）。既存データの変更・削除は行わない。
 */

type LineInput = { account?: unknown; amount?: unknown; memo?: unknown }

function badRequest(message: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status: 400 })
}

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

  const date = typeof body.date === 'string' ? body.date : ''
  const description =
    typeof body.description === 'string' ? body.description.trim() : ''
  const memo = typeof body.memo === 'string' ? body.memo : null
  const paymentMethodName =
    typeof body.payment_method === 'string' ? body.payment_method.trim() : ''
  const lines = Array.isArray(body.lines) ? (body.lines as LineInput[]) : []

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return badRequest('date は YYYY-MM-DD 形式で指定してください')
  }
  if (!description) return badRequest('description（店名/摘要）は必須です')
  if (!paymentMethodName) return badRequest('payment_method は必須です')
  if (lines.length === 0) return badRequest('lines は1行以上必要です')

  const parsedLines: { account: string; amount: number; memo: string | null }[] = []
  for (const line of lines) {
    const account = typeof line.account === 'string' ? line.account.trim() : ''
    const amount = typeof line.amount === 'number' ? line.amount : NaN
    if (!account) return badRequest('lines[].account は必須です')
    if (!Number.isInteger(amount) || amount <= 0) {
      return badRequest('lines[].amount は正の整数（円）で指定してください')
    }
    parsedLines.push({
      account,
      amount,
      memo: typeof line.memo === 'string' ? line.memo : null,
    })
  }

  // 科目・支払方法は世帯の既存マスタから名前で引く。無ければ作らずエラー。
  const [{ data: accounts, error: accError }, { data: pms, error: pmError }] =
    await Promise.all([
      fetchMaster<{ id: string; name: string; type: string }>(
        supabase, 'accounts', 'id, name, type', householdId,
      ),
      fetchMaster<{ id: string; name: string; kind: string; account_id: string }>(
        supabase, 'payment_methods', 'id, name, kind, account_id', householdId,
      ),
    ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmError) return dbError('支払方法の取得に失敗しました', pmError)

  const accountByName = new Map((accounts ?? []).map((a) => [a.name, a]))
  const unknownAccounts = [
    ...new Set(
      parsedLines.map((l) => l.account).filter((name) => !accountByName.has(name)),
    ),
  ]
  if (unknownAccounts.length > 0) {
    return badRequest('存在しない科目名です。設定画面で科目を追加してから再送してください', {
      unknown_accounts: unknownAccounts,
      available_accounts: (accounts ?? []).map((a) => a.name),
    })
  }

  const pm = (pms ?? []).find((p) => p.name === paymentMethodName)
  if (!pm) {
    return badRequest('存在しない支払方法名です', {
      available_payment_methods: (pms ?? []).map((p) => p.name),
    })
  }

  let { data: txn, error: txnError } = await supabase
    .from('transactions')
    .insert({ date, description, memo, created_by: userId, household_id: householdId })
    .select('id')
    .single()
  if (txnError) {
    // household_id 列が無い環境向けに、列なしで再試行する
    const retry = await supabase
      .from('transactions')
      .insert({ date, description, memo, created_by: userId })
      .select('id')
      .single()
    txn = retry.data
    txnError = retry.error
  }
  if (txnError || !txn) {
    return txnError
      ? dbError('取引の登録に失敗しました', txnError)
      : NextResponse.json({ error: '取引の登録に失敗しました' }, { status: 500 })
  }

  const entries = parsedLines.flatMap((line) => [
    {
      transaction_id: txn.id,
      account_id: accountByName.get(line.account)!.id,
      debit_amount: line.amount,
      credit_amount: 0,
      memo: line.memo,
    },
    {
      transaction_id: txn.id,
      account_id: pm.account_id,
      debit_amount: 0,
      credit_amount: line.amount,
    },
  ])
  const { error: entryError } = await supabase.from('journal_entries').insert(entries)
  if (entryError) {
    // 仕訳が入らなかった取引だけを取り消す（今回作った行のみ。既存データには触れない）
    await supabase.from('transactions').delete().eq('id', txn.id)
    return dbError('仕訳の登録に失敗しました', entryError)
  }

  return NextResponse.json(
    {
      transaction_id: txn.id,
      date,
      description,
      payment_method: pm.name,
      total: parsedLines.reduce((sum, l) => sum + l.amount, 0),
      lines: parsedLines,
    },
    { status: 201 },
  )
}
