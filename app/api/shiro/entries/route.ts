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
 *   "payment_method": "現金",            // payment_methods.name と完全一致
 *   "lines": [                          // 必須 借方明細（1行以上）
 *     { "account": "食費", "amount": 3240, "memo": "任意", "tax_rate": 8 },
 *     { "account": "食費", "amount": -67, "memo": "ポイント値引き" }
 *   ]  // 値引き明細はマイナスで指定可。lines の合計は正であること
 * }
 *
 * 貸方は payment_method（支払方法に紐づく科目）か、credit_account
 * （貸方科目名を直接指定。収入入力などに使う）のどちらか一方を必須とする。
 * 両方指定・どちらも無しは 400。収入入力の例:
 * { "date": "2026-12-01", "description": "洲本ペイ プレミアム分",
 *   "credit_account": "その他収入",
 *   "lines": [{ "account": "すもとペイ", "amount": 10000, "tax_rate": 0 }] }
 *
 * 仕訳は既存のレシート入力（app/dashboard/new/receipt）と同じ形:
 *   借方: lines の各科目 / 貸方: 支払方法に紐づく科目（payment_methods.account_id）
 *   または credit_account で指定した科目
 * クレジットカード払いでも貸方はカード科目にする（クレカ引き落とし画面の残高計算に合わせる）。
 *
 * 科目名・支払方法名が既存にない場合は自動作成せず 400 エラーを返す
 * （科目を増やすのは設定画面から本人が行う）。
 * 既存取引への変更は PATCH（税率の後付け・支払い口座の振り分け）と PUT（合計金額が同じ場合の
 * 明細差し替え）、および本人の指示で入力した取引の取り消し（DELETE）のみ。
 * それ以外の既存データの変更・削除は行わない。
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

/** 取引が自分の世帯のものか確認する。他世帯の取引は存在しないものとして扱う。 */
async function ownTransaction(
  supabase: ReturnType<typeof Object> & {
    from: (t: string) => any // eslint-disable-line @typescript-eslint/no-explicit-any
  },
  transactionId: string,
  householdId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from('transactions')
    .select('id, household_id')
    .eq('id', transactionId)
    .maybeSingle()
  return !!data && data.household_id === householdId
}

type ParsedLine = {
  account: string
  amount: number
  memo: string | null
  tax_rate: TaxRate | null
  tax_included: boolean | null
}

