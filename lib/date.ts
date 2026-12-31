// "YYYY-MM"文字列から、その月の実際の末日を "YYYY-MM-DD" で返す。
// 4/6/9/11月（30日）や2月（28/29日）を単純に「-31」で決め打ちすると、
// 例えば2026-09-31のような存在しない日付になり、DBへの日付範囲クエリが
// 静かに失敗して（エラーを無視すると）その月のデータが一切取得できなくなる。
export function monthEndStr(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  return `${ym}-${String(lastDay).padStart(2, '0')}`
}

// "YYYY-MM" を delta か月ずらす
export function shiftMonthStr(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const total = y * 12 + (m - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}

// 収支の対象期間（1か月／2か月）に含まれる月の一覧。
// 2か月は「選択月とその前月」。年金のように2か月に1回入る収入でも、
// どの月を選んでも2か月の中に1回分が入る。
export function periodMonths(ym: string, span: 1 | 2): string[] {
  return span === 2 ? [shiftMonthStr(ym, -1), ym] : [ym]
}

// "2026年12月" / "2026年11月〜12月（2か月）" のような期間ラベル
export function periodLabel(ym: string, span: 1 | 2): string {
  const [y, m] = ym.split('-').map(Number)
  if (span === 1) return `${y}年${m}月`
  const [py, pm] = shiftMonthStr(ym, -1).split('-').map(Number)
  return py === y
    ? `${y}年${pm}月〜${m}月（2か月）`
    : `${py}年${pm}月〜${y}年${m}月（2か月）`
}
