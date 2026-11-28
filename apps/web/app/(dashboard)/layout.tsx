import { DashboardShell } from '@/components/DashboardShell';
import './workspace.css';

export default function DashboardGroupLayout({ children }: { children: React.ReactNode }) {
  return <DashboardShell>{children}</DashboardShell>;
}
