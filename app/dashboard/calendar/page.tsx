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
        <CalendarWidget defaultTab="withdrawal" />
      </main>
    </Page>
  )
}
