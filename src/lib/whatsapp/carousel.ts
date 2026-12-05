/**
 * WhatsApp media-card carousel templates (migration 067). Pure helpers
 * shared by the builder UI, the submit route, the send path and the
 * template sync, so the rules live in one place and are unit-tested.
 *
 * What Meta's carousel template allows (Cloud API, message templates →
 * "Media card carousel templates"):
 *
 *   - Message bubble: BODY text only (required, ≤ 1024 chars, {{n}}
 *     variables allowed). No message-level header, footer or buttons.
 *   - 2–10 cards. Every card has:
 *       HEADER  IMAGE or VIDEO, the same format on every card. Created
 *               with a Resumable-Upload handle; the media itself is
 *               supplied again on every send.
 *       BODY    card text, ≤ 160 chars.
 *       BUTTONS 1–2 buttons: QUICK_REPLY, URL or PHONE_NUMBER. Every
 *               card must have the same number and types of buttons, in
 *               the same order.
 *   - Category MARKETING.
 *
 * Kept narrower here on purpose: card text and card URL buttons can't
 * carry {{n}} variables. Meta allows them, but they would need per-card
 * values at send time, which the campaign flow doesn't collect.
 */

import type { CarouselButton, CarouselCard, MessageTemplate } from '@/types';
import { extractVariableIndices } from './template-validators';

export const CAROUSEL_LIMITS = {
  minCards: 2,
  maxCards: 10,
  bodyMaxLength: 1024,
  cardBodyMaxLength: 160,
  minButtons: 1,
  maxButtons: 2,
  buttonTextMaxLength: 25,
  urlMaxLength: 2000,
  nameRegex: /^[a-z0-9_]{1,512}$/,
} as const;

/** Meta's media limits for card headers. */
export const CAROUSEL_MEDIA = {
  image: { mimeTypes: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024, label: 'JPEG or PNG, up to 5 MB' },
  video: { mimeTypes: ['video/mp4'], maxBytes: 16 * 1024 * 1024, label: 'MP4, up to 16 MB' },
} as const;

export type CarouselMediaType = keyof typeof CAROUSEL_MEDIA;

/** What the builder sends to POST /api/whatsapp/templates/carousel. */
export interface CarouselTemplateInput {
  name: string;
  language: string;
  body_text: string;
  /** One sample per {{n}} in body_text, in order. */
  body_samples?: string[];
  cards: CarouselCardInput[];
}

export interface CarouselCardInput {
  media_type: CarouselMediaType;
  media_url: string;
  title?: string;
  description?: string;
  buttons: CarouselButton[];
}

export interface CarouselIssue {
  /** Card index, or null for the message itself. */
  card: number | null;
  field: string;
  message: string;
}

/** The text Meta stores for a card: bold title, then the description. */
export function composeCardBody(title: string | undefined, description: string | undefined): string {
  const t = (title ?? '').trim();
  const d = (description ?? '').trim();
  if (t && d) return `*${t}*\n${d}`;
  if (t) return `*${t}*`;
  return d;
}

