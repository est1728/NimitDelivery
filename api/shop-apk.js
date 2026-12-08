// Vercel Serverless Function — หน้า download.html: ร้านค้ากรอกเบอร์ก่อนจึงได้ลิงก์โหลดแอปร้าน
// ตรวจเบอร์ฝั่งเซิร์ฟเวอร์เทียบ shops.phone (ไม่ส่งลิงก์ให้เบราว์เซอร์จนกว่าเบอร์จะตรง) ไม่ใช่ความลับระดับสูง
// เป็นด่านกันลูกค้าทั่วไปโหลดเล่น (ตัวแอปร้านยังต้องกรอกเบอร์เข้าใช้เองอีกชั้น)
// ใช้ Environment Variables เดิม (FIREBASE_*) และ GITHUB_TOKEN (ไม่บังคับ — ช่วยเลี่ยงโควตา GitHub API ต่อ IP)
import admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

const REPO = 'est1728/NimitDelivery-releases';
const PREFIX = 'shop-build-';
const MAX_FAIL = 8;
const LOCK_MS = 15 * 60 * 1000;

function normPhone(s) {
  const d = String(s || '').replace(/\D/g, '');
  return d.length === 11 && d.startsWith('66') ? '0' + d.slice(2) : d;
}

let cache = { at: 0, v: null };
async function latestShopApk() {
  if (cache.v && Date.now() - cache.at < 60_000) return cache.v;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'nimit-delivery' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, { headers });
  if (!r.ok) throw new Error('github ' + r.status);
  const list = await r.json();
  let best = null;
  for (const rel of list) {
    if (!rel.tag_name || !rel.tag_name.startsWith(PREFIX)) continue;
    const n = parseInt(rel.tag_name.slice(PREFIX.length), 10);
    const a = (rel.assets || []).find(x => x.name.endsWith('.apk'));
    if (!a || !Number.isFinite(n)) continue;
    if (!best || n > best.build) best = { build: n, url: a.browser_download_url, size: a.size };
  }
  if (best) cache = { at: Date.now(), v: best };
  return best;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const p = normPhone(body.phone);
    if (p.length < 9 || p.length > 11) return res.status(400).json({ error: 'bad_request' });

    // กันไล่เดาเบอร์: นับครั้งที่ผิดต่อ IP (collection นี้ไม่มีกฎ = client เข้าไม่ได้ มีแต่ Admin SDK)
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'x').split(',')[0].trim().replace(/[^0-9a-fA-F:.]/g, '_');
    const ref = db.collection('authAttempts').doc('dl_' + ip);
    const att = (await ref.get()).data() || {};
    if (att.until && att.until > Date.now()) return res.status(429).json({ error: 'locked' });

    let found = false;
    for (const v of new Set([p, String(body.phone || '').trim()])) {
      if (!v) continue;
      const s = await db.collection('shops').where('phone', '==', v).limit(1).get();
      if (!s.empty) { found = true; break; }
    }
    if (!found) { // เบอร์ที่เก็บไว้อาจมีขีด/ช่องว่าง: ไล่เทียบแบบ normalize (จำนวนร้านน้อย)
      const all = await db.collection('shops').select('phone').get();
      found = all.docs.some(d => normPhone(d.get('phone')) === p);
    }
    if (!found) {
      const n = (att.count || 0) + 1;
      await ref.set({ count: n >= MAX_FAIL ? 0 : n, until: n >= MAX_FAIL ? Date.now() + LOCK_MS : 0, at: Date.now() });
      return res.status(404).json({ error: 'not_found' });
    }
    await ref.delete().catch(() => {});
    const apk = await latestShopApk();
    if (!apk) return res.status(503).json({ error: 'no_release' });
    return res.status(200).json({ ok: true, build: apk.build, url: apk.url, size: apk.size });
  } catch (e) {
    return res.status(500).json({ error: 'server' });
  }
}
