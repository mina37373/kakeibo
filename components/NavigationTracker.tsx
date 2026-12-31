'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { recordNavigation } from '@/lib/navigation'

// この文書が読み込まれてから最初の表示かどうか。
// SPA遷移でレイアウトが再マウントされても、モジュールは残るので false のままになる。
let freshDocument = true

export function NavigationTracker() {
  const pathname = usePathname()

  useEffect(() => {
    recordNavigation(pathname, freshDocument)
    freshDocument = false
  }, [pathname])

  return null
}
