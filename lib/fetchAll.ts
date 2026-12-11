// Supabaseは1回のクエリで最大1000行までしか返さない（超えた分は何も言わずに切り捨てられる）。
// 全期間の仕訳など1000件を超えうる取得は、このヘルパーで1000件ずつ繰り返し取得して全部集める。
// ページ送りで取りこぼし・重複が出ないよう、呼び出し側のクエリには必ず order('id') を付けること。
export async function fetchAllRows<T = any>(build: () => any, pageSize = 1000): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1)
    if (error || !data) break
    all.push(...(data as T[]))
    if (data.length < pageSize) break
  }
  return all
}
