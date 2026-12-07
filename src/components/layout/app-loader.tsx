import { cn } from "@/lib/utils";

/**
 * The app's loading screen: a circular spinner — a red arc that grows
 * and shrinks as it turns around a faint track.
 *
 * Server-safe (no hooks) so route `loading.tsx` files can render it.
 * `fullScreen` fills the viewport (opening the site or the installed
 * app); otherwise it fills the page area inside the dashboard shell.
 * Animations live in globals.css (`dx-spinner-*`).
 */
export function AppLoader({
  fullScreen = false,
  label,
}: {
  fullScreen?: boolean;
  /** Screen-reader text, e.g. "Loading…". */
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "dx-loader flex items-center justify-center bg-background",
        fullScreen ? "fixed inset-0 z-[100] h-dvh" : "min-h-[60vh] w-full",
      )}
    >
      <svg
        viewBox="0 0 50 50"
        className={cn("dx-spinner", fullScreen ? "size-14" : "size-11")}
        aria-hidden="true"
      >
        <circle cx="25" cy="25" r="20" fill="none" strokeWidth="4" className="stroke-muted" />
        <circle
          cx="25"
          cy="25"
          r="20"
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          className="dx-spinner-arc stroke-primary"
        />
      </svg>
      {label && <span className="sr-only">{label}</span>}
    </div>
  );
}
