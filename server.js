const express = require('express');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { scanStore, BROWSER_HEADERS } = require('./scraper');

const app = express();
const PORT = process.env.PORT || 3456;
const IS_PKG = Boolean(process.pkg);
const RUNTIME_DIR = IS_PKG ? path.dirname(process.execPath) : __dirname;
const DATA_DIR = path.join(RUNTIME_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

app.use(express.json({ limit: '5mb' }));
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(INDEX_HTML);
});
app.use(express.static(PUBLIC_DIR));

function openBrowser(url) {
  if (process.platform === 'win32') exec(`start "" "${url}"`);
  else if (process.platform === 'darwin') exec(`open "${url}"`);
  else exec(`xdg-open "${url}"`);
}

// Default database configuration with the 3 provided BD perfume stores + 4th configurable slot
function createDefaultDb() {
  return {
    stores: [
      {
        id: 'scentzonebd',
        name: 'ScentZone BD',
        url: 'https://scentzonebd.com',
        insideDhaka: 80,
        outsideDhaka: 130,
        freeDeliveryMin: 5000,
        enabled: true,
        lastScanAt: null,
        lastEngine: null,
        lastStatus: 'idle',
        lastError: null,
        durationMs: 0
      },
      {
        id: 'fragwavebd',
        name: 'FragWave BD',
        url: 'https://fragwavebd.com',
        insideDhaka: 70,
        outsideDhaka: 130,
        freeDeliveryMin: 4500,
        enabled: true,
        lastScanAt: null,
        lastEngine: null,
        lastStatus: 'idle',
        lastError: null,
        durationMs: 0
      },
      {
        id: 'fragranticabd',
        name: 'Fragrantica Bangladesh',
        url: 'https://fragranticabangladesh.com',
        insideDhaka: 80,
        outsideDhaka: 150,
        freeDeliveryMin: 6000,
        enabled: true,
        lastScanAt: null,
        lastEngine: null,
        lastStatus: 'idle',
        lastError: null,
        durationMs: 0
      },
      {
        id: 'store4',
        name: '4th Store (Add URL)',
        url: '',
        insideDhaka: 80,
        outsideDhaka: 130,
        freeDeliveryMin: 5000,
        enabled: false,
        lastScanAt: null,
        lastEngine: null,
        lastStatus: 'idle',
        lastError: null,
        durationMs: 0
      }
    ],
    products: {},       // keyed by `${storeId}::${externalId}`
    events: [],         // newest first: STOCK_IN, STOCK_OUT, PRICE_DROP, PRICE_UP, NEW_PRODUCT
    alerts: [],         // user alerts: { id, canonicalKey, title, type: 'RESTOCK'|'PRICE_DROP', targetPrice, active, createdAt }
    alertLogs: [],      // triggered alerts history
    manualMerges: {},   // productId -> targetCanonicalKey
    settings: {
      autoScanEnabled: true,
      autoScanMinutes: 30,
      telegramBotToken: '',
      telegramChatId: ''
    },
    lastGlobalScanAt: null
  };
}

let db = createDefaultDb();
if (fs.existsSync(DB_PATH)) {
  try {
    const raw = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    db = { ...createDefaultDb(), ...raw };
  } catch (e) {
    console.error('Failed to read existing db.json, using default:', e.message);
  }
}

