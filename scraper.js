const cheerio = require('cheerio');

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'no-cache'
};

const KNOWN_BRANDS = [
  'Rasasi', 'Lattafa', 'Armaf', 'Afnan', 'French Avenue', 'Fragrance World',
  'Maison Alhambra', 'Zimaya', 'Ahmed Al Maghribi', 'Al Haramain', 'Ajmal',
  'Swiss Arabian', 'Dumont', 'Khadlaj', 'Rue Broca', 'Rayhaan', 'Paris Corner',
  'Emir', 'Pendora', 'Zara', 'Dior', 'Chanel', 'YSL', 'Yves Saint Laurent',
  'Versace', 'Giorgio Armani', 'Armani', 'Jean Paul Gaultier', 'JPG',
  'Paco Rabanne', 'Rabanne', 'Creed', 'Parfums de Marly', 'Mancera', 'Montale',
  'Nishane', 'Xerjoff', 'Tom Ford', 'Azzaro', 'Valentino', 'Prada', 'Gucci',
  'Burberry', 'Calvin Klein', 'Davidoff', 'Dolce & Gabbana', 'Givenchy',
  'Hugo Boss', 'Boss', 'Issey Miyake', 'Kenzo', 'Lacoste', 'Montblanc',
  'Nautica', 'Ralph Lauren', 'Viktor & Rolf', 'Initio', 'Byredo', 'Diptyque',
  'Le Labo', 'Amouage', 'Roja', 'Jo Malone', 'Carolina Herrera', 'Mugler',
  'Guerlain', 'Hermes', 'Bvlgari', 'Cartier', 'Dunhill', 'Mercedes-Benz',
  'Bentley', 'Salvatore Ferragamo', 'Narciso Rodriguez', 'Lancome', 'Kayali',
  'Gissah', 'Ibrahim Al Qurashi', 'Abdul Samad Al Qurashi', 'Reef', 'Arabiyat'
];

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&ndash;|&#8211;/g, '-')
    .replace(/&mdash;|&#8212;/g, '-')
    .replace(/&#8217;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePriceNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val) : 0;
  if (!val) return 0;
  const cleaned = String(val).replace(/[^\d.]/g, '');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function parsePerfumeMetadata(rawTitle, brandHint = '', categoryHint = '') {
  const title = decodeHtmlEntities(rawTitle);
  const lower = title.toLowerCase();
  const catLower = String(categoryHint || '').toLowerCase();

  // 1. Brand extraction
  let brand = decodeHtmlEntities(brandHint || '').trim();
  if (!brand) {
    for (const b of KNOWN_BRANDS) {
      const re = new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(title)) {
        brand = b;
        break;
      }
    }
  }
  if (!brand) {
    const firstWord = title.split(/[\s\-–|]/).filter(Boolean)[0] || 'Other';
    brand = firstWord.length > 1 ? firstWord : 'Other';
  }

  // 2. Size (ml) extraction
  let sizeMl = null;
  const mlMatch = title.match(/(\d+(?:\.\d+)?)\s*(?:ml|m\.l\.)\b/i);
  if (mlMatch) {
    sizeMl = Math.round(parseFloat(mlMatch[1]));
  }

  // 3. Concentration extraction
  let concentration = 'EDP';
  if (/\b(extrait|extraits|extract)\b/i.test(lower)) concentration = 'Extrait';
  else if (/\b(elixir)\b/i.test(lower)) concentration = 'Elixir';
  else if (/\b(eau de parfum|edp)\b/i.test(lower)) concentration = 'EDP';
  else if (/\b(eau de toilette|edt)\b/i.test(lower)) concentration = 'EDT';
  else if (/\b(eau de cologne|edc|cologne)\b/i.test(lower)) concentration = 'EDC';
  else if (/\b(parfum|pure parfum)\b/i.test(lower)) concentration = 'Parfum';
  else if (/\b(attar|oil|concentrated perfume oil|cpo)\b/i.test(lower)) concentration = 'Oil/Attar';
  else if (/\b(mist|body mist|spray)\b/i.test(lower)) concentration = 'Mist';
  else concentration = 'Standard';

  // 4. Product Type (Full Box / Tester / Decant / Gift Set)
  let productType = 'Full Box';
  if (/\b(decant|sample|vial|2ml|3ml|5ml|10ml|15ml|20ml|30ml decant)\b/i.test(lower) || catLower.includes('decant') || (sizeMl && sizeMl <= 15 && !lower.includes('oil') && !lower.includes('attar'))) {
    productType = 'Decant';
  } else if (/\b(tester|without cap|no box|unboxed)\b/i.test(lower) || catLower.includes('tester')) {
    productType = 'Tester';
  } else if (/\b(gift set|set|combo|pack)\b/i.test(lower) || catLower.includes('gift')) {
    productType = 'Gift Set';
  }

  // 5. Canonical Matching Key (so same perfume across 4 stores groups automatically)
  let norm = lower
    .replace(/\b(eau de parfum|eau de toilette|eau de cologne|parfum|extrait|edp|edt|edc|for men|for women|unisex|men|women|perfume|fragrance|spray|original|authentic|bnib|intact|full presentation|box|bottle|in bangladesh|bd)\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ml|fl\.?\s*oz|oz)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Keep core tokens sorted/cleaned to tolerate small wording differences
  const stopWords = new Set(['by', 'the', 'of', 'pour', 'homme', 'femme', 'de', 'la', 'le']);
  const tokens = norm.split(' ').filter(t => t && !stopWords.has(t));
  const coreName = tokens.join(' ') || norm || lower;
  const canonicalKey = `${coreName}__${sizeMl || 0}__${productType.toLowerCase()}__${concentration.toLowerCase()}`;

  return {
    title,
    brand,
    sizeMl,
    concentration,
    productType,
    canonicalKey
  };
}

function resolveUrl(href, baseUrl) {
  if (!href) return '';
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return String(href);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      headers: { ...BROWSER_HEADERS, ...(options.headers || {}) },
      signal: controller.signal
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * Engine 1: WooCommerce Store API (/wp-json/wc/store/v1/products)
 * Fast, public, returns real product images, prices, regular_price, is_in_stock, stock quantity
 */
async function tryWooStoreApi(baseUrl, maxPages = 25, onProgress = () => {}) {
  const products = [];
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const endpoints = [
    `${cleanBase}/wp-json/wc/store/v1/products`,
    `${cleanBase}/wp-json/wc/store/products`
  ];

  for (const endpoint of endpoints) {
    let page = 1;
    let totalPages = 1;
    let worked = false;

    while (page <= Math.min(totalPages, maxPages)) {
      const url = `${endpoint}?per_page=100&page=${page}`;
      const res = await fetchWithTimeout(url, {
        headers: { 'Accept': 'application/json', 'Referer': cleanBase + '/' }
      });

      if (!res.ok) {
        if (page === 1) break;
        else break;
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('json')) break;

      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) {
        if (page === 1) break;
        else break;
      }

      worked = true;
      const headerPages = parseInt(res.headers.get('x-wp-totalpages') || '1', 10);
      if (headerPages > totalPages) totalPages = headerPages;

      for (const item of data) {
        const prices = item.prices || {};
        const minorUnit = typeof prices.currency_minor_unit === 'number' ? prices.currency_minor_unit : 2;
        const divisor = Math.pow(10, minorUnit);

        let price = prices.price ? Math.round(Number(prices.price) / divisor) : 0;
        let regularPrice = prices.regular_price ? Math.round(Number(prices.regular_price) / divisor) : price;
        if (price === 0 && prices.price_range?.min_amount) {
          price = Math.round(Number(prices.price_range.min_amount) / divisor);
          regularPrice = prices.price_range?.max_amount
            ? Math.round(Number(prices.price_range.max_amount) / divisor)
            : price;
        }
        if (regularPrice < price) regularPrice = price;

        const image = item.images && item.images.length > 0
          ? resolveUrl(item.images[0].src || item.images[0].thumbnail, cleanBase)
          : '';

        const brandHint = (item.brands && item.brands[0]?.name) || '';
        const categoryHint = (item.categories || []).map(c => c.name).join(' ');
        const meta = parsePerfumeMetadata(item.name || 'Unnamed Perfume', brandHint, categoryHint);

        // Extract exact stock quantity if store exposes it
        let stockQuantity = null;
        if (typeof item.add_to_cart?.maximum === 'number' && item.add_to_cart.maximum > 0 && item.add_to_cart.maximum < 9999) {
          stockQuantity = item.add_to_cart.maximum;
        } else if (item.stock_availability?.text) {
          const qtyMatch = String(item.stock_availability.text).match(/(\d+)\s+in stock/i);
          if (qtyMatch) stockQuantity = parseInt(qtyMatch[1], 10);
        }

        const inStock = item.is_in_stock !== undefined
          ? Boolean(item.is_in_stock)
          : (item.stock_availability?.class !== 'out-of-stock');

        products.push({
          externalId: String(item.id || item.permalink),
          url: resolveUrl(item.permalink, cleanBase),
          image,
          price,
          regularPrice,
          inStock,
          stockQuantity,
          ...meta
        });
      }

      onProgress(`WooCommerce API: fetched page ${page}/${Math.min(totalPages, maxPages)} (${products.length} items)`);
      if (data.length < 100 && page >= totalPages) break;
      page++;
      await sleep(300);
    }

    if (worked && products.length > 0) {
      return { engine: 'WooCommerce Store API', products };
    }
  }
  return null;
}

/**
 * Engine 2: Shopify Public JSON API (/products.json)
 */
async function tryShopifyApi(baseUrl, maxPages = 15, onProgress = () => {}) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const products = [];

  for (let page = 1; page <= maxPages; page++) {
    const url = `${cleanBase}/products.json?limit=250&page=${page}`;
    const res = await fetchWithTimeout(url, {
      headers: { 'Accept': 'application/json', 'Referer': cleanBase + '/' }
    });
    if (!res.ok) break;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('json')) break;

    const json = await res.json();
    const list = json?.products;
    if (!Array.isArray(list) || list.length === 0) break;

    for (const p of list) {
      const variants = Array.isArray(p.variants) && p.variants.length ? p.variants : [{}];
      const baseImg = (p.images && p.images[0]?.src) ? resolveUrl(p.images[0].src, cleanBase) : '';

      for (const v of variants) {
        const variantSuffix = v.title && v.title.toLowerCase() !== 'default title' ? ` ${v.title}` : '';
        const fullTitle = `${p.title || ''}${variantSuffix}`.trim();
        const price = parsePriceNumber(v.price);
        let regularPrice = parsePriceNumber(v.compare_at_price) || price;
        if (regularPrice < price) regularPrice = price;
        const inStock = v.available !== undefined ? Boolean(v.available) : true;
        const img = v.featured_image?.src ? resolveUrl(v.featured_image.src, cleanBase) : baseImg;
        const meta = parsePerfumeMetadata(fullTitle, p.vendor || '', p.product_type || '');

        products.push({
          externalId: String(v.id || p.id),
          url: `${cleanBase}/products/${p.handle}${v.id ? `?variant=${v.id}` : ''}`,
          image: img,
          price,
          regularPrice,
          inStock,
          stockQuantity: typeof v.inventory_quantity === 'number' ? v.inventory_quantity : null,
          ...meta
        });
      }
    }

    onProgress(`Shopify API: page ${page} (${products.length} items)`);
    if (list.length < 250) break;
    await sleep(300);
  }

  if (products.length > 0) {
    return { engine: 'Shopify JSON API', products };
  }
  return null;
}

