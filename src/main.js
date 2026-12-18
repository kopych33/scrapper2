const { readFileSync, writeFileSync, existsSync } = require('fs');

try { process.loadEnvFile('.env'); } catch {}

const { CHAT_ID, BOT_API } = process.env;
const POLL_SECONDS = Number(process.env.POLL_SECONDS) || 0; // 0 = run once (GitHub Actions), >0 = keep polling
const MAX_MINUTES = Number(process.env.MAX_MINUTES) || Infinity; // stop polling after this (GitHub jobs die at 6h)
const DB_FILE = 'db.json';
const KEEP_DAYS = 7; // forget IDs that haven't shown up in the results for this long (ad is gone)

const API_URL = 'https://www.marktplaats.nl/lrp/api/search?' + new URLSearchParams({
    'attributeRanges[]': 'PriceCents:null:0',
    l1CategoryId: '322', // Computers en Software
    distanceMeters: '25000',
    postcode: '1362JJ',
    sortBy: 'SORT_INDEX', // newest first
    sortOrder: 'DECREASING',
    limit: '30',
    offset: '0',
    viewOptions: 'list-view',
});

// db.json = { itemId: lastSeenTimestamp }. Old format (plain array) is dropped: those ads are long gone.
const loadDb = () => {
    if (!existsSync(DB_FILE)) return null;
    const data = JSON.parse(readFileSync(DB_FILE, 'utf8'));
    return Array.isArray(data) ? null : data;
};
const saveDb = (db) => {
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    for (const id in db) if (db[id] < cutoff) delete db[id];
    writeFileSync(DB_FILE, JSON.stringify(db, null, 2) + '\n');
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendTelegram(l) {
    const url = `https://www.marktplaats.nl${l.vipUrl}`;
    const where = [l.location?.cityName, l.location?.distanceMeters != null && `${(l.location.distanceMeters / 1000).toFixed(0)} km`]
        .filter(Boolean).join(', ');
    const type = l.priceInfo?.priceType === 'FREE' ? 'Gratis' : 'Bieden';
    const text = `🆓 <b>${esc(l.title)}</b> (${type})\n📍 ${esc(where)}\n${url}`;
    const res = await fetch(`https://api.telegram.org/bot${BOT_API}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' }),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(`Telegram: ${json.description}`);
}

async function check() {
    const res = await fetch(API_URL, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Marktplaats HTTP ${res.status}`);
    const { listings = [] } = await res.json();

    const loaded = loadDb();
    const firstRun = !loaded;
    const db = loaded || {};
    const now = Date.now();

    // Oldest first, so Telegram shows them in posting order
    for (const l of listings.reverse()) {
        if (!(l.itemId in db) && !firstRun) {
            await sendTelegram(l); // throws -> not saved -> retried next run
            console.log(`Sent ${l.itemId} ${l.title}`);
        }
        db[l.itemId] = now;
        saveDb(db);
    }
    saveDb(db);
    if (firstRun) console.log(`New/old-format db: seeded ${listings.length} existing listings without sending`);
}

(async () => {
    if (!CHAT_ID || !BOT_API) {
        console.error('Missing CHAT_ID / BOT_API env vars');
        process.exit(1);
    }
    if (!POLL_SECONDS) return check();
    console.log(`Polling every ~${POLL_SECONDS}s`);
    const stopAt = Date.now() + MAX_MINUTES * 60e3;
    while (Date.now() < stopAt) {
        try { await check(); } catch (e) { console.error(new Date().toISOString(), e.message); }
        // +-20% jitter so requests don't look robotic
        await new Promise((r) => setTimeout(r, POLL_SECONDS * 1000 * (0.8 + Math.random() * 0.4)));
    }
})().catch((e) => { console.error(e); process.exit(1); });
