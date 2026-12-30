import { redirect } from "next/navigation";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { getSessionUser } from "@/lib/auth/session";
import { getDashboardStats, getMockDashboardStats } from "./dashboard-actions";
import { AdminDashboardClient } from "./dashboard-client";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const user = await getSessionUser();
  if (!isAdminUser(user)) {
    redirect("/login");
  }

  const { data: realStats, error } = await getDashboardStats();
  const isDemo = Boolean(error || !realStats || realStats.totalCandidates === 0);
  const stats = isDemo ? await getMockDashboardStats() : realStats!;

  return <AdminDashboardClient stats={stats} user={user} isUsingMockData={isDemo} />;
}
