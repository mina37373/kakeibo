import { NextRequest, NextResponse } from 'next/server'
import { authorizeShiro, dbError, fetchMaster, isErrorResponse } from '@/lib/shiro-api'

/**
 * Muse連携の合言葉で支出・収入科目を作るためのAPI。
 * 支払方法作成用の POST /api/shiro/accounts とは分ける。
 * 科目は合言葉に紐づいた世帯（authorizeShiro が決めた householdId）にだけ作る。
 */

const COST_TYPES = ['固定費', '生活費', '特別費'] as const
const INCOME_TYPES = ['定期収入', '臨時収入'] as const
type CostType = (typeof COST_TYPES)[number]
type IncomeType = (typeof INCOME_TYPES)[number]
type CategoryType = 'expense' | 'income'

type AccountRow = {
  id: string
  name: string
  type: string
  cost_type?: string | null
  income_type?: string | null
  display_order?: number | null
}

function badRequest(message: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...extra }, { status: 400 })
}

function categoryJson(
  row: { name: string; type: string; cost_type?: string | null; income_type?: string | null },
  created?: boolean,
) {
  return {
    name: row.name,
    type: row.type,
    cost_type: row.type === 'expense' ? (row.cost_type ?? '生活費') : null,
    income_type: row.type === 'income' ? (row.income_type ?? '定期収入') : null,
    ...(created === undefined ? {} : { created }),
  }
}

/** 合言葉の世帯の支出・収入科目一覧（読み取り専用）。 */
export async function GET(req: NextRequest) {
  const ctx = await authorizeShiro(req)
  if (isErrorResponse(ctx)) return ctx
  const { supabase, householdId } = ctx

  const { data: accounts, error } = await fetchMaster<AccountRow>(
    supabase, 'accounts', householdId,
  )
  if (error) return dbError('勘定科目の取得に失敗しました', error)

  return NextResponse.json({
    categories: (accounts ?? [])
      .filter((a) => a.type === 'expense' || a.type === 'income')
      .map((a) => categoryJson(a)),
  })
}

/**
 * 支出・収入科目を新規作成する。本人の指示で科目を増やす場合のみ使う。
 * 支出: { "name": "ペット費", "type": "expense", "cost_type": "生活費" }
 * 収入: { "name": "副収入", "type": "income", "income_type": "臨時収入" }
 * type 省略時は expense、cost_type 省略時は 生活費、income_type 省略時は 定期収入。
 * 同名・同種類が既にあれば作らず既存を返す（冪等、区分も変更しない）。
 * 同名で種類が違う場合（資産・負債科目を含む）は 409。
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

  const type = (typeof body.type === 'string' ? body.type : 'expense') as CategoryType
  if (type !== 'expense' && type !== 'income') {
    return badRequest('type は expense / income のいずれかで指定してください')
  }

  let costType: CostType | null = null
  let incomeType: IncomeType | null = null
  if (type === 'expense') {
    if (body.income_type !== undefined && body.income_type !== null) {
      return badRequest('支出科目に income_type は指定できません。cost_type を使ってください')
    }
    costType = (typeof body.cost_type === 'string' ? body.cost_type : '生活費') as CostType
    if (!(COST_TYPES as readonly string[]).includes(costType)) {
      return badRequest(`cost_type は ${COST_TYPES.join(' / ')} のいずれかで指定してください`)
    }
  } else {
    if (body.cost_type !== undefined && body.cost_type !== null) {
      return badRequest('収入科目に cost_type は指定できません。income_type を使ってください')
    }
    incomeType = (typeof body.income_type === 'string' ? body.income_type : '定期収入') as IncomeType
    if (!(INCOME_TYPES as readonly string[]).includes(incomeType)) {
      return badRequest(`income_type は ${INCOME_TYPES.join(' / ')} のいずれかで指定してください`)
    }
  }

  const { data: accounts, error: accError } = await fetchMaster<AccountRow>(
    supabase, 'accounts', householdId,
  )
  if (accError) return dbError('勘定科目の取得に失敗しました', accError)

  const existing = (accounts ?? []).find((a) => a.name === name)
  if (existing) {
    if (existing.type !== type) {
      return NextResponse.json(
        { error: '同名の科目が別の種類で存在します', existing_type: existing.type },
        { status: 409 },
      )
    }
    return NextResponse.json(categoryJson(existing, false))
  }

  // 同じ種類の末尾に置く。収入は設定画面の並び替えと同じく 1000 番台を基準にする。
  const sameType = (accounts ?? []).filter((a) => a.type === type)
  const maxOrder = sameType.reduce(
    (max, a) => Math.max(max, typeof a.display_order === 'number' ? a.display_order : -1),
    -1,
  )
  const displayOrder = maxOrder >= 0 ? maxOrder + 1 : type === 'income' ? 1000 : 0

  const { data: inserted, error: insertError } = await supabase
    .from('accounts')
    .insert({
      name,
      type,
      display_order: displayOrder,
      household_id: householdId,
      cost_type: costType,
      income_type: incomeType,
      is_fixed: type === 'expense' ? costType === '固定費' : false,
      is_deduction: false,
    })
    .select('name, type, cost_type, income_type')
    .single()
  if (insertError || !inserted) {
    return insertError
      ? dbError('科目の登録に失敗しました', insertError)
      : NextResponse.json({ error: '科目の登録に失敗しました' }, { status: 500 })
  }

  return NextResponse.json(categoryJson(inserted, true), { status: 201 })
}
