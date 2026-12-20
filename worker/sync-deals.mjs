import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const SOURCES = [
  {
    slug: 'santa',
    name: 'Санта',
    url: 'https://santaretail.by/pokupatelyam/vygodnye-predlozheniya/'
  },
  {
    slug: 'korona',
    name: 'Корона',
    url: 'https://korona.by/hypermarkets/promotions'
  }
];

function parsePrice(text) {
  if (!text) return null;
  const match = String(text).replace(',', '.').match(/(\d+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function makeHash(row) {
  return crypto
    .createHash('sha256')
    .update(`${row.store_slug}|${row.title}|${row.new_price ?? ''}|${row.url}`)
    .digest('hex');
}

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; WalletDealsBot/1.0)',
      'Accept-Language': 'ru-RU,ru;q=0.9'
    }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

function parseGenericPromoCards(html, source) {
  const $ = cheerio.load(html);
  const items = [];

  const selectors = [
    '.promo-card',
    '.action-card',
    '.catalog-item',
    '.product-card',
    '[data-promo-item]'
  ];

  $(selectors.join(',')).each((_, el) => {
    const node = $(el);
    const title = node.find('.title, .name, h3, h4').first().text().trim();
    if (!title) return;

    const oldPrice = parsePrice(node.find('.old-price, .price-old, del').first().text());
    const newPrice = parsePrice(node.find('.new-price, .price-new, .price').first().text());

    const discountText = node.find('.discount, .badge, .sale').first().text();
    const discountMatch = discountText.match(/-?\d{1,2}/);
    const discountPct = discountMatch ? Math.abs(Number(discountMatch[0])) : null;

    const rawImg = node.find('img').first().attr('data-src') || node.find('img').first().attr('src') || '';
    const imageUrl = rawImg ? new URL(rawImg, source.url).toString() : null;

    const rawHref = node.find('a').first().attr('href') || source.url;
    const itemUrl = new URL(rawHref, source.url).toString();

    const row = {
      store_slug: source.slug,
      store_name: source.name,
      title,
      old_price: oldPrice,
      new_price: newPrice,
      discount_pct: discountPct,
      image_url: imageUrl,
      url: itemUrl,
      updated_at: new Date().toISOString()
    };

    items.push({ ...row, deal_hash: makeHash(row) });
  });

  return items;
}

async function run() {
  const allDeals = [];

  for (const source of SOURCES) {
    try {
      const html = await fetchHtml(source.url);
      const parsed = parseGenericPromoCards(html, source);
      console.log(`[${source.slug}] parsed ${parsed.length} items`);
      allDeals.push(...parsed);
    } catch (err) {
      console.error(`[${source.slug}] failed:`, err.message);
    }
  }

  if (!allDeals.length) {
    console.log('No deals parsed (check selectors or whether pages load via JS/API).');
    return;
  }

  const deduped = Array.from(new Map(allDeals.map((d) => [d.deal_hash, d])).values());

  const { error } = await supabase
    .from('store_deals')
    .upsert(deduped, { onConflict: 'deal_hash' });

  if (error) throw error;
  console.log(`Upserted ${deduped.length} deals into store_deals.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
