// 取引の登録・削除など、収支に影響する変更があったことをアプリ内の他の画面（ホームの収支カード、
// カレンダーなど）に知らせるための軽量なイベント。Next.jsのクライアント側ルーターキャッシュにより
// ページ遷移だけでは再取得が走らないことがあるため、変更が起きた「その瞬間」に明示的に通知する。
export const DATA_CHANGED_EVENT = 'kakeibo:data-changed'

export function notifyDataChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATA_CHANGED_EVENT))
}
