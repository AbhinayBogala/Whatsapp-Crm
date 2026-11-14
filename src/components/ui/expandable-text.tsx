'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * Text clamped to a few lines, with a "show more" toggle that appears
 * ONLY when the text really is cut off.
 *
 * Whether it is cut is measured, not guessed from a character count:
 * the clamped element's full height (`scrollHeight`) is compared with
 * the height it is allowed to show (`clientHeight`). That stays right
 * for any font, width or language — a short line that fits gets no
 * toggle, a long one that wraps past the clamp does — and it is
 * re-measured when the element is resized (window resize, sidebar
 * toggle, a different breakpoint) or the text changes.
 */
export function ExpandableText({
  text,
  lines = 2,
  showLabel,
  hideLabel,
  className,
}: {
  text: string;
  /** Lines visible while collapsed. */
  lines?: number;
  showLabel: string;
  hideLabel: string;
  className?: string;
}) {
  const ref = React.useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = React.useState(false);
  const [overflowing, setOverflowing] = React.useState(false);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      // Only a clamped element can be measured for overflow. While
      // expanded the last answer stands, so "show less" stays available.
      if (el.dataset.expanded === 'true') return;
      setOverflowing(el.scrollHeight > el.clientHeight + 1);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, lines, expanded]);

  return (
    <div className="space-y-1">
      <p
        ref={ref}
        data-expanded={expanded}
        className={cn('whitespace-pre-wrap break-words', className)}
        style={
          expanded
            ? undefined
            : {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: lines,
                overflow: 'hidden',
              }
        }
      >
        {text}
      </p>
      {(overflowing || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="text-xs font-medium text-primary hover:underline"
        >
          {expanded ? hideLabel : showLabel}
        </button>
      )}
    </div>
  );
}
