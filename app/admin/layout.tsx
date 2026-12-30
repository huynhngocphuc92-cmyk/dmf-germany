import { PRIVATE_ROBOTS } from "@/lib/site";
import { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { getSessionUser } from "@/lib/auth/session";
import { AdminLayoutClient } from "@/components/admin/AdminLayoutClient";

export const metadata: Metadata = {
  title: "Admin Portal",
  description: "DMF Talents Verwaltungsportal",
  robots: PRIVATE_ROBOTS,
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();

  if (!isAdminUser(user)) {
    redirect("/login");
  }

  return <AdminLayoutClient user={user}>{children}</AdminLayoutClient>;
}