function buttonSignature(buttons: CarouselButton[]): string {
  return buttons.map((b) => b.type).join(',');
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Every problem with a carousel template, for the builder to show next
 * to the right field and for the server to refuse the submit. Empty
 * when it's ready to go to Meta.
 */
export function validateCarouselTemplate(input: CarouselTemplateInput): CarouselIssue[] {
  const issues: CarouselIssue[] = [];
  const add = (card: number | null, field: string, message: string) =>
    issues.push({ card, field, message });

  const name = (input.name ?? '').trim();
  if (!name) add(null, 'name', 'Give the template a name.');
  else if (!CAROUSEL_LIMITS.nameRegex.test(name)) {
    add(null, 'name', 'Use only lowercase letters, numbers and underscores.');
  }
  if (!(input.language ?? '').trim()) add(null, 'language', 'Pick a language.');

  const body = input.body_text ?? '';
  if (!body.trim()) add(null, 'body', 'Write the message text.');
  else if (body.length > CAROUSEL_LIMITS.bodyMaxLength) {
    add(null, 'body', `Keep the message under ${CAROUSEL_LIMITS.bodyMaxLength} characters.`);
  }
  const vars = extractVariableIndices(body);
  const expected = vars.length ? Math.max(...vars) : 0;
  for (let i = 1; i <= expected; i++) {
    if (!vars.includes(i)) {
      add(null, 'body', `Variables must be numbered in order: {{${i}}} is missing.`);
      break;
    }
  }
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(body)) {
    add(null, 'body', 'Meta does not allow a variable at the very start or end of the message.');
  }
  const samples = input.body_samples ?? [];
  for (let i = 0; i < expected; i++) {
    if (!samples[i]?.trim()) add(null, `sample_${i + 1}`, `Add a sample value for {{${i + 1}}}.`);
  }

  const cards = Array.isArray(input.cards) ? input.cards : [];
  if (cards.length < CAROUSEL_LIMITS.minCards) {
    add(null, 'cards', `Add at least ${CAROUSEL_LIMITS.minCards} cards.`);
  }
  if (cards.length > CAROUSEL_LIMITS.maxCards) {
    add(null, 'cards', `A carousel can have at most ${CAROUSEL_LIMITS.maxCards} cards.`);
  }

  const firstMedia = cards[0]?.media_type;
  const firstButtons = cards[0] ? buttonSignature(cards[0].buttons ?? []) : '';

  cards.forEach((card, i) => {
    if (card.media_type !== 'image' && card.media_type !== 'video') {
      add(i, 'media', 'Pick an image or a video.');
    } else if (card.media_type !== firstMedia) {
      add(i, 'media', 'All cards must use the same media type as card 1.');
    }
    if (!card.media_url?.trim()) add(i, 'media', 'Upload an image for this card.');
    else if (!isHttpUrl(card.media_url)) add(i, 'media', 'The card media link is not valid.');

    const text = composeCardBody(card.title, card.description);
    if (!text) add(i, 'description', 'Add a title or description.');
    else if (text.length > CAROUSEL_LIMITS.cardBodyMaxLength) {
      add(i, 'description', `Title and description together must stay under ${CAROUSEL_LIMITS.cardBodyMaxLength} characters.`);
    }
    if (/\{\{/.test(`${card.title ?? ''}${card.description ?? ''}`)) {
      add(i, 'description', 'Variables are not supported in card text.');
    }

    const buttons = Array.isArray(card.buttons) ? card.buttons : [];
    if (buttons.length < CAROUSEL_LIMITS.minButtons || buttons.length > CAROUSEL_LIMITS.maxButtons) {
      add(i, 'buttons', 'Each card needs 1 or 2 buttons.');
    }
    if (i > 0 && buttonSignature(buttons) !== firstButtons) {
      add(i, 'buttons', 'Every card must have the same buttons, in the same order, as card 1.');
    }
    buttons.forEach((b, j) => {
      const field = `button_${j}`;
      const label = (b.text ?? '').trim();
      if (!label) add(i, field, 'Give the button a label.');
      else if (label.length > CAROUSEL_LIMITS.buttonTextMaxLength) {
        add(i, field, `Button labels can be at most ${CAROUSEL_LIMITS.buttonTextMaxLength} characters.`);
      }
      if (b.type === 'URL') {
        const url = (b.url ?? '').trim();
        if (!url || !isHttpUrl(url)) add(i, field, 'Enter a full link starting with https://');
        else if (url.length > CAROUSEL_LIMITS.urlMaxLength) add(i, field, 'The link is too long.');
        else if (/\{\{/.test(url)) add(i, field, 'Variables are not supported in card links.');
      } else if (b.type === 'PHONE_NUMBER') {
        if (!/^\+[1-9]\d{6,14}$/.test((b.phone_number ?? '').replace(/[\s-]/g, ''))) {
          add(i, field, 'Enter the phone number with + and country code.');
        }
      } else if (b.type !== 'QUICK_REPLY') {
        add(i, field, 'Use a URL, quick reply or phone button.');
      }
    });
  });

  return issues;
}

/** Cards as stored on the template row. */
export function toStoredCards(cards: CarouselCardInput[]): CarouselCard[] {
  return cards.map((c) => ({
    media_type: c.media_type,
    media_url: c.media_url.trim(),
    title: c.title?.trim() || undefined,
    description: c.description?.trim() || undefined,
    body_text: composeCardBody(c.title, c.description),
    buttons: c.buttons.map((b) =>
      b.type === 'URL'
        ? { type: 'URL', text: b.text.trim(), url: b.url.trim() }
        : b.type === 'PHONE_NUMBER'
          ? { type: 'PHONE_NUMBER', text: b.text.trim(), phone_number: b.phone_number.replace(/[\s-]/g, '') }
          : { type: 'QUICK_REPLY', text: b.text.trim() },
    ),
  }));
}

// ── Template creation payload ──────────────────────────────────────

interface MetaCreateButton {
  type: 'URL' | 'QUICK_REPLY' | 'PHONE_NUMBER';
  text: string;
  url?: string;
  phone_number?: string;
}

export interface MetaCarouselCreatePayload {
  name: string;
  language: string;
  category: 'MARKETING';
  components: Array<
    | { type: 'BODY'; text: string; example?: { body_text: string[][] } }
    | {
        type: 'CAROUSEL';
        cards: Array<{
          components: Array<
            | { type: 'HEADER'; format: 'IMAGE' | 'VIDEO'; example: { header_handle: string[] } }
            | { type: 'BODY'; text: string }
            | { type: 'BUTTONS'; buttons: MetaCreateButton[] }
          >;
        }>;
      }
  >;
}

/**
 * The POST /{waba_id}/message_templates body. `handles[i]` is card i's
 * Resumable-Upload handle.
 */
export function buildCarouselCreatePayload(
  input: { name: string; language: string; body_text: string; body_samples?: string[] },
  cards: CarouselCard[],
  handles: string[],
): MetaCarouselCreatePayload {
  const samples = (input.body_samples ?? []).filter((s) => s.trim());
  const body: MetaCarouselCreatePayload['components'][number] = {
    type: 'BODY',
    text: input.body_text,
    ...(samples.length ? { example: { body_text: [samples] } } : {}),
  };
  return {
    name: input.name,
    language: input.language,
    category: 'MARKETING',
    components: [
      body,
      {
        type: 'CAROUSEL',
        cards: cards.map((card, i) => ({
          components: [
            {
              type: 'HEADER',
              format: card.media_type === 'video' ? 'VIDEO' : 'IMAGE',
              example: { header_handle: [handles[i]] },
            },
            { type: 'BODY', text: card.body_text },
            {
              type: 'BUTTONS',
              buttons: card.buttons.map((b) =>
                b.type === 'URL'
                  ? { type: 'URL', text: b.text, url: b.url }
                  : b.type === 'PHONE_NUMBER'
                    ? { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phone_number }
                    : { type: 'QUICK_REPLY', text: b.text },
              ),
            },
          ],
        })),
      },
    ],
  };
}

// ── Send payload ───────────────────────────────────────────────────

export interface MetaCarouselSendComponent {
  type: 'carousel';
  cards: Array<{
    card_index: number;
    components: Array<
      | {
          type: 'header';
          parameters: Array<
            { type: 'image'; image: { link: string } } | { type: 'video'; video: { link: string } }
          >;
        }
      | {
          type: 'button';
          sub_type: 'quick_reply';
          index: string;
          parameters: Array<{ type: 'payload'; payload: string }>;
        }
    >;
  }>;
}

/**
 * The `carousel` component of a send: every card's media (Meta needs it
 * on each send) and a payload for each quick-reply button, so a tap can
 * be traced back to its card.
 */
export function buildCarouselSendComponent(cards: CarouselCard[]): MetaCarouselSendComponent {
  return {
    type: 'carousel',
    cards: cards.map((card, i) => {
      if (!card.media_url) {
        throw new Error(`Carousel card ${i + 1} has no media. Open the template and upload it again.`);
      }
      const header =
        card.media_type === 'video'
          ? { type: 'video' as const, video: { link: card.media_url } }
          : { type: 'image' as const, image: { link: card.media_url } };
      const components: MetaCarouselSendComponent['cards'][number]['components'] = [
        { type: 'header', parameters: [header] },
      ];
      card.buttons.forEach((b, j) => {
        if (b.type === 'QUICK_REPLY') {
          components.push({
            type: 'button',
            sub_type: 'quick_reply',
            index: String(j),
            parameters: [{ type: 'payload', payload: `carousel_card_${i + 1}_button_${j + 1}` }],
          });
        }
      });
      return { card_index: i, components };
    }),
  };
}

export function isCarouselTemplate(
  t: Pick<MessageTemplate, 'carousel_cards'> | null | undefined,
): boolean {
  return Array.isArray(t?.carousel_cards) && t!.carousel_cards!.length > 0;
}

// ── Sync from Meta ─────────────────────────────────────────────────

interface MetaSyncCardComponent {
  type?: string;
  format?: string;
  text?: string;
  buttons?: Array<{ type?: string; text?: string; url?: string; phone_number?: string }>;
  example?: { header_handle?: string[]; header_url?: string[] };
}

/**
 * Cards from a CAROUSEL component returned by GET message_templates.
 * Meta only returns a sample link for each card's media, which may not
 * stay valid; the send path needs a lasting link, so a synced card
 * keeps the sample link until the template is re-made here.
 */
export function parseMetaCarouselCards(component: {
  cards?: Array<{ components?: MetaSyncCardComponent[] }>;
}): CarouselCard[] | null {
  const raw = Array.isArray(component.cards) ? component.cards : [];
  if (raw.length === 0) return null;
  return raw.slice(0, CAROUSEL_LIMITS.maxCards).map((card) => {
    const parts = card.components ?? [];
    const header = parts.find((p) => p.type?.toUpperCase() === 'HEADER');
    const body = parts.find((p) => p.type?.toUpperCase() === 'BODY');
    const buttons = parts.find((p) => p.type?.toUpperCase() === 'BUTTONS');
    const mediaType: CarouselMediaType = header?.format?.toUpperCase() === 'VIDEO' ? 'video' : 'image';
    const parsedButtons: CarouselButton[] = [];
    for (const b of buttons?.buttons ?? []) {
      const type = b.type?.toUpperCase();
      if (type === 'URL') parsedButtons.push({ type: 'URL', text: b.text ?? '', url: b.url ?? '' });
      else if (type === 'PHONE_NUMBER') {
        parsedButtons.push({ type: 'PHONE_NUMBER', text: b.text ?? '', phone_number: b.phone_number ?? '' });
      } else if (type === 'QUICK_REPLY') parsedButtons.push({ type: 'QUICK_REPLY', text: b.text ?? '' });
    }
    return {
      media_type: mediaType,
      media_url: header?.example?.header_url?.[0] ?? header?.example?.header_handle?.[0] ?? '',
      body_text: body?.text ?? '',
      description: body?.text ?? '',
      buttons: parsedButtons,
    };
  });
}
