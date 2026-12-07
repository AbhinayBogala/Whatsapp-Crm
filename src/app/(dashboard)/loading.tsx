import { getTranslations } from "next-intl/server";
import { AppLoader } from "@/components/layout/app-loader";

// Moving between pages: the sidebar and header stay, the page area
// shows the loader until the new page is ready.
export default async function Loading() {
  const t = await getTranslations("DashboardShell");
  return <AppLoader label={t("loading")} />;
}
