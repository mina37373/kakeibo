// アプリ内の画面遷移を記録して、「戻る」が1つ前の画面へ進むようにするための仕組み。
//
// 以前は window.history.state.idx を見て履歴の有無を判定していたが、
// Next.js 16 の history.state には idx が無いため、常に「履歴なし」扱いになり、
// 戻るボタンが backPath へ router.push していた。そのため
// - 集計・グラフから明細を開いて戻ると、取引履歴へ一気に飛ぶ
// - push で新しい履歴を積むので、もう一度戻ると明細に戻ってしまう（行ったり来たり）
// という状態になっていた。
//
// ここでは遷移したパスを sessionStorage に積んでおき、
// アプリ内の前の画面があるときは router.back()（履歴を積まない）、
// 無いとき（直接URLを開いた等）だけ backPath へ router.replace する。
// replace なので、戻るを繰り返しても元の画面へ戻るループにはならない。

const STORAGE_KEY = 'kakeibo-nav-stack'

type NavState = { stack: string[]; index: number }

function readState(): NavState | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed?.stack) || typeof parsed?.index !== 'number') return null
    return parsed as NavState
  } catch {
    return null
  }
}

function writeState(state: NavState) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // sessionStorageが使えない環境では、戻るはbackPathへのreplaceに倒れる
  }
}

// 画面が表示されるたびに呼ぶ。freshDocument は、この文書が読み込まれてから
// 最初の表示かどうか（SPA遷移では false）。
export function recordNavigation(pathname: string, freshDocument: boolean) {
  if (typeof window === 'undefined') return

  if (freshDocument) {
    // 外部サイトやホーム画面から直接開いた場合は、ここが起点。
    // 同じオリジンからの通常のページ読み込み（再読み込み等）では履歴を残す。
    const referrer = document.referrer
    const fromSameOrigin = referrer !== '' && new URL(referrer).origin === window.location.origin
    if (!fromSameOrigin) {
      writeState({ stack: [pathname], index: 0 })
      return
    }
  }

  const state = readState()
  if (!state || state.stack.length === 0) {
    writeState({ stack: [pathname], index: 0 })
    return
  }
  const { stack, index } = state
  if (stack[index] === pathname) return
  if (stack[index - 1] === pathname) {
    // ブラウザ／スマホの戻るで1つ前に戻った
    writeState({ stack, index: index - 1 })
    return
  }
  if (stack[index + 1] === pathname) {
    // 進むで1つ先へ進んだ
    writeState({ stack, index: index + 1 })
    return
  }
  // 新しい画面へ進んだ。戻った後に別の画面へ進んだ場合は、先の履歴を捨てる
  const nextStack = [...stack.slice(0, index + 1), pathname]
  writeState({ stack: nextStack.slice(-50), index: Math.min(index + 1, 49) })
}

// アプリ内に「1つ前の画面」があるか
export function hasInAppPrevious(): boolean {
  if (typeof window === 'undefined') return false
  if (window.history.length <= 1) return false
  const state = readState()
  if (!state) return false
  return state.index > 0 && state.stack[state.index] === window.location.pathname
}

// 1つ前の画面のパス（無ければ null）
export function previousPathname(): string | null {
  const state = readState()
  if (!state || state.index <= 0) return null
  return state.stack[state.index - 1] ?? null
}

// backPath へ replace で移動する前に、履歴の起点をその画面に合わせる。
// これをしないと、replace 先で戻るを押したときに元の画面へ戻る扱いになってしまう。
export function resetNavigationTo(path: string) {
  writeState({ stack: [path.split('?')[0]], index: 0 })
}

type RouterLike = { back: () => void; replace: (href: string) => void }

// 戻る操作：1つ前の画面があれば履歴を積まずに戻り、無ければ backPath へ置き換える。
// 続けて戻れば、さらに前の画面へ進む（行ったり来たりにならない）。
export function goBackOrReplace(router: RouterLike, backPath: string) {
  if (hasInAppPrevious()) {
    router.back()
  } else {
    resetNavigationTo(backPath)
    router.replace(backPath)
  }
}

// 明細画面から編集画面へ、また編集画面から明細画面へ「どこから来たか」を引き継ぐための項目。
// 集計・グラフの対象月・タブ・開いていた科目など、戻り先の状態も一緒に運ぶ。
const BACK_CONTEXT_PARAMS = ['from', 'card', 'month', 'tab', 'detail', 'account', 'start', 'end'] as const

export function buildBackContextQuery(searchParams: { get: (name: string) => string | null }): string {
  const params = new URLSearchParams()
  for (const name of BACK_CONTEXT_PARAMS) {
    const value = searchParams.get(name)
    if (value) params.set(name, value)
  }
  return params.toString()
}