/**
 * Engine 3: Custom HTML / WooCommerce DOM / Next.js / JSON-LD Crawler Fallback
 */
async function tryHtmlCrawler(baseUrl, maxPages = 10, onProgress = () => {}) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const candidatePaths = ['/shop/', '/products/', '/perfumes/', '/collections/all', '/'];
  const seenUrls = new Set();
  const products = [];

  for (const startPath of candidatePaths) {
    let foundOnPath = 0;
    for (let page = 1; page <= maxPages; page++) {
      let pageUrl = `${cleanBase}${startPath}`;
      if (page > 1) {
        if (startPath === '/') break;
        pageUrl = startPath.endsWith('/')
          ? `${cleanBase}${startPath}page/${page}/`
          : `${cleanBase}${startPath}?page=${page}`;
      }

      let res;
      try {
        res = await fetchWithTimeout(pageUrl, { headers: { 'Referer': cleanBase + '/' } });
      } catch {
        break;
      }
      if (!res.ok) break;
      const html = await res.text();
      const $ = cheerio.load(html);
      let addedThisPage = 0;

      // 3A. Check Next.js __NEXT_DATA__ or embedded JSON-LD Product lists
      $('script[type="application/ld+json"]').each((_, el) => {
        try {
          const parsed = JSON.parse($(el).text());
          const nodes = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
          for (const node of nodes) {
            if (node['@type'] === 'Product' && node.name) {
              const offer = Array.isArray(node.offers) ? node.offers[0] : (node.offers || {});
              const pUrl = resolveUrl(offer.url || node.url || pageUrl, cleanBase);
              if (seenUrls.has(pUrl)) continue;
              seenUrls.add(pUrl);
              const price = parsePriceNumber(offer.price || offer.lowPrice);
              const img = Array.isArray(node.image) ? node.image[0] : (node.image?.url || node.image || '');
              const avail = String(offer.availability || '').toLowerCase();
              const inStock = avail ? !avail.includes('outofstock') : true;
              const meta = parsePerfumeMetadata(node.name, node.brand?.name || '');
              if (price > 0) {
                products.push({
                  externalId: pUrl,
                  url: pUrl,
                  image: resolveUrl(img, cleanBase),
                  price,
                  regularPrice: price,
                  inStock,
                  stockQuantity: null,
                  ...meta
                });
                addedThisPage++;
              }
            }
          }
        } catch {}
      });

      // 3B. Parse WooCommerce / generic product cards in HTML
      const cardSelectors = [
        'li.product',
        'div.product-grid-item',
        'div.product-small',
        'article.product',
        '.product-item',
        '.product-card',
        '[data-product_id]'
      ];
      const $cards = $(cardSelectors.join(', '));

      $cards.each((_, card) => {
        const $c = $(card);
        const $link = $c.find('a[href]').first();
        const rawHref = $link.attr('href');
        const pUrl = resolveUrl(rawHref, cleanBase);
        if (!pUrl || seenUrls.has(pUrl)) return;

        const rawTitle = (
          $c.find('.woocommerce-loop-product__title, .product-title, .wd-entities-title, h2, h3, h4').first().text() ||
          $link.attr('title') ||
          $c.find('img').first().attr('alt') ||
          ''
        ).trim();
        if (!rawTitle || rawTitle.length < 3) return;

        // Extract real image (supporting lazy-loading attributes used by BD WooCommerce themes)
        const $img = $c.find('img').first();
        const rawImg =
          $img.attr('data-src') ||
          $img.attr('data-lazy-src') ||
          $img.attr('data-original') ||
          ($img.attr('data-srcset') || '').split(',')[0]?.trim().split(' ')[0] ||
          $img.attr('src') ||
          '';
        const image = rawImg && !rawImg.startsWith('data:image') ? resolveUrl(rawImg, cleanBase) : '';

        // Extract sale price vs regular price
        let price = 0;
        let regularPrice = 0;
        const insText = $c.find('ins .amount, ins bdi, ins').first().text();
        const delText = $c.find('del .amount, del bdi, del').first().text();
        if (insText) {
          price = parsePriceNumber(insText);
          regularPrice = parsePriceNumber(delText) || price;
        } else {
          const allAmounts = $c.find('.price .amount, .price bdi, .price, [class*="price"]')
            .map((__, el) => parsePriceNumber($(el).text()))
            .get()
            .filter(n => n > 50 && n < 500000);
          if (allAmounts.length >= 2) {
            price = Math.min(...allAmounts);
            regularPrice = Math.max(...allAmounts);
          } else if (allAmounts.length === 1) {
            price = allAmounts[0];
            regularPrice = allAmounts[0];
          }
        }
        if (price <= 0) return;

        // Stock status detection
        const cardClass = ($c.attr('class') || '').toLowerCase();
        const cardText = $c.text().toLowerCase();
        const outOfStock =
          cardClass.includes('outofstock') ||
          cardClass.includes('out-of-stock') ||
          /\b(out of stock|sold out|stock out|unavailable)\b/i.test(cardText);

        seenUrls.add(pUrl);
        const meta = parsePerfumeMetadata(rawTitle);
        products.push({
          externalId: $c.attr('data-product_id') || pUrl,
          url: pUrl,
          image,
          price,
          regularPrice: Math.max(regularPrice, price),
          inStock: !outOfStock,
          stockQuantity: null,
          ...meta
        });
        addedThisPage++;
      });

      foundOnPath += addedThisPage;
      onProgress(`HTML Crawler (${startPath} p.${page}): ${products.length} items`);
      if (addedThisPage === 0) break;
      await sleep(350);
    }
    if (foundOnPath > 0) break;
  }

  if (products.length > 0) {
    return { engine: 'HTML DOM Crawler', products };
  }
  return null;
}

