// "YYYY-MM"文字列から、その月の実際の末日を "YYYY-MM-DD" で返す。
// 4/6/9/11月（30日）や2月（28/29日）を単純に「-31」で決め打ちすると、
// 例えば2026-09-31のような存在しない日付になり、DBへの日付範囲クエリが
// 静かに失敗して（エラーを無視すると）その月のデータが一切取得できなくなる。
export function monthEndStr(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  return `${ym}-${String(lastDay).padStart(2, '0')}`
}
