import { getTranslations } from "next-intl/server";
import { AppLoader } from "@/components/layout/app-loader";

// Opening any page of the site or the installed app.
export default async function Loading() {
  const t = await getTranslations("DashboardShell");
  return <AppLoader fullScreen label={t("loading")} />;
}
