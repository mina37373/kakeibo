// 文字サイズ設定（端末ごとに localStorage へ保存する）
// 母さんのスマホだけ大きくするなど、使う人・端末ごとに選べる。
// 実際の大きさは globals.css の html[data-font-size="..."] で決まる。
// layout.tsx の初期化スクリプトも同じキー・値を使うので、変更時は両方そろえる。

export type FontSizeId = 'standard' | 'large' | 'xlarge'

export const FONT_SIZE_STORAGE_KEY = 'kakeibo-font-size'

export const FONT_SIZE_OPTIONS: { id: FontSizeId; label: string; description: string }[] = [
  { id: 'standard', label: '標準', description: '今までどおりの大きさ' },
  { id: 'large', label: '大きめ', description: '文字とボタンが少し大きく' },
  { id: 'xlarge', label: 'もっと大きめ', description: 'さらに大きく読みやすく' },
]

export function isFontSizeId(value: string | null): value is FontSizeId {
  return value === 'standard' || value === 'large' || value === 'xlarge'
}

export function getStoredFontSize(): FontSizeId {
  try {
    const saved = localStorage.getItem(FONT_SIZE_STORAGE_KEY)
    if (isFontSizeId(saved)) return saved
  } catch { /* localStorage が使えない環境では標準 */ }
  return 'standard'
}

export function applyFontSize(id: FontSizeId) {
  document.documentElement.dataset.fontSize = id
  try {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, id)
  } catch { /* 保存できなくても今回の表示には反映する */ }
}
