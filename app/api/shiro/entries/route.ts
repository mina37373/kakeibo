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
 *     { "account": "食費", "amount": 3240, "memo": "任意", "tax_rate": 8 }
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

type LineInput = { account?: unknown; amount?: unknown; memo?: unknown; tax_rate?: unknown; tax_included?: unknown }

const TAX_RATES = [0, 8, 10] as const
type TaxRate = (typeof TAX_RATES)[number]

function parseTaxRate(value: unknown): TaxRate | null | undefined {
  if (value === undefined || value === null) return null
  return (TAX_RATES as readonly unknown[]).includes(value) ? (value as TaxRate) : undefined
}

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

  const parsedLines: { account: string; amount: number; memo: string | null; tax_rate: TaxRate | null; tax_included: boolean | null }[] = []
  for (const line of lines) {
    const account = typeof line.account === 'string' ? line.account.trim() : ''
    const amount = typeof line.amount === 'number' ? line.amount : NaN
    if (!account) return badRequest('lines[].account は必須です')
    if (!Number.isInteger(amount) || amount <= 0) {
      return badRequest('lines[].amount は正の整数（円）で指定してください')
    }
    const taxRate = parseTaxRate(line.tax_rate)
    if (taxRate === undefined) {
      return badRequest('lines[].tax_rate は 0 / 8 / 10 のいずれかで指定してください')
    }
    if (line.tax_included !== undefined && typeof line.tax_included !== 'boolean') {
      return badRequest('lines[].tax_included は true / false で指定してください')
    }
    parsedLines.push({
      account,
      amount,
      memo: typeof line.memo === 'string' ? line.memo : null,
      tax_rate: taxRate,
      // amount は税込金額として受け取るため、税率指定時は既定で税込扱い
      // （既存レシート入力の保存形: 借方 tax_rate/tax_included、貸方 0/true）
      tax_included: taxRate === null ? null : (line.tax_included ?? true),
    })
  }

  // 科目・支払方法は世帯の既存マスタから名前で引く。無ければ作らずエラー。
  const [{ data: accounts, error: accError }, { data: pms, error: pmError }] =
    await Promise.all([
      fetchMaster<{ id: string; name: string; type: string }>(
        supabase, 'accounts', householdId,
      ),
      fetchMaster<{ id: string; name: string; kind: string; account_id: string }>(
        supabase, 'payment_methods', householdId,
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
      ...(line.tax_rate === null
        ? {}
        : { tax_rate: line.tax_rate, tax_included: line.tax_included }),
    },
    {
      transaction_id: txn.id,
      account_id: pm.account_id,
      debit_amount: 0,
      credit_amount: line.amount,
      ...(line.tax_rate === null ? {} : { tax_rate: 0, tax_included: true }),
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

/**
 * 既存取引の借方明細に税率だけを後付けする。
 * { "transaction_id": "...", "tax_rate": 8 }
 * 金額・科目・日付等は変更しない。貸方明細も変更しない。
 */
export async function PATCH(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase } = ctx

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return badRequest('JSONとして読み取れませんでした')
  }

  const transactionId =
    typeof body.transaction_id === 'string' ? body.transaction_id.trim() : ''
  if (!transactionId) return badRequest('transaction_id は必須です')
  const taxRate = parseTaxRate(body.tax_rate)
  if (taxRate === undefined || taxRate === null) {
    return badRequest('tax_rate は 0 / 8 / 10 のいずれかで指定してください')
  }

  const { data: txn, error: txnError } = await supabase
    .from('transactions')
    .select('id')
    .eq('id', transactionId)
    .maybeSingle()
  if (txnError) return dbError('取引の取得に失敗しました', txnError)
  if (!txn) {
    return NextResponse.json({ error: '取引が見つかりません' }, { status: 404 })
  }

  const { data: updated, error: updateError } = await supabase
    .from('journal_entries')
    .update({ tax_rate: taxRate })
    .eq('transaction_id', transactionId)
    .gt('debit_amount', 0)
    .select('id')
  if (updateError) return dbError('税率の更新に失敗しました', updateError)
  if (!updated || updated.length === 0) {
    return NextResponse.json(
      { error: '借方明細が見つかりません' },
      { status: 404 },
    )
  }

  return NextResponse.json({
    transaction_id: transactionId,
    tax_rate: taxRate,
    updated_entries: updated.length,
  })
}
