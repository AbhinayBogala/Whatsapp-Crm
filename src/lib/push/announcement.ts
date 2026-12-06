// Limits for platform admin push announcements, shared by the admin
// form and /api/admin/push.

export const ANNOUNCEMENT_MAX_TITLE = 60;
export const ANNOUNCEMENT_MAX_BODY = 240;

/** Pages an announcement may open. Internal only, so a tap never leaves DevilX. */
export const ANNOUNCEMENT_PAGES = [
  "/dashboard",
  "/inbox",
  "/orders",
  "/products",
  "/broadcasts",
  "/settings",
] as const;
export type AnnouncementPage = (typeof ANNOUNCEMENT_PAGES)[number];

export function isAnnouncementPage(value: unknown): value is AnnouncementPage {
  return typeof value === "string" && (ANNOUNCEMENT_PAGES as readonly string[]).includes(value);
}
