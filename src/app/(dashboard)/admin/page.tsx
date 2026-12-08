import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { getPlatformAdmin, loadPlatformOverview } from "@/lib/platform/admin";
import { PlatformAccounts } from "@/components/platform/platform-accounts";
import { PlatformPushCard } from "@/components/platform/platform-push-card";
import { PlatformBugReports } from "@/components/platform/platform-bug-reports";

export const metadata: Metadata = { title: "Master control" };

// Master control dashboard — every registered account, who may link
// WhatsApp, and each account's invite chain.
//
// A server component on purpose: the platform-admin check and the
// cross-account (service-role) read both happen here, before anything
// reaches the browser. Anyone who is not a platform admin gets the
// same 404 as a route that does not exist.
export default async function AdminPage() {
  const admin = await getPlatformAdmin();
  if (!admin) notFound();

  const overview = await loadPlatformOverview();

  return (
    <div className="space-y-6">
      <PlatformAccounts overview={overview} />
      <PlatformPushCard accounts={overview.accounts} />
      <PlatformBugReports />
    </div>
  );
}
