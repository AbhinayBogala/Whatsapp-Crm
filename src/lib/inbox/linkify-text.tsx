import type { ReactNode } from 'react';
import Linkify from 'linkify-react';

import { parseWhatsAppFormatting, type FormatToken } from './whatsapp-format';

interface LinkifyTextProps {
  text: string;
  isAgent: boolean;
  className?: string;
}

function linkOptions(isAgent: boolean) {
  return {
    defaultProtocol: 'https',
    target: '_blank',
    rel: 'noopener noreferrer nofollow',
    className: isAgent
      ? 'text-primary-foreground underline underline-offset-2 hover:opacity-80'
      : 'text-blue-600 underline underline-offset-2 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300',
    validate: {
      url: (url: string) => /^https?:\/\//i.test(url) || /^www\./i.test(url),
    },
  };
}

const isStyled = (t: FormatToken) => !!(t.bold || t.italic || t.strike || t.mono);

/**
 * Render message text with safe, clickable HTTP(S) and www links, and
 * WhatsApp's *bold*, _italic_, ~strikethrough~ and ```monospace```.
 */
export function LinkifyText({ text, isAgent, className }: LinkifyTextProps) {
  const options = linkOptions(isAgent);
  const tokens = parseWhatsAppFormatting(text);

  if (!tokens.some(isStyled)) {
    return (
      <Linkify as="span" className={className} options={options}>
        {text}
      </Linkify>
    );
  }

  return (
    <span className={className}>
      {tokens.map((token, i) => {
        let node: ReactNode = token.mono ? (
          token.text
        ) : (
          <Linkify as="span" options={options}>
            {token.text}
          </Linkify>
        );
        if (token.mono) {
          node = (
            <code
              className={
                isAgent
                  ? 'rounded bg-primary-foreground/15 px-1 font-mono text-[0.9em]'
                  : 'rounded bg-muted px-1 font-mono text-[0.9em]'
              }
            >
              {node}
            </code>
          );
        }
        if (token.strike) node = <s>{node}</s>;
        if (token.italic) node = <em>{node}</em>;
        if (token.bold) node = <strong className="font-semibold">{node}</strong>;
        return <span key={i}>{node}</span>;
      })}
    </span>
  );
}