function saveDb() {
  const payload = JSON.stringify(db, null, 2);
  const tmp = DB_PATH + '.tmp';
  try {
    fs.writeFileSync(tmp, payload, 'utf-8');
    fs.renameSync(tmp, DB_PATH);
  } catch {
    fs.writeFileSync(DB_PATH, payload, 'utf-8');
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

// Live Scan State (polled by UI for real-time progress)
let scanState = {
  isScanning: false,
  currentStore: null,
  message: 'Ready',
  progress: 0,
  totalStores: 0,
  completedStores: 0,
  startedAt: null
};

async function sendTelegramNotification(text) {
  const { telegramBotToken, telegramChatId } = db.settings || {};
  if (!telegramBotToken || !telegramChatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: telegramChatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: false
      })
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Process scraped products for a store and detect exact Stock IN, Stock OUT, Price DROP, Price UP, and New Arrivals
 */
async function applyScanResults(store, scrapedProducts) {
  const now = new Date().toISOString();
  const isFirstEverScanForStore = !Object.values(db.products).some(p => p.storeId === store.id);
  const seenKeys = new Set();
  const newEvents = [];

  for (const item of scrapedProducts) {
    const key = `${store.id}::${item.externalId}`;
    seenKeys.add(key);
    const prev = db.products[key];

    if (!prev) {
      // Brand new product
      db.products[key] = {
        id: key,
        storeId: store.id,
        storeName: store.name,
        externalId: item.externalId,
        url: item.url,
        image: item.image,
        title: item.title,
        brand: item.brand,
        sizeMl: item.sizeMl,
        concentration: item.concentration,
        productType: item.productType,
        canonicalKey: item.canonicalKey,
        price: item.price,
        regularPrice: item.regularPrice,
        inStock: item.inStock,
        stockQuantity: item.stockQuantity,
        firstSeenAt: now,
        lastSeenAt: now,
        lastUpdatedAt: now,
        priceHistory: [{ price: item.price, regularPrice: item.regularPrice, at: now }]
      };

      // Only log NEW_PRODUCT events after initial baseline scan so the feed isn't flooded on Day 1
      if (!isFirstEverScanForStore) {
        newEvents.push({
          id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: 'NEW_PRODUCT',
          storeId: store.id,
          storeName: store.name,
          productId: key,
          canonicalKey: db.manualMerges[key] || item.canonicalKey,
          title: item.title,
          brand: item.brand,
          image: item.image,
          url: item.url,
          oldPrice: null,
          newPrice: item.price,
          priceDiff: 0,
          priceDiffPct: 0,
          inStock: item.inStock,
          stockQuantity: item.stockQuantity,
          timestamp: now
        });
      }
    } else {
      // Compare with previous snapshot!
      const effectiveKey = db.manualMerges[key] || prev.canonicalKey || item.canonicalKey;

      // 1. Detect Stock Status Change (STOCK_IN / STOCK_OUT)
      if (prev.inStock !== item.inStock) {
        const evtType = item.inStock ? 'STOCK_IN' : 'STOCK_OUT';
        newEvents.push({
          id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: evtType,
          storeId: store.id,
          storeName: store.name,
          productId: key,
          canonicalKey: effectiveKey,
          title: item.title,
          brand: item.brand,
          image: item.image || prev.image,
          url: item.url,
          oldPrice: prev.price,
          newPrice: item.price,
          priceDiff: item.price - prev.price,
          priceDiffPct: prev.price > 0 ? Math.round(((item.price - prev.price) / prev.price) * 100) : 0,
          inStock: item.inStock,
          stockQuantity: item.stockQuantity,
          timestamp: now
        });
        prev.lastUpdatedAt = now;
      }

      // 2. Detect Price Change (PRICE_DROP / PRICE_UP)
      if (item.price > 0 && prev.price > 0 && item.price !== prev.price) {
        const diff = item.price - prev.price;
        const pct = Math.round((diff / prev.price) * 100);
        const evtType = diff < 0 ? 'PRICE_DROP' : 'PRICE_UP';
        newEvents.push({
          id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: evtType,
          storeId: store.id,
          storeName: store.name,
          productId: key,
          canonicalKey: effectiveKey,
          title: item.title,
          brand: item.brand,
          image: item.image || prev.image,
          url: item.url,
          oldPrice: prev.price,
          newPrice: item.price,
          priceDiff: diff,
          priceDiffPct: pct,
          inStock: item.inStock,
          stockQuantity: item.stockQuantity,
          timestamp: now
        });
        prev.priceHistory = prev.priceHistory || [];
        prev.priceHistory.push({ price: item.price, regularPrice: item.regularPrice, at: now });
        if (prev.priceHistory.length > 90) prev.priceHistory = prev.priceHistory.slice(-90);
        prev.lastUpdatedAt = now;
      } else {
        // Record daily price snapshot if last entry was > 20 hours ago (for smooth chart)
        const lastHist = prev.priceHistory?.[prev.priceHistory.length - 1];
        if (!lastHist || (Date.now() - new Date(lastHist.at).getTime()) > 20 * 3600 * 1000) {
          prev.priceHistory = prev.priceHistory || [];
          prev.priceHistory.push({ price: item.price, regularPrice: item.regularPrice, at: now });
          if (prev.priceHistory.length > 90) prev.priceHistory = prev.priceHistory.slice(-90);
        }
      }

      // Update fields
      prev.title = item.title;
      prev.brand = item.brand;
      prev.sizeMl = item.sizeMl;
      prev.concentration = item.concentration;
      prev.productType = item.productType;
      prev.canonicalKey = item.canonicalKey;
      prev.price = item.price;
      prev.regularPrice = item.regularPrice;
      prev.inStock = item.inStock;
      prev.stockQuantity = item.stockQuantity;
      prev.image = item.image || prev.image;
      prev.url = item.url;
      prev.lastSeenAt = now;
    }
  }

  // Prepend new events & keep latest 2000 events
  if (newEvents.length > 0) {
    db.events = [...newEvents, ...db.events].slice(0, 2000);
    await evaluateAlerts(newEvents);
  }
}

async function evaluateAlerts(newEvents) {
  const activeAlerts = (db.alerts || []).filter(a => a.active);
  if (activeAlerts.length === 0) return;

  for (const evt of newEvents) {
    for (const alert of activeAlerts) {
      const keyMatch = alert.canonicalKey === evt.canonicalKey ||
        evt.title.toLowerCase().includes((alert.title || '').toLowerCase());
      if (!keyMatch) continue;

      let triggered = false;
      let reason = '';

      if (alert.type === 'RESTOCK' && evt.type === 'STOCK_IN') {
        triggered = true;
        reason = `BACK IN STOCK at ${evt.storeName} — ৳${evt.newPrice.toLocaleString()}`;
      } else if (alert.type === 'PRICE_DROP' && evt.inStock && evt.newPrice > 0 && evt.newPrice <= Number(alert.targetPrice)) {
        triggered = true;
        reason = `TARGET PRICE HIT at ${evt.storeName} — ৳${evt.newPrice.toLocaleString()} (Target: ৳${Number(alert.targetPrice).toLocaleString()})`;
      }

      if (triggered) {
        const logEntry = {
          id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          alertId: alert.id,
          title: evt.title,
          storeName: evt.storeName,
          reason,
          url: evt.url,
          timestamp: evt.timestamp
        };
        db.alertLogs.unshift(logEntry);
        db.alertLogs = db.alertLogs.slice(0, 200);

        const tgMsg = `🔔 <b>Perfume Monitor by Avash</b>\n\n<b>${evt.title}</b>\n${reason}\n\n🔗 <a href="${evt.url}">Buy Now</a>`;
        await sendTelegramNotification(tgMsg);
      }
    }
  }
}

async function runScan(storeIds = null) {
  if (scanState.isScanning) return { alreadyRunning: true };

  const targetStores = db.stores.filter(s =>
    s.enabled && s.url && s.url.startsWith('http') && (!storeIds || storeIds.includes(s.id))
  );

  scanState = {
    isScanning: true,
    currentStore: null,
    message: `Starting scan for ${targetStores.length} store(s)...`,
    progress: 0,
    totalStores: targetStores.length,
    completedStores: 0,
    startedAt: new Date().toISOString()
  };

  const results = [];

  for (let i = 0; i < targetStores.length; i++) {
    const store = targetStores[i];
    scanState.currentStore = store.name;
    scanState.message = `Scanning ${store.name}...`;
    scanState.progress = Math.round((i / Math.max(targetStores.length, 1)) * 100);

    try {
      const res = await scanStore(store, (msg) => {
        scanState.message = `${store.name}: ${msg}`;
      });
      await applyScanResults(store, res.products);

      store.lastScanAt = new Date().toISOString();
      store.lastEngine = res.engine;
      store.lastStatus = 'ok';
      store.lastError = null;
      store.durationMs = res.durationMs;

      results.push({ storeId: store.id, name: store.name, ok: true, count: res.products.length, engine: res.engine });
    } catch (err) {
      store.lastScanAt = new Date().toISOString();
      store.lastStatus = 'error';
      store.lastError = err.message;
      results.push({ storeId: store.id, name: store.name, ok: false, error: err.message });
    }

    scanState.completedStores = i + 1;
    scanState.progress = Math.round(((i + 1) / Math.max(targetStores.length, 1)) * 100);
    saveDb();
  }

  db.lastGlobalScanAt = new Date().toISOString();
  saveDb();

  scanState.isScanning = false;
  scanState.currentStore = null;
  scanState.message = 'Scan completed';
  scanState.progress = 100;

  return { ok: true, results };
}

// Compute aggregated dashboard data (Store stats + Merged comparison groups + Events)
function buildDashboardPayload() {
  const allProducts = Object.values(db.products);
  const storeMap = {};
  for (const s of db.stores) storeMap[s.id] = s;

  // 1. Per-store inventory summary ("Kon store-e koita ki ki stock-e ase")
  const storeStats = db.stores.map(store => {
    const items = allProducts.filter(p => p.storeId === store.id);
    const inStockItems = items.filter(p => p.inStock);
    const outOfStockItems = items.filter(p => !p.inStock);
    const recentDrops = db.events.filter(e => e.storeId === store.id && e.type === 'PRICE_DROP').length;
    const recentRestocks = db.events.filter(e => e.storeId === store.id && e.type === 'STOCK_IN').length;
    const recentStockOuts = db.events.filter(e => e.storeId === store.id && e.type === 'STOCK_OUT').length;
    return {
      ...store,
      totalCount: items.length,
      inStockCount: inStockItems.length,
      outOfStockCount: outOfStockItems.length,
      recentDrops,
      recentRestocks,
      recentStockOuts
    };
  });

  // 2. Group matched products across stores for Price Comparison
  const groupMap = new Map();
  for (const p of allProducts) {
    const groupKey = db.manualMerges[p.id] || p.canonicalKey || p.id;
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, {
        canonicalKey: groupKey,
        title: p.title,
        brand: p.brand,
        sizeMl: p.sizeMl,
        concentration: p.concentration,
        productType: p.productType,
        image: p.image || '',
        listings: []
      });
    }
    const g = groupMap.get(groupKey);
    // Pick the best real image from ANY store that has one
    if (!g.image && p.image) g.image = p.image;
    if (!g.sizeMl && p.sizeMl) g.sizeMl = p.sizeMl;
    // Prefer cleaner / shorter title if available
    if (p.title.length > 5 && p.title.length < g.title.length) g.title = p.title;

    const st = storeMap[p.storeId] || { insideDhaka: 80, outsideDhaka: 130, freeDeliveryMin: 5000 };
    const delInside = (st.freeDeliveryMin && p.price >= st.freeDeliveryMin) ? 0 : (st.insideDhaka || 0);
    const delOutside = (st.freeDeliveryMin && p.price >= st.freeDeliveryMin) ? 0 : (st.outsideDhaka || 0);

    // Fake Discount detection
    const histPrices = (p.priceHistory || []).map(h => h.price).filter(x => x > 0);
    const minHistPrice = histPrices.length ? Math.min(...histPrices) : p.price;
    const avgHistPrice = histPrices.length ? Math.round(histPrices.reduce((a, b) => a + b, 0) / histPrices.length) : p.price;
    const claimedDiscountPct = (p.regularPrice && p.regularPrice > p.price)
      ? Math.round(((p.regularPrice - p.price) / p.regularPrice) * 100)
      : 0;
    const isFakeDiscount = claimedDiscountPct >= 10 && histPrices.length >= 2 && p.price >= avgHistPrice;
    const isAllTimeLow = histPrices.length >= 2 && p.price <= minHistPrice && p.price < avgHistPrice;

    g.listings.push({
      id: p.id,
      storeId: p.storeId,
      storeName: st.name || p.storeName,
      title: p.title,
      url: p.url,
      image: p.image,
      price: p.price,
      regularPrice: p.regularPrice,
      inStock: p.inStock,
      stockQuantity: p.stockQuantity,
      delInside,
      delOutside,
      finalInside: p.price + delInside,
      finalOutside: p.price + delOutside,
      claimedDiscountPct,
      isFakeDiscount,
      isAllTimeLow,
      lastUpdatedAt: p.lastUpdatedAt,
      lastSeenAt: p.lastSeenAt,
      priceHistory: p.priceHistory || []
    });
  }

  const groups = Array.from(groupMap.values()).map(g => {
    const inStockListings = g.listings.filter(l => l.inStock && l.price > 0);
    const sortedInside = [...(inStockListings.length ? inStockListings : g.listings)]
      .filter(l => l.price > 0)
      .sort((a, b) => a.finalInside - b.finalInside);
    const sortedOutside = [...(inStockListings.length ? inStockListings : g.listings)]
      .filter(l => l.price > 0)
      .sort((a, b) => a.finalOutside - b.finalOutside);

    return {
      ...g,
      storeCount: g.listings.length,
      inStockStoreCount: inStockListings.length,
      bestInside: sortedInside[0] || null,
      bestOutside: sortedOutside[0] || null,
      hasFakeDiscount: g.listings.some(l => l.isFakeDiscount),
      hasAllTimeLow: g.listings.some(l => l.isAllTimeLow)
    };
  });

  // Event summary counts
  const eventCounts = {
    STOCK_IN: db.events.filter(e => e.type === 'STOCK_IN').length,
    STOCK_OUT: db.events.filter(e => e.type === 'STOCK_OUT').length,
    PRICE_DROP: db.events.filter(e => e.type === 'PRICE_DROP').length,
    PRICE_UP: db.events.filter(e => e.type === 'PRICE_UP').length,
    NEW_PRODUCT: db.events.filter(e => e.type === 'NEW_PRODUCT').length
  };

  return {
    stores: storeStats,
    products: allProducts,
    groups,
    events: db.events.slice(0, 400),
    eventCounts,
    alerts: db.alerts,
    alertLogs: db.alertLogs,
    settings: db.settings,
    lastGlobalScanAt: db.lastGlobalScanAt,
    scanState
  };
}

