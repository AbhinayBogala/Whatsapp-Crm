import { describe, expect, it } from 'vitest';
import {
  buildProductInteractive,
  commercePreviewText,
  parseWebhookOrder,
  validateProductPayload,
  type ProductListPayload,
  type SingleProductPayload,
} from './catalog';

const single: SingleProductPayload = {
  kind: 'product',
  catalog_id: 'cat1',
  product: { product_retailer_id: 'sku1', name: 'Mug' },
  body: 'Look at this',
};

const list: ProductListPayload = {
  kind: 'product_list',
  catalog_id: 'cat1',
  header: 'Our products',
  body: 'Pick one',
  sections: [
    {
      title: 'Kitchen',
      products: [
        { product_retailer_id: 'sku1', name: 'Mug' },
        { product_retailer_id: 'sku2', name: 'Plate' },
      ],
    },
  ],
};

describe('validateProductPayload', () => {
  it('accepts a single product and a list', () => {
    expect(validateProductPayload(single)).toEqual({ ok: true });
    expect(validateProductPayload(list)).toEqual({ ok: true });
  });
  it('rejects bad payloads', () => {
    expect(validateProductPayload(null).ok).toBe(false);
    expect(validateProductPayload({ ...single, product: { product_retailer_id: '' } }).ok).toBe(false);
    expect(validateProductPayload({ ...list, header: '' }).ok).toBe(false);
    expect(validateProductPayload({ kind: 'other' }).ok).toBe(false);
  });
  it('rejects duplicates and too many products', () => {
    const dup = { ...list, sections: [{ title: 'A', products: [list.sections[0].products[0], list.sections[0].products[0]] }] };
    expect(validateProductPayload(dup).ok).toBe(false);
    const many = {
      ...list,
      sections: [{ title: 'A', products: Array.from({ length: 31 }, (_, i) => ({ product_retailer_id: `s${i}` })) }],
    };
    expect(validateProductPayload(many).ok).toBe(false);
  });
});

describe('buildProductInteractive', () => {
  it('builds the Meta shapes', () => {
    expect(buildProductInteractive(single)).toEqual({
      type: 'product',
      action: { catalog_id: 'cat1', product_retailer_id: 'sku1' },
      body: { text: 'Look at this' },
    });
    const built = buildProductInteractive(list) as { action: { sections: unknown[] } };
    expect(built.action.sections).toEqual([
      { title: 'Kitchen', product_items: [{ product_retailer_id: 'sku1' }, { product_retailer_id: 'sku2' }] },
    ]);
  });
});

describe('parseWebhookOrder', () => {
  it('parses items, totals and currency, dropping bad lines', () => {
    const order = parseWebhookOrder({
      catalog_id: 'cat1',
      text: ' asap ',
      product_items: [
        { product_retailer_id: 'sku1', quantity: '2', item_price: '10.5', currency: 'inr' },
        { product_retailer_id: 'sku2', quantity: 1, item_price: 4, currency: 'INR' },
        { product_retailer_id: '', quantity: 1, item_price: 4, currency: 'INR' },
        { product_retailer_id: 'sku3', quantity: 0, item_price: 4, currency: 'INR' },
      ],
    });
    expect(order.items).toHaveLength(2);
    expect(order.total).toBe(25);
    expect(order.currency).toBe('INR');
    expect(order.text).toBe('asap');
  });
  it('drops the currency when it is mixed', () => {
    const order = parseWebhookOrder({
      product_items: [
        { product_retailer_id: 'a', quantity: 1, item_price: 1, currency: 'USD' },
        { product_retailer_id: 'b', quantity: 1, item_price: 1, currency: 'EUR' },
      ],
    });
    expect(order.currency).toBeNull();
  });
  it('handles a missing order', () => {
    expect(parseWebhookOrder(undefined).items).toEqual([]);
  });
});

describe('commercePreviewText', () => {
  it('summarizes each kind', () => {
    expect(commercePreviewText(single)).toBe('🛍️ Mug');
    expect(commercePreviewText(list)).toBe('🛍️ Our products (2)');
    const order = parseWebhookOrder({ product_items: [{ product_retailer_id: 'a', quantity: 3, item_price: 2, currency: 'USD' }] });
    expect(commercePreviewText(order)).toBe('🛒 Order: 3 items · $6.00');
  });
});
