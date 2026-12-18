const { readFileSync, writeFileSync, existsSync } = require('fs');

try { process.loadEnvFile('.env'); } catch {}

const { CHAT_ID, BOT_API } = process.env;
const POLL_SECONDS = Number(process.env.POLL_SECONDS) || 0; // 0 = run once (GitHub Actions), >0 = keep polling
const DB_FILE = 'db.json';
const DB_MAX = 2000; // API only returns the latest 30, so old IDs are useless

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

const JUNK_TITLE = /\b(gezocht|gevraagd|wanted|zoek|ophalen .*bij u thuis|opkoper|inkoop|developer|diensten|reparatie|webdesign)\b/i;

// Only real giveaways: priceType FREE ("Gratis"), not "Bieden vanaf €0", wanted ads, paid placements or business sellers.
const isWanted = (l) =>
    l.priceInfo?.priceType === 'FREE' &&
    !JUNK_TITLE.test(l.title || '') &&
    (l.priorityProduct || 'NONE') === 'NONE' &&
    !l.sellerInformation?.showWebsiteUrl;

const loadDb = () => {
    if (!existsSync(DB_FILE)) return [];
    return JSON.parse(readFileSync(DB_FILE, 'utf8')).filter((id) => /^m\d+$/.test(id));
};
const saveDb = (ids) => writeFileSync(DB_FILE, JSON.stringify(ids.slice(-DB_MAX), null, 2) + '\n');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendTelegram(l) {
    const url = `https://www.marktplaats.nl${l.vipUrl}`;
    const where = [l.location?.cityName, l.location?.distanceMeters != null && `${(l.location.distanceMeters / 1000).toFixed(0)} km`]
        .filter(Boolean).join(', ');
    const text = `🆓 <b>${esc(l.title)}</b>\n📍 ${esc(where)}\n${url}`;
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

    const ids = loadDb();
    const seen = new Set(ids);
    const firstRun = ids.length === 0;

    // Oldest first, so Telegram shows them in posting order
    for (const l of listings.reverse()) {
        if (seen.has(l.itemId)) continue;
        if (!firstRun && isWanted(l)) {
            await sendTelegram(l); // throws -> not marked as seen -> retried next run
            console.log(`Sent ${l.itemId} ${l.title}`);
        }
        seen.add(l.itemId);
        ids.push(l.itemId);
    }
    saveDb(ids);
    if (firstRun) console.log(`Empty db: seeded ${ids.length} existing listings without sending`);
}

(async () => {
    if (!CHAT_ID || !BOT_API) {
        console.error('Missing CHAT_ID / BOT_API env vars');
        process.exit(1);
    }
    if (!POLL_SECONDS) return check();
    console.log(`Polling every ~${POLL_SECONDS}s`);
    for (;;) {
        try { await check(); } catch (e) { console.error(new Date().toISOString(), e.message); }
        // +-20% jitter so requests don't look robotic
        await new Promise((r) => setTimeout(r, POLL_SECONDS * 1000 * (0.8 + Math.random() * 0.4)));
    }
})().catch((e) => { console.error(e); process.exit(1); });