// ==================== API ROUTES ====================

app.get('/api/data', (req, res) => {
  res.json(buildDashboardPayload());
});

app.get('/api/scan/status', (req, res) => {
  res.json(scanState);
});

app.post('/api/scan', (req, res) => {
  const { storeIds } = req.body || {};
  if (scanState.isScanning) {
    return res.json({ started: false, message: 'Scan already in progress', scanState });
  }
  // Run asynchronously so UI can poll live progress
  runScan(Array.isArray(storeIds) && storeIds.length ? storeIds : null).catch(console.error);
  res.json({ started: true, scanState });
});

// Image Proxy — guarantees REAL product photos from BD stores always load without hotlink/CORS blocks
app.get('/api/image', async (req, res) => {
  const imgUrl = req.query.url;
  if (!imgUrl || !/^https?:\/\//i.test(imgUrl)) {
    return res.status(400).send('Invalid URL');
  }
  try {
    const parsed = new URL(imgUrl);
    const upstream = await fetch(imgUrl, {
      headers: {
        'User-Agent': BROWSER_HEADERS['User-Agent'],
        'Referer': parsed.origin + '/',
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      }
    });
    if (!upstream.ok) return res.status(upstream.status).end();
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch {
    res.status(502).end();
  }
});

// Update store settings (including adding/enabling 4th store URL & delivery fees)
app.post('/api/stores', (req, res) => {
  const { stores } = req.body || {};
  if (!Array.isArray(stores)) return res.status(400).json({ error: 'stores array required' });
  db.stores = stores.map(s => {
    const existing = db.stores.find(x => x.id === s.id) || {};
    return {
      ...existing,
      id: s.id || `store_${Date.now()}`,
      name: String(s.name || 'Unnamed Store').trim(),
      url: String(s.url || '').trim().replace(/\/+$/, ''),
      insideDhaka: Number(s.insideDhaka) || 0,
      outsideDhaka: Number(s.outsideDhaka) || 0,
      freeDeliveryMin: Number(s.freeDeliveryMin) || 0,
      enabled: Boolean(s.enabled && s.url && s.url.startsWith('http'))
    };
  });
  saveDb();
  res.json({ ok: true, stores: db.stores });
});

// Alerts CRUD
app.post('/api/alerts', (req, res) => {
  const { canonicalKey, title, type, targetPrice } = req.body || {};
  if (!title || !type) return res.status(400).json({ error: 'title and type required' });
  const alert = {
    id: `alert_${Date.now()}`,
    canonicalKey: canonicalKey || '',
    title,
    type, // 'RESTOCK' or 'PRICE_DROP'
    targetPrice: targetPrice ? Number(targetPrice) : null,
    active: true,
    createdAt: new Date().toISOString()
  };
  db.alerts.unshift(alert);
  saveDb();
  res.json({ ok: true, alert });
});

app.delete('/api/alerts/:id', (req, res) => {
  db.alerts = db.alerts.filter(a => a.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

// Manual Merge Tool
app.post('/api/merge', (req, res) => {
  const { productIds, targetCanonicalKey } = req.body || {};
  if (!Array.isArray(productIds) || productIds.length < 2) {
    return res.status(400).json({ error: 'Select at least 2 products to merge' });
  }
  const target = targetCanonicalKey || `manual_${Date.now()}`;
  for (const pid of productIds) {
    db.manualMerges[pid] = target;
  }
  saveDb();
  res.json({ ok: true, targetCanonicalKey: target });
});

app.post('/api/unmerge', (req, res) => {
  const { productId } = req.body || {};
  if (productId && db.manualMerges[productId]) {
    delete db.manualMerges[productId];
    saveDb();
  }
  res.json({ ok: true });
});

// App Settings & Telegram Test
app.post('/api/settings', (req, res) => {
  db.settings = { ...db.settings, ...(req.body || {}) };
  saveDb();
  restartAutoScanner();
  res.json({ ok: true, settings: db.settings });
});

app.post('/api/telegram/test', async (req, res) => {
  const ok = await sendTelegramNotification('✅ <b>Perfume Monitor by Avash</b> connected! You will receive live Restock & Price Drop alerts here.');
  res.json({ ok });
});

// Auto-Scan Timer
let autoScanTimer = null;
function restartAutoScanner() {
  if (autoScanTimer) clearInterval(autoScanTimer);
  if (db.settings?.autoScanEnabled && Number(db.settings.autoScanMinutes) >= 5) {
    const ms = Number(db.settings.autoScanMinutes) * 60 * 1000;
    autoScanTimer = setInterval(() => {
      if (!scanState.isScanning) {
        console.log(`[Auto-Scan] Running scheduled scan at ${new Date().toLocaleTimeString()}...`);
        runScan().catch(console.error);
      }
    }, ms);
  }
}
restartAutoScanner();

const server = app.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log('');
  console.log('===============================================================');
  console.log('   PERFUME MONITOR BY AVASH — LIVE SERVER RUNNING');
  console.log(`   Open in Browser: ${url}`);
  console.log(`   Data saved in:   ${DB_PATH}`);
  console.log('   Keep this window open while using the app.');
  console.log('===============================================================');
  console.log('');
  if ((IS_PKG || process.env.AUTO_OPEN === '1') && process.env.NO_OPEN !== '1') {
    openBrowser(url);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    const url = `http://localhost:${PORT}`;
    console.log(`Perfume Monitor by Avash is already running! Opening ${url}...`);
    openBrowser(url);
    setTimeout(() => process.exit(0), 1500);
  } else {
    console.error('Server error:', err);
  }
});
