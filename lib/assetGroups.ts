// 資産のグループ分け（現金・預金 → 電子マネー・商品券 → 有価証券 → その他）。
// 支払方法の kind が分かっている資産は kind で分類する（名前のキーワードに
// 当たらない電子マネー、例: マルカ、が「その他」に落ちないように）。
// kind が other のものと、支払方法が無い資産だけ従来の名前判定に落とす
// （証券口座のように kind=other でも有価証券として見せたいものがあるため）。

export const ASSET_GROUPS: { label: string; names: string[]; keywords: string[] }[] = [
  { label: '現金・預金', names: ['美奈現金', '凌也現金', '住友銀行', 'イオン銀行', '淡路信用金庫', '山口銀行'], keywords: ['現金', '銀行', '信用金庫', '預金'] },
  { label: '電子マネー・商品券', names: ['美奈PayPay', '凌也PayPay', 'WAON', 'すもとペイ', '美奈すもとペイ', '凌也すもとペイ', '美奈はばタンPay＋', '凌也はばタンPay＋'], keywords: ['paypay', 'waon', 'ペイ', 'pay', 'はばタン', '商品券', 'ギフト券', '電子マネー', 'suica', 'icoca'] },
  { label: '有価証券', names: ['sbi証券積立', 'sbi証券個別株', 'nisa枠投資信託'], keywords: ['証券', '投資信託', 'nisa', '株式', '株', '積立'] },
  { label: 'その他', names: [], keywords: [] },
]

export const normalizeAssetName = (name: string) => name.replace(/[\s　]/g, '').toLowerCase()

export function assetGroupIndex(name: string, kind?: string | null): number {
  const n = normalizeAssetName(name)
  // 洲本ペイ2つは kind が電子マネー系でなくても表示上「電子マネー・商品券」
  // に入れる（美奈さん指定）。データの kind 自体は変えない。
  if (n === '美奈すもとペイ' || n === '凌也すもとペイ' || n === 'すもとペイ') return 1
  if (kind === 'cash' || kind === 'bank') return 0
  if (kind === 'emoney') return 1
  const exact = ASSET_GROUPS.findIndex(g => g.names.some(x => normalizeAssetName(x) === n))
  if (exact >= 0) return exact
  const byKeyword = ASSET_GROUPS.findIndex(g => g.keywords.some(k => n.includes(k.toLowerCase())))
  return byKeyword >= 0 ? byKeyword : ASSET_GROUPS.length - 1
}
