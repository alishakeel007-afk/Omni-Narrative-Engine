import { redirect } from "next/navigation";
import { getAdminPrincipal } from "@/lib/admin/auth";
import { loadAdminOverview } from "@/lib/admin/metrics";
import { AdminDashboardScreen } from "@/screens/AdminDashboardScreen";
import "./admin.css";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const admin = await getAdminPrincipal();
  if (!admin) redirect("/dashboard");
  const initial = await loadAdminOverview();
  return <AdminDashboardScreen initial={initial} />;
}