/** lines[] を検証して ParsedLine[] にする。問題があれば 400 レスポンスを返す。 */
function parseLines(raw: unknown): ParsedLine[] | NextResponse {
  const lines = Array.isArray(raw) ? (raw as LineInput[]) : []
  if (lines.length === 0) return badRequest('lines は1行以上必要です')

  const parsedLines: ParsedLine[] = []
  for (const line of lines) {
    const account = typeof line.account === 'string' ? line.account.trim() : ''
    const amount = typeof line.amount === 'number' ? line.amount : NaN
    if (!account) return badRequest('lines[].account は必須です')
    if (!Number.isInteger(amount) || amount === 0) {
      return badRequest('lines[].amount は0以外の整数（円）で指定してください。値引き明細はマイナスで指定できます')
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
  // 値引き（マイナス明細）を含めても、取引合計は正でなければならない
  const total = parsedLines.reduce((sum, l) => sum + l.amount, 0)
  if (total <= 0) {
    return badRequest('lines の合計は正の金額になるようにしてください（値引き明細はマイナスで指定できます）', { total })
  }
  return parsedLines
}

/** 明細から借方＋貸方の仕訳行を組み立てる。POST / PUT 共通。 */
function buildEntries(
  transactionId: string,
  parsedLines: ParsedLine[],
  accountByName: Map<string, { id: string }>,
  creditAccountId: string,
) {
  return parsedLines.flatMap((line) => [
    {
      transaction_id: transactionId,
      account_id: accountByName.get(line.account)!.id,
      debit_amount: line.amount,
      credit_amount: 0,
      memo: line.memo,
      ...(line.tax_rate === null
        ? {}
        : { tax_rate: line.tax_rate, tax_included: line.tax_included }),
    },
    {
      transaction_id: transactionId,
      account_id: creditAccountId,
      debit_amount: 0,
      credit_amount: line.amount,
      ...(line.tax_rate === null ? {} : { tax_rate: 0, tax_included: true }),
    },
  ])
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
  const creditAccountName =
    typeof body.credit_account === 'string' ? body.credit_account.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return badRequest('date は YYYY-MM-DD 形式で指定してください')
  }
  if (!description) return badRequest('description（店名/摘要）は必須です')
  // 貸方は payment_method（支払方法経由）か credit_account（科目直接指定）の
  // どちらか一方だけを受け付ける。
  if (paymentMethodName && creditAccountName) {
    return badRequest(
      'payment_method と credit_account はどちらか一方だけを指定してください',
    )
  }
  if (!paymentMethodName && !creditAccountName) {
    return badRequest(
      'payment_method か credit_account のどちらか一方を指定してください',
    )
  }
  const parsedLines = parseLines(body.lines)
  if (parsedLines instanceof NextResponse) return parsedLines

  // 科目・支払方法は世帯の既存マスタから名前で引く。無ければ作らずエラー。
  // credit_account 直接指定時は支払方法マスタは不要なので取得しない。
  const [{ data: accounts, error: accError }, pmResult] = await Promise.all([
    fetchMaster<{ id: string; name: string; type: string }>(
      supabase, 'accounts', householdId,
    ),
    paymentMethodName
      ? fetchMaster<{ id: string; name: string; kind: string; account_id: string }>(
          supabase, 'payment_methods', householdId,
        )
      : Promise.resolve({ data: null, error: null }),
  ])
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)
  if (pmResult.error) return dbError('支払方法の取得に失敗しました', pmResult.error)
  const pms = pmResult.data

  const accountByName = new Map((accounts ?? []).map((a) => [a.name, a]))
  const unknownAccounts = [
    ...new Set(
      [
        ...parsedLines.map((l) => l.account),
        ...(creditAccountName ? [creditAccountName] : []),
      ].filter((name) => !accountByName.has(name)),
    ),
  ]
  if (unknownAccounts.length > 0) {
    return badRequest('存在しない科目名です。設定画面で科目を追加してから再送してください', {
      unknown_accounts: unknownAccounts,
      available_accounts: (accounts ?? []).map((a) => a.name),
    })
  }

  // 貸方科目を決める。payment_method 経由は従来通り支払方法の科目、
  // credit_account 指定時はその科目そのもの。
  let creditAccountId: string
  let paymentMethod: string | null = null
  if (paymentMethodName) {
    const pm = (pms ?? []).find((p) => p.name === paymentMethodName)
    if (!pm) {
      return badRequest('存在しない支払方法名です', {
        available_payment_methods: (pms ?? []).map((p) => p.name),
      })
    }
    creditAccountId = pm.account_id
    paymentMethod = pm.name
  } else {
    creditAccountId = accountByName.get(creditAccountName)!.id
  }
  const creditAccount =
    creditAccountName ||
    (accounts ?? []).find((a) => a.id === creditAccountId)?.name ||
    null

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

  const entries = buildEntries(txn.id, parsedLines, accountByName, creditAccountId)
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
      payment_method: paymentMethod,
      credit_account: creditAccount,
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

  // 支払い口座の振り分け: { transaction_id, from_account, to_account }
  // 金額・日付・科目・税率は変えず、該当明細の account_id だけを付け替える。
  // 口座を分ける場合（例: すもとペイ → 美奈すもとペイ）に使う。
  const fromAccountName =
    typeof body.from_account === 'string' ? body.from_account.trim() : ''
  const toAccountName =
    typeof body.to_account === 'string' ? body.to_account.trim() : ''
  if (!(await ownTransaction(ctx.supabase, transactionId, ctx.householdId))) {
    return NextResponse.json({ error: '取引が見つかりません' }, { status: 404 })
  }
  if (fromAccountName || toAccountName) {
    if (!fromAccountName || !toAccountName) {
      return badRequest('from_account と to_account は両方指定してください')
    }
    if (fromAccountName === toAccountName) {
      return badRequest('from_account と to_account が同じです')
    }
    const { data: accounts, error: accError } = await fetchMaster<{
      id: string; name: string; type: string
    }>(supabase, 'accounts', ctx.householdId)
    if (accError) return dbError('勘定科目の取得に失敗しました', accError)
    const fromAccount = (accounts ?? []).find((a) => a.name === fromAccountName)
    const toAccount = (accounts ?? []).find((a) => a.name === toAccountName)
    if (!fromAccount || !toAccount) {
      return badRequest('存在しない科目名です', {
        unknown_accounts: [
          ...(!fromAccount ? [fromAccountName] : []),
          ...(!toAccount ? [toAccountName] : []),
        ],
      })
    }
    const { data: updated, error: updateError } = await supabase
      .from('journal_entries')
      .update({ account_id: toAccount.id })
      .eq('transaction_id', transactionId)
      .eq('account_id', fromAccount.id)
      .select('id')
    if (updateError) return dbError('口座の振り分けに失敗しました', updateError)
    if (!updated || updated.length === 0) {
      return NextResponse.json(
        { error: '振り分け対象の明細が見つかりません' },
        { status: 404 },
      )
    }
    return NextResponse.json({
      transaction_id: transactionId,
      from_account: fromAccountName,
      to_account: toAccountName,
      updated_entries: updated.length,
    })
  }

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

/**
 * 入力済み取引の明細を差し替える（入力し直し用）。
 * {
 *   "transaction_id": "...",
 *   "payment_method": "美奈PayPay",   // 任意。省略時は元の貸方科目を引き継ぐ
 *   "lines": [                        // 必須 新しい借方明細（1行以上）
 *     { "account": "おやつ代", "amount": 470, "memo": "堅あげポテト2袋", "tax_rate": 8 },
 *     { "account": "食費", "amount": 139, "memo": "昼ごはん", "tax_rate": 8 }
 *   ]
 * }
 *
 * 安全のための制約:
 * - 新しい明細の合計金額が元の取引合計（借方合計）と一致する場合のみ許可。
 *   不一致は 400 で、何も変更しない。
 * - 日付・摘要は変更できない（指定が元の値と違う場合は 400）。
 * - 科目名・支払方法名が既存にない場合は自動作成せず 400。
 * - 置き換えは既存明細の削除→新規明細の挿入。挿入に失敗したら
 *   元の明細を復元するよう試みる（レスポンスの restored で結果を返す）。
 */
export async function PUT(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return badRequest('JSONとして読み取れませんでした')
  }

  const transactionId =
    typeof body.transaction_id === 'string' ? body.transaction_id.trim() : ''
  if (!transactionId) return badRequest('transaction_id は必須です')
  const paymentMethodName =
    typeof body.payment_method === 'string' ? body.payment_method.trim() : ''
  const parsedLines = parseLines(body.lines)
  if (parsedLines instanceof NextResponse) return parsedLines
  const newTotal = parsedLines.reduce((sum, l) => sum + l.amount, 0)

  const { data: txn, error: txnError } = await supabase
    .from('transactions')
    .select('id, date, description, household_id')
    .eq('id', transactionId)
    .maybeSingle()
  if (txnError) return dbError('取引の取得に失敗しました', txnError)
  if (!txn || txn.household_id !== householdId) {
    return NextResponse.json({ error: '取引が見つかりません' }, { status: 404 })
  }
  // 日付・摘要は変更不可。指定されていて元の値と違う場合は受け付けない。
  if (typeof body.date === 'string' && body.date !== txn.date) {
    return badRequest('date は変更できません', { date: txn.date })
  }
  if (
    typeof body.description === 'string' &&
    body.description.trim() !== txn.description
  ) {
    return badRequest('description は変更できません', {
      description: txn.description,
    })
  }

  // 元の明細を取得（合計の照合・貸方科目の引き継ぎ・失敗時の復元に使う）。
  // 存在未確認のカラム名をクエリに書かないため select('*')。
  const { data: existing, error: existingError } = await supabase
    .from('journal_entries')
    .select('*')
    .eq('transaction_id', transactionId)
  if (existingError) return dbError('明細の取得に失敗しました', existingError)
  if (!existing || existing.length === 0) {
    return NextResponse.json(
      { error: '明細が見つかりません' },
      { status: 404 },
    )
  }
  const originalTotal = existing.reduce(
    (sum, e) => sum + (Number(e.debit_amount) || 0),
    0,
  )
  if (newTotal !== originalTotal) {
    return badRequest(
      '合計金額が元の取引合計と一致しません。金額を変える入力し直しはできません',
      { original_total: originalTotal, new_total: newTotal },
    )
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

  // 貸方科目: payment_method 指定時はその支払方法の科目。
  // 省略時は元の貸方科目を引き継ぐ（複数あって決められない場合は指定を促す）。
  let creditAccountId: string
  let paymentMethod: string | null = null
  if (paymentMethodName) {
    const pm = (pms ?? []).find((p) => p.name === paymentMethodName)
    if (!pm) {
      return badRequest('存在しない支払方法名です', {
        available_payment_methods: (pms ?? []).map((p) => p.name),
      })
    }
    creditAccountId = pm.account_id
    paymentMethod = pm.name
  } else {
    const creditAccountIds = [
      ...new Set(
        existing
          .filter((e) => (Number(e.credit_amount) || 0) > 0)
          .map((e) => e.account_id as string),
      ),
    ]
    if (creditAccountIds.length !== 1) {
      return badRequest(
        '元の貸方科目を1つに決められません。payment_method を指定してください',
        { available_payment_methods: (pms ?? []).map((p) => p.name) },
      )
    }
    creditAccountId = creditAccountIds[0]
    paymentMethod =
      (pms ?? []).find((p) => p.account_id === creditAccountId)?.name ?? null
  }

  const newEntries = buildEntries(
    transactionId,
    parsedLines,
    accountByName,
    creditAccountId,
  )

  // 置き換え: 既存明細を削除してから新規明細を挿入する。
  // 復元用に元の明細を保持しておく（id は付け直しになるため除く）。
  const backup = existing.map((e) => {
    const rest = { ...(e as Record<string, unknown>) }
    delete rest.id
    return rest
  })
  const { error: deleteError } = await supabase
    .from('journal_entries')
    .delete()
    .eq('transaction_id', transactionId)
  if (deleteError) return dbError('明細の削除に失敗しました', deleteError)

  const { error: insertError } = await supabase
    .from('journal_entries')
    .insert(newEntries)
  if (insertError) {
    // 新規明細が入らなかったら、元の明細を復元するよう試みる
    const { error: restoreError } = await supabase
      .from('journal_entries')
      .insert(backup)
    if (restoreError) {
      return NextResponse.json(
        {
          error:
            '明細の差し替えに失敗し、元の明細の復元もできませんでした。家計簿アプリで取引を確認してください',
          transaction_id: transactionId,
          restored: false,
        },
        { status: 500 },
      )
    }
    const res = dbError('明細の登録に失敗しました（元の明細に戻しました）', insertError)
    const payload = (await res.json()) as Record<string, unknown>
    return NextResponse.json(
      { ...payload, transaction_id: transactionId, restored: true },
      { status: 500 },
    )
  }

  return NextResponse.json({
    transaction_id: transactionId,
    date: txn.date,
    description: txn.description,
    payment_method: paymentMethod,
    total: newTotal,
    lines: parsedLines,
    replaced_entries: existing.length,
  })
}

/**
 * 取引を1件削除する（本人の指示で入力した取引の取り消し用）。
 * { "transaction_id": "..." }
 * 該当取引の journal_entries と transactions を削除する。
 * 取引が存在しない場合は 404。明細の削除後に取引の削除に失敗したら、
 * 元の明細を復元するよう試みる（レスポンスの restored で結果を返す）。
 */
export async function DELETE(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase } = ctx

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    // ボディなしの場合はクエリパラメータで受け付ける
  }
  const transactionId =
    (typeof body.transaction_id === 'string' ? body.transaction_id.trim() : '') ||
    (req.nextUrl.searchParams.get('transaction_id') ?? '').trim()
  if (!transactionId) return badRequest('transaction_id は必須です')

  const { data: txn, error: txnError } = await supabase
    .from('transactions')
    .select('id, date, description, household_id')
    .eq('id', transactionId)
    .maybeSingle()
  if (txnError) return dbError('取引の取得に失敗しました', txnError)
  if (!txn || txn.household_id !== ctx.householdId) {
    return NextResponse.json({ error: '取引が見つかりません' }, { status: 404 })
  }

  // 復元用に元の明細を保持しておく（id は付け直しになるため除く）。
  // 存在未確認のカラム名をクエリに書かないため select('*')。
  const { data: existing, error: existingError } = await supabase
    .from('journal_entries')
    .select('*')
    .eq('transaction_id', transactionId)
  if (existingError) return dbError('明細の取得に失敗しました', existingError)
  const backup = (existing ?? []).map((e) => {
    const rest = { ...(e as Record<string, unknown>) }
    delete rest.id
    return rest
  })

  const { error: entriesDeleteError } = await supabase
    .from('journal_entries')
    .delete()
    .eq('transaction_id', transactionId)
  if (entriesDeleteError) {
    return dbError('明細の削除に失敗しました', entriesDeleteError)
  }

  const { data: deleted, error: txnDeleteError } = await supabase
    .from('transactions')
    .delete()
    .eq('id', transactionId)
    .select('id')
  if (txnDeleteError || !deleted || deleted.length === 0) {
    // 取引が消えなかったら、元の明細を復元するよう試みる
    let restored = backup.length === 0
    if (backup.length > 0) {
      const { error: restoreError } = await supabase
        .from('journal_entries')
        .insert(backup)
      restored = !restoreError
    }
    if (!restored) {
      return NextResponse.json(
        {
          error:
            '取引の削除に失敗し、元の明細の復元もできませんでした。家計簿アプリで取引を確認してください',
          transaction_id: transactionId,
          restored: false,
        },
        { status: 500 },
      )
    }
    if (txnDeleteError) {
      const res = dbError('取引の削除に失敗しました（元の明細に戻しました）', txnDeleteError)
      const payload = (await res.json()) as Record<string, unknown>
      return NextResponse.json(
        { ...payload, transaction_id: transactionId, restored: true },
        { status: 500 },
      )
    }
    return NextResponse.json({ error: '取引が見つかりません' }, { status: 404 })
  }

  return NextResponse.json({
    transaction_id: transactionId,
    date: txn.date,
    description: txn.description,
    deleted_entries: backup.length,
  })
}
