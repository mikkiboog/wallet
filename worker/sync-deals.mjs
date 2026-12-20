import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DEALS_PROXY_URL = process.env.DEALS_PROXY_URL;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const BASE_SANTA_URL = 'https://santaretail.by';
const SOURCES = [
  {
    slug: 'santa',
    name: 'Санта',
    url: 'https://santaretail.by/pokupatelyam/vygodnye-predlozheniya/',
  },
  {
    slug: 'korona',
    name: 'Корона',
    url: 'https://korona.by/hypermarkets/promotions',
  },
];

function makeDealHash(storeSlug, title, url) {
  return crypto
    .createHash('sha256')
    .update(`${storeSlug}|${title.toLowerCase().trim()}|${url}`)
    .digest('hex');
}

function parsePrice(text) {
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, '').replace(',', '.');
  const match = cleaned.match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

async function fetchHtml(url) {
  const targetUrl = DEALS_PROXY_URL
    ? `${DEALS_PROXY_URL}${DEALS_PROXY_URL.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`
    : url;

  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

function parseSanta(html, source) {
  const $ = cheerio.load(html);
  const items = [];
  const nowIso = new Date().toISOString();

  $('.list_element .good_card').each((_, el) => {
    const card = $(el);
    const title = card.find('p.card_text').text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    const rawPrice = card.find('.price_tag .spec_price_value').text().replace(/\s+/g, ' ').trim();
    const imgSrc = card.find('.card_image > img').attr('src')?.trim();
    const href = card.find('a').first().attr('href')?.trim();
    const dealUrl = href ? new URL(href, BASE_SANTA_URL).href : source.url;

    items.push({
      deal_hash: makeDealHash(source.slug, title, dealUrl),
      store_slug: source.slug,
      store_name: source.name,
      title,
      old_price: null,
      new_price: parsePrice(rawPrice),
      discount_pct: null,
      image_url: imgSrc ? new URL(imgSrc, BASE_SANTA_URL).href : null,
      url: dealUrl,
      updated_at: nowIso,
    });
  });

  return items;
}

const allDeals = [];

for (const source of SOURCES) {
  try {
    const html = await fetchHtml(source.url);
    if (source.slug === 'santa') {
      const parsed = parseSanta(html, source);
      console.log(`[santa] parsed ${parsed.length} items`);
      allDeals.push(...parsed);
    } else {
      console.log(`[${source.slug}] parser not wired yet, skipped`);
    }
  } catch (err) {
    const cause = err?.cause?.code ? ` (${err.cause.code})` : '';
    console.error(`[${source.slug}] failed: ${err.message}${cause}`);
  }
}

if (allDeals.length === 0) {
  console.warn('No deals parsed — skipping DB write to preserve existing store_deals records.');
  process.exit(0);
}

const { error } = await supabase
  .from('store_deals')
  .upsert(allDeals, { onConflict: 'deal_hash' });

if (error) {
  throw error;
}

console.log(`Upserted ${allDeals.length} deals into store_deals.`);
