'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Loader2, FileText, ArrowRight, GalleryHorizontalEnd } from 'lucide-react';
import { CarouselThumbs } from '@/components/campaigns/carousel-preview';
import { useTranslations } from 'next-intl';

const categoryColors: Record<string, string> = {
  Marketing: 'bg-purple-500/10 text-purple-400 border-purple-500/20',
  Utility: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  Authentication: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
};

interface Step1Props {
  selectedTemplate: MessageTemplate | null;
  onSelect: (template: MessageTemplate) => void;
  onNext: () => void;
  onBack: () => void;
}

export function Step1ChooseTemplate({ selectedTemplate, onSelect, onNext, onBack }: Step1Props) {
  const t = useTranslations('Broadcasts.wizard');
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchTemplates() {
      try {
        const supabase = createClient();
        // Only APPROVED templates can be sent via Meta — anything else
        // would 400 at broadcast time. Hide them rather than letting
        // the user pick a template that will fail.
        const { data, error: fetchError } = await supabase
          .from('message_templates')
          .select('*')
          .eq('status', 'APPROVED')
          .order('created_at', { ascending: false });

        if (fetchError) throw fetchError;
        setTemplates(data ?? []);
        // /broadcasts/new?template=<id> (from Templates → Use in broadcast)
        // starts with that template picked.
        const wanted = new URLSearchParams(window.location.search).get('template');
        const match = wanted ? (data ?? []).find((tpl) => tpl.id === wanted) : undefined;
        if (match && !selectedTemplate) onSelect(match as MessageTemplate);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('chooseTemplate.errorLoad'));
      } finally {
        setLoading(false);
      }
    }

    fetchTemplates();
  // Once, on mount: a ?template= link preselects only the first time.
  // Re-running on onSelect/selectedTemplate would refetch on every pick.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-red-400">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('chooseTemplate.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('chooseTemplate.subtitle')}
        </p>
      </div>

      {templates.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-border bg-card/50">
          <FileText className="mb-2 h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t('chooseTemplate.noTemplates')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('chooseTemplate.createFirst')}</p>
        </div>
      ) : (
        // auto-rows-fr: every row is as tall as the tallest card in the
        // whole grid, so cards line up across rows as well as within one.
        <div className="grid auto-rows-fr grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {templates.map((template) => {
            const isSelected = selectedTemplate?.id === template.id;
            const catColor = categoryColors[template.category] ?? categoryColors.Utility;

            return (
              <button
                key={template.id}
                onClick={() => onSelect(template)}
                type="button"
                aria-pressed={isSelected}
                className={`flex h-full min-w-0 flex-col gap-3 rounded-xl border p-4 text-left align-top transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isSelected
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                    : 'border-border bg-card/50 hover:border-border hover:bg-card'
                }`}
              >
                {/* Name left, category right. The name may be one long
                    unbroken word (template names use underscores), so it
                    wraps inside its own column instead of pushing the
                    badge out of the card. */}
                <div className="flex w-full items-start justify-between gap-2">
                  <h3
                    className="min-w-0 flex-1 break-all text-sm font-medium leading-5 text-foreground"
                    title={template.name}
                  >
                    {template.name}
                  </h3>
                  <span
                    className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium leading-4 ${catColor}`}
                  >
                    {template.category}
                  </span>
                </div>
                {/* Always three lines tall, so a short body does not make
                    its card's footer sit higher than its neighbours'. */}
                <p className="line-clamp-3 min-h-[3.75rem] w-full break-words text-xs leading-5 text-muted-foreground">
                  {template.body_text}
                </p>
                {template.carousel_cards && template.carousel_cards.length > 0 && (
                  <CarouselThumbs cards={template.carousel_cards} className="w-full" />
                )}
                {/* Pinned to the bottom of the card. */}
                <div className="mt-auto flex w-full items-center gap-2 text-[10px] leading-4 text-muted-foreground">
                  <span>{template.language ?? 'en_US'}</span>
                  {template.carousel_cards && template.carousel_cards.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-1.5 text-primary">
                      <GalleryHorizontalEnd className="h-3 w-3" />
                      {t('chooseTemplate.carouselCards', { count: template.carousel_cards.length })}
                    </span>
                  )}
                  {/* Status is omitted on purpose — every template
                      shown here is already filtered to APPROVED,
                      so the chip carried no information. */}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-border pt-4">
        <Button variant="outline" onClick={onBack} className="border-border text-muted-foreground">
          {t('back')}
        </Button>
        <Button
          onClick={onNext}
          disabled={!selectedTemplate}
          className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {t('next')}
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
