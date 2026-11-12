'use client';

import { TemplateManager } from '@/components/settings/template-manager';

// Top-level home for message templates, reachable from the main sidebar.
// The same manager is still mounted under Settings → Templates, so both
// entry points stay in sync.
export default function TemplatesPage() {
  return <TemplateManager />;
}
