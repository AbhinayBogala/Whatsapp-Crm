import { describe, expect, it } from 'vitest';

import type { MessageTemplate } from '@/types';
import {
  buildCarouselCreatePayload,
  buildCarouselSendComponent,
  composeCardBody,
  parseMetaCarouselCards,
  toStoredCards,
  validateCarouselTemplate,
  type CarouselCardInput,
  type CarouselTemplateInput,
} from './carousel';
import { buildSendComponents } from './template-send-builder';

function card(over: Partial<CarouselCardInput> = {}): CarouselCardInput {
  return {
    media_type: 'image',
    media_url: 'https://cdn.example.com/a.jpg',
    title: 'iPhone Collection',
    description: 'Premium pre-owned iPhones.',
    buttons: [{ type: 'URL', text: 'Shop Now', url: 'https://example.com/iphone' }],
    ...over,
  };
}

function input(over: Partial<CarouselTemplateInput> = {}): CarouselTemplateInput {
  return {
    name: 'phones_carousel',
    language: 'en_US',
    body_text: 'Hi {{1}}, discover our latest smartphones!',
    body_samples: ['Priya'],
    cards: [card(), card({ title: 'Samsung Collection' })],
    ...over,
  };
}

describe('validateCarouselTemplate', () => {
  it('accepts a valid carousel', () => {
    expect(validateCarouselTemplate(input())).toEqual([]);
  });

  it('needs 2 to 10 cards', () => {
    expect(validateCarouselTemplate(input({ cards: [card()] })).some((i) => i.field === 'cards')).toBe(true);
    const eleven = Array.from({ length: 11 }, () => card());
    expect(validateCarouselTemplate(input({ cards: eleven })).some((i) => i.field === 'cards')).toBe(true);
  });

  it('requires the same media type and buttons on every card', () => {
    const issues = validateCarouselTemplate(
      input({
        cards: [
          card(),
          card({ media_type: 'video', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }] }),
        ],
      }),
    );
    expect(issues.find((i) => i.card === 1 && i.field === 'media')).toBeTruthy();
    expect(issues.find((i) => i.card === 1 && i.field === 'buttons')).toBeTruthy();
  });

  it('checks card text length, button labels, links and samples', () => {
    const issues = validateCarouselTemplate(
      input({
        body_samples: [],
        cards: [
          card({ description: 'x'.repeat(200) }),
          card({ buttons: [{ type: 'URL', text: 'A label that is far too long for Meta', url: 'not a link' }] }),
        ],
      }),
    );
    expect(issues.find((i) => i.field === 'sample_1')).toBeTruthy();
    expect(issues.find((i) => i.card === 0 && i.field === 'description')).toBeTruthy();
    expect(issues.filter((i) => i.card === 1 && i.field === 'button_0').length).toBe(2);
  });

  it('rejects a bad name, missing media and out-of-order variables', () => {
    const issues = validateCarouselTemplate(
      input({ name: 'Bad Name', body_text: 'Hello {{2}} there', cards: [card({ media_url: '' }), card()] }),
    );
    expect(issues.find((i) => i.field === 'name')).toBeTruthy();
    expect(issues.find((i) => i.field === 'body')).toBeTruthy();
    expect(issues.find((i) => i.card === 0 && i.field === 'media')).toBeTruthy();
  });
});

describe('card text', () => {
  it('puts the title in bold above the description', () => {
    expect(composeCardBody('Title', 'Text')).toBe('*Title*\nText');
    expect(composeCardBody('', 'Text')).toBe('Text');
    expect(composeCardBody('Title', '')).toBe('*Title*');
  });
});

describe('Meta payloads', () => {
  const stored = toStoredCards(input().cards);

  it('builds the template creation payload', () => {
    const payload = buildCarouselCreatePayload(
      { name: 'phones_carousel', language: 'en_US', body_text: 'Hi {{1}}!', body_samples: ['Priya'] },
      stored,
      ['h1', 'h2'],
    );
    expect(payload.category).toBe('MARKETING');
    expect(payload.components[0]).toEqual({ type: 'BODY', text: 'Hi {{1}}!', example: { body_text: [['Priya']] } });
    const carousel = payload.components[1] as Extract<(typeof payload.components)[number], { type: 'CAROUSEL' }>;
    expect(carousel.cards).toHaveLength(2);
    expect(carousel.cards[1].components).toEqual([
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['h2'] } },
      { type: 'BODY', text: '*Samsung Collection*\nPremium pre-owned iPhones.' },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Shop Now', url: 'https://example.com/iphone' }] },
    ]);
  });

  it('sends every card media, plus quick-reply payloads', () => {
    const cards = toStoredCards([
      card({ buttons: [{ type: 'QUICK_REPLY', text: 'Interested' }] }),
      card({ buttons: [{ type: 'QUICK_REPLY', text: 'Interested' }] }),
    ]);
    const c = buildCarouselSendComponent(cards);
    expect(c.cards[0]).toEqual({
      card_index: 0,
      components: [
        { type: 'header', parameters: [{ type: 'image', image: { link: 'https://cdn.example.com/a.jpg' } }] },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: '0',
          parameters: [{ type: 'payload', payload: 'carousel_card_1_button_1' }],
        },
      ],
    });
  });

  it('is used by the shared send builder for carousel templates', () => {
    const template = {
      id: 't',
      user_id: 'u',
      name: 'phones_carousel',
      category: 'Marketing',
      body_text: 'Hi {{1}}!',
      carousel_cards: stored,
      created_at: '',
    } as MessageTemplate;
    const components = buildSendComponents(template, { body: ['Priya'] });
    expect(components[0]).toEqual({ type: 'body', parameters: [{ type: 'text', text: 'Priya' }] });
    expect(components[1]).toMatchObject({ type: 'carousel' });
    expect(components).toHaveLength(2);
  });

  it('refuses to send a card with no media', () => {
    expect(() => buildCarouselSendComponent([{ ...stored[0], media_url: '' }])).toThrow(/card 1/i);
  });
});

describe('parseMetaCarouselCards', () => {
  it('reads cards from a synced template', () => {
    const cards = parseMetaCarouselCards({
      cards: [
        {
          components: [
            { type: 'HEADER', format: 'VIDEO', example: { header_handle: ['https://scontent/x.mp4'] } },
            { type: 'BODY', text: 'Card text' },
            { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }] },
          ],
        },
      ],
    });
    expect(cards).toEqual([
      {
        media_type: 'video',
        media_url: 'https://scontent/x.mp4',
        body_text: 'Card text',
        description: 'Card text',
        buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }],
      },
    ]);
    expect(parseMetaCarouselCards({ cards: [] })).toBeNull();
  });
});
