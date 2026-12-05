"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, GalleryHorizontalEnd, LayoutList, Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

const TABS = [
  { href: "/campaigns", key: "all", icon: LayoutList, exact: true },
  { href: "/campaigns/new", key: "create", icon: Plus, exact: true },
  { href: "/campaigns/templates", key: "templates", icon: GalleryHorizontalEnd, exact: false },
  { href: "/campaigns/reports", key: "reports", icon: BarChart3, exact: true },
] as const;

/** WhatsApp Campaigns: carousel campaigns, their templates and reports. */
export default function CampaignsLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations("Campaigns.nav");
  const pathname = usePathname();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>
      <nav className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1 scrollbar-none">
        {TABS.map((tab) => {
          const active = tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                "-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-4 w-4" />
              {t(tab.key)}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