/**
 * Main Store Scanner — Tries API engines first, then HTML fallback
 */
async function scanStore(store, onProgress = () => {}) {
  const startedAt = Date.now();
  const errors = [];

  if (!store.url || !store.url.startsWith('http')) {
    throw new Error('Invalid store URL');
  }

  // 1. Try WooCommerce Store API
  try {
    const woo = await tryWooStoreApi(store.url, 25, onProgress);
    if (woo && woo.products.length > 0) {
      return {
        ...woo,
        durationMs: Date.now() - startedAt
      };
    }
  } catch (err) {
    errors.push(`WooAPI: ${err.message}`);
  }

  // 2. Try Shopify API
  try {
    const shopify = await tryShopifyApi(store.url, 15, onProgress);
    if (shopify && shopify.products.length > 0) {
      return {
        ...shopify,
        durationMs: Date.now() - startedAt
      };
    }
  } catch (err) {
    errors.push(`Shopify: ${err.message}`);
  }

  // 3. Try HTML DOM & JSON-LD Crawler
  try {
    const html = await tryHtmlCrawler(store.url, 10, onProgress);
    if (html && html.products.length > 0) {
      return {
        ...html,
        durationMs: Date.now() - startedAt
      };
    }
  } catch (err) {
    errors.push(`HTML: ${err.message}`);
  }

  throw new Error(
    `Could not fetch products from ${store.url}. Site may be blocking bots/Cloudflare or uses a custom JS storefront. Details: ${errors.join(' | ') || '0 products parsed'}`
  );
}

module.exports = {
  scanStore,
  parsePerfumeMetadata,
  BROWSER_HEADERS
};
