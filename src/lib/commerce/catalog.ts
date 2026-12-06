// ============================================================
// WhatsApp catalog messages (migration 065).
//
// Outbound: a single product, or a multi-product list, from the Meta
// catalog connected to the WhatsApp account. Inbound: the order a
// customer places from the cart. Both persist as
// `messages.commerce_payload` so the thread can show product / order
// cards. Pure — no I/O — so it is unit-tested directly.
// ============================================================

/** Meta's limits for product messages. */
export const PRODUCT_LIMITS = {
  /** Products across all sections of a multi-product message. */
  maxProducts: 30,
  maxSections: 10,
  sectionTitleMaxLength: 24,
  headerMaxLength: 60,
  bodyMaxLength: 1024,
  footerMaxLength: 60,
} as const;

/** A product as shown in the picker (from the catalog API). */
export interface CatalogProduct {
  retailer_id: string;
  name: string;
  price?: string | null;
  image_url?: string | null;
  availability?: string | null;
  // With ?detailed=1 (the Products page):
  /** Meta's product id, for edits. */
  id?: string;
  description?: string | null;
  url?: string | null;
  currency?: string | null;
  brand?: string | null;
  /** Units in stock; null when there is no limit. */
  inventory?: number | null;
  /** The stock last set by hand, and units sold since (migration 070). */
  stock_set?: number | null;
  sold?: number | null;
  /** Meta's review: approved, pending, rejected, outdated. */
  review_status?: string | null;
  /** The product's own GST rate (%); null = the shop's default (migration 072). */
  gst_rate?: number | null;
  /** A running sale: the price customers pay now, and when it ends (null: until stopped). */
  sale_price?: string | null;
  sale_ends?: string | null;
}

export interface ProductRef {
  product_retailer_id: string;
  /** Kept so the thread can show names without a catalog lookup. */
  name?: string;
  price?: string | null;
  image_url?: string | null;
  /** The catalog description, shown on the product card in the inbox. */
  description?: string | null;
}

export interface SingleProductPayload {
  kind: 'product';
  catalog_id: string;
  product: ProductRef;
  body?: string;
  footer?: string;
}

export interface ProductListPayload {
  kind: 'product_list';
  catalog_id: string;
  header: string;
  body: string;
  footer?: string;
  sections: { title: string; products: ProductRef[] }[];
}

export interface OrderItem {
  product_retailer_id: string;
  name?: string;
  quantity: number;
  item_price: number;
  currency: string;
  /** GST rate (%) the line was charged at (migration 072). */
  gst_rate?: number;
  /** Units this product's stock actually gave for the order (set on its first line). */
  stock_taken?: number;
}

export interface OrderPayload {
  kind: 'order';
  catalog_id: string | null;
  items: OrderItem[];
  /** What the customer typed with the order, if anything. */
  text: string | null;
  total: number;
  currency: string | null;
  /** Our orders.id, once saved. */
  order_id?: string;
}

/** A "Pay now" message we sent for an order (migration 068). */
export interface PaymentMessagePayload {
  kind: 'payment';
  order_id: string;
  order_number: number | null;
  amount: number;
  currency: string;
  /** Our short link (https://<site>/pay/<code>). */
  url: string;
  /** 'request' for the first message, 'reminder' for a follow-up. */
  purpose: 'request' | 'reminder' | 'received';
}

export type ProductMessagePayload = SingleProductPayload | ProductListPayload;
export type CommercePayload = ProductMessagePayload | OrderPayload | PaymentMessagePayload;

export type ProductValidation = { ok: true } | { ok: false; error: string };

const fail = (error: string): ProductValidation => ({ ok: false, error });

function nonEmpty(s: unknown): s is string {
  return typeof s === 'string' && s.trim() !== '';
}

