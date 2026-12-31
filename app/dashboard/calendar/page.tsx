'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Page, Header } from '@/components/ui'
import { CalendarWidget } from '@/components/CalendarWidget'

export default function CalendarPage() {
  const router = useRouter()

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) router.push('/login')
    })
  }, [router])

  return (
    <Page>
      <Header title="カレンダー" backPath="/dashboard" />
      <main className="max-w-lg md:max-w-2xl mx-auto p-4">
        {/* カレンダーのクレカ金額は「その支払日に引き落とされる利用期間分」の目安で、
            クレカ引き落とし一覧の「次回引き落とし予定（締まっている未払い分）」とは定義が違う
            （繰り越し・返金・値引きは含まない） */}
        <p className="text-xs mb-2 px-1" style={{ color: 'var(--text3)' }}>
          クレカの金額は、その引き落とし日の対象期間の利用分の目安です。未払いの正確な金額は「クレカ引き落とし」で確認してください。
        </p>
        <CalendarWidget defaultTab="withdrawal" detailFrom="calendar" />
      </main>
    </Page>
  )
}
