import type { ReactNode } from "react";

// Public legal pages (privacy policy, terms). Meta requires these URLs
// before the WhatsApp app can be published, so they must load without
// signing in.
export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-foreground">
      <article className="space-y-4 text-sm leading-relaxed [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-6">
        {children}
      </article>
    </main>
  );
}