/** Check a product message against Meta's rules before sending. */
export function validateProductPayload(raw: unknown): ProductValidation {
  if (!raw || typeof raw !== 'object') return fail('Pick at least one product.');
  const p = raw as Partial<ProductMessagePayload>;
  // catalog_id is filled in from the WhatsApp settings by the send core.
  if (p.footer && p.footer.length > PRODUCT_LIMITS.footerMaxLength) {
    return fail(`Footer exceeds the ${PRODUCT_LIMITS.footerMaxLength}-character limit.`);
  }

  if (p.kind === 'product') {
    const single = p as SingleProductPayload;
    if (!single.product || !nonEmpty(single.product.product_retailer_id)) {
      return fail('Pick a product.');
    }
    if (single.body && single.body.length > PRODUCT_LIMITS.bodyMaxLength) {
      return fail(`Message exceeds the ${PRODUCT_LIMITS.bodyMaxLength}-character limit.`);
    }
    return { ok: true };
  }

  if (p.kind === 'product_list') {
    const list = p as ProductListPayload;
    if (!nonEmpty(list.header)) return fail('A product list needs a header.');
    if (list.header.length > PRODUCT_LIMITS.headerMaxLength) {
      return fail(`Header exceeds the ${PRODUCT_LIMITS.headerMaxLength}-character limit.`);
    }
    if (!nonEmpty(list.body)) return fail('A product list needs a message.');
    if (list.body.length > PRODUCT_LIMITS.bodyMaxLength) {
      return fail(`Message exceeds the ${PRODUCT_LIMITS.bodyMaxLength}-character limit.`);
    }
    if (!Array.isArray(list.sections) || list.sections.length < 1) {
      return fail('Pick at least one product.');
    }
    if (list.sections.length > PRODUCT_LIMITS.maxSections) {
      return fail(`A product list allows at most ${PRODUCT_LIMITS.maxSections} sections.`);
    }
    let total = 0;
    const seen = new Set<string>();
    for (const section of list.sections) {
      if (!nonEmpty(section?.title)) return fail('Every section needs a title.');
      if (section.title.length > PRODUCT_LIMITS.sectionTitleMaxLength) {
        return fail(
          `Section title exceeds the ${PRODUCT_LIMITS.sectionTitleMaxLength}-character limit.`,
        );
      }
      if (!Array.isArray(section.products) || section.products.length < 1) {
        return fail('Every section needs at least one product.');
      }
      for (const product of section.products) {
        if (!nonEmpty(product?.product_retailer_id)) return fail('A product is missing its id.');
        if (seen.has(product.product_retailer_id)) {
          return fail(`"${product.name || product.product_retailer_id}" is in the list twice.`);
        }
        seen.add(product.product_retailer_id);
        total++;
      }
    }
    if (total > PRODUCT_LIMITS.maxProducts) {
      return fail(`A product list allows at most ${PRODUCT_LIMITS.maxProducts} products.`);
    }
    return { ok: true };
  }

  return fail('Unknown product message.');
}

/** The `interactive` object Meta's /messages endpoint expects. */
export function buildProductInteractive(p: ProductMessagePayload): Record<string, unknown> {
  if (p.kind === 'product') {
    const interactive: Record<string, unknown> = {
      type: 'product',
      action: {
        catalog_id: p.catalog_id,
        product_retailer_id: p.product.product_retailer_id,
      },
    };
    if (p.body?.trim()) interactive.body = { text: p.body.trim() };
    if (p.footer?.trim()) interactive.footer = { text: p.footer.trim() };
    return interactive;
  }
  const interactive: Record<string, unknown> = {
    type: 'product_list',
    header: { type: 'text', text: p.header.trim() },
    body: { text: p.body.trim() },
    action: {
      catalog_id: p.catalog_id,
      sections: p.sections.map((s) => ({
        title: s.title.trim(),
        product_items: s.products.map((x) => ({ product_retailer_id: x.product_retailer_id })),
      })),
    },
  };
  if (p.footer?.trim()) interactive.footer = { text: p.footer.trim() };
  return interactive;
}

/** One line for the conversation list and push notifications. */
export function commercePreviewText(p: CommercePayload): string {
  if (p.kind === 'product') return `🛍️ ${p.product.name || p.product.product_retailer_id}`;
  if (p.kind === 'product_list') {
    const count = p.sections.reduce((n, s) => n + s.products.length, 0);
    return `🛍️ ${p.header} (${count})`;
  }
  if (p.kind === 'payment') {
    const label = p.purpose === 'received' ? 'Payment received' : 'Payment request';
    return `💳 ${label} · ${formatMoney(p.amount, p.currency)}`;
  }
  const qty = p.items.reduce((n, i) => n + i.quantity, 0);
  const total = p.currency ? ` · ${formatMoney(p.total, p.currency)}` : '';
  return `🛒 Order: ${qty} item${qty === 1 ? '' : 's'}${total}`;
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** Shape of `messages[].order` in Meta's webhook. */
export interface WebhookOrder {
  catalog_id?: string;
  text?: string;
  product_items?: {
    product_retailer_id?: string;
    quantity?: number | string;
    item_price?: number | string;
    currency?: string;
  }[];
}

/** Turn a webhook order into our payload. Drops malformed lines. */
export function parseWebhookOrder(order: WebhookOrder | undefined | null): OrderPayload {
  const items: OrderItem[] = [];
  for (const raw of order?.product_items ?? []) {
    const id = typeof raw?.product_retailer_id === 'string' ? raw.product_retailer_id : '';
    const quantity = Number(raw?.quantity);
    const price = Number(raw?.item_price);
    if (!id || !Number.isFinite(quantity) || quantity <= 0) continue;
    items.push({
      product_retailer_id: id,
      quantity,
      item_price: Number.isFinite(price) && price >= 0 ? price : 0,
      currency: typeof raw?.currency === 'string' ? raw.currency.toUpperCase() : '',
    });
  }
  const currencies = [...new Set(items.map((i) => i.currency).filter(Boolean))];
  const total = Math.round(items.reduce((sum, i) => sum + i.quantity * i.item_price, 0) * 100) / 100;
  return {
    kind: 'order',
    catalog_id: order?.catalog_id || null,
    items,
    text: order?.text?.trim() || null,
    total,
    // Mixed currencies can't be summed into one honest total.
    currency: currencies.length === 1 ? currencies[0] : null,
  };
}
