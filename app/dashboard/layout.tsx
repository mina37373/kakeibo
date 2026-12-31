import { BottomNav } from '@/components/BottomNav'
import { Sidebar } from '@/components/Sidebar'
import { NavigationTracker } from '@/components/NavigationTracker'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <NavigationTracker />
      <Sidebar />
      <div className="dashboard-content md:pl-60 pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0">
        {children}
      </div>
      <div className="md:hidden">
        <BottomNav />
      </div>
    </>
  )
}
