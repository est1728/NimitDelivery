// Vercel Serverless Function — สร้างออเดอร์ "ฝากซื้อ" (ระบบในตัว ไม่ต้องสร้างร้านฝากซื้อต่อเขต)
// ลูกค้าส่งแค่: ที่อยู่ + รายชื่อร้าน (เลือกจากรายการของเขต หรือพิมพ์เอง) + รายการที่ฝากซื้อ
// ราคา "ล็อกตามเรทผู้พัฒนา" (settings/proxy) คิดที่เซิร์ฟเวอร์เท่านั้น: baseFee + (จำนวนร้าน-1) x extraStoreFee
// แอดมินปรับราคาต่อออเดอร์ได้ทีหลังที่หน้าออเดอร์ (เก็บเรทเริ่มต้นไว้ใน baseRate เพื่อตรวจย้อนหลัง)
import admin from 'firebase-admin';
import { checkZone, distanceKm, OrderError } from './_pricing.js';
import { notifyNewOrders } from './_push.js';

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
const FV = admin.firestore.FieldValue;

const RL_MAX = 8, RL_WINDOW = 60_000;
async function rateLimit(ip) {
  const ref = db.collection('authAttempts').doc('pp_' + String(ip).replace(/[^0-9a-fA-F:.]/g, '_'));
  return db.runTransaction(async (t) => {
    const s = await t.get(ref); const now = Date.now(); let d = s.exists ? s.data() : {};
    if (!d.start || now - d.start > RL_WINDOW) d = { start: now, count: 0 };
    d.count++; t.set(ref, d);
    return d.count <= RL_MAX;
  });
}
const normPhone = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('66') ? '0' + d.slice(2) : d; };
const genOrderId = () => 'NM-' + String(Math.floor(1000 + Math.random() * 9000));
const genGroupId = () => 'GRP-' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
const txt = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// ข้อความหลายบรรทัด (รายการที่ฝากซื้อของแต่ละร้าน) เก็บการขึ้นบรรทัดไว้
const txtML = (s, n) => String(s ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const int = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// เรทเริ่มต้น (ใช้เมื่อผู้พัฒนายังไม่ได้ตั้ง settings/proxy)
export const PROXY_DEFAULTS = { enabled: true, baseFee: 30, extraStoreFee: 20, maxStores: 3, allowCustom: true,
  sendEnabled: true, sendBaseFee: 30, sendFreeKm: 3, sendPerKm: 8, sendMidFee: 10, sendBigFee: 30, sendMaxKm: 15 };
export function proxyRate(s) {
  const d = s || {};
  return {
    enabled: d.enabled !== false,
    baseFee: Math.max(0, Math.round(Number(d.baseFee ?? PROXY_DEFAULTS.baseFee)) || 0),
    extraStoreFee: Math.max(0, Math.round(Number(d.extraStoreFee ?? PROXY_DEFAULTS.extraStoreFee)) || 0),
    maxStores: int(d.maxStores, PROXY_DEFAULTS.maxStores, 1, 10),
    allowCustom: d.allowCustom !== false,
    sendEnabled: d.sendEnabled !== false,
    sendBaseFee: Math.max(0, Math.round(Number(d.sendBaseFee ?? PROXY_DEFAULTS.sendBaseFee)) || 0),
    sendFreeKm: Math.max(0, Number(d.sendFreeKm ?? PROXY_DEFAULTS.sendFreeKm) || 0),
    sendPerKm: Math.max(0, Math.round(Number(d.sendPerKm ?? PROXY_DEFAULTS.sendPerKm)) || 0),
    sendMidFee: Math.max(0, Math.round(Number(d.sendMidFee ?? PROXY_DEFAULTS.sendMidFee)) || 0),
    sendBigFee: Math.max(0, Math.round(Number(d.sendBigFee ?? PROXY_DEFAULTS.sendBigFee)) || 0),
    sendMaxKm: Math.max(1, Number(d.sendMaxKm ?? PROXY_DEFAULTS.sendMaxKm) || PROXY_DEFAULTS.sendMaxKm),
  };
}
// ฝากส่ง: ค่าเริ่มต้น + (กม.ที่เกินระยะฟรี ปัดขึ้น) x ต่อกม. + ค่าขนาดพัสดุ (s=0, m, l)
export const SIZES = ['s', 'm', 'l'];
export function sendFee(rate, km, size) {
  const extraKm = Math.ceil(Math.max(0, km - rate.sendFreeKm));
  const sz = size === 'l' ? rate.sendBigFee : size === 'm' ? rate.sendMidFee : 0;
  return rate.sendBaseFee + extraKm * rate.sendPerKm + sz;
}
export const proxyFee = (rate, nStores) => rate.baseFee + Math.max(0, nStores - 1) * rate.extraStoreFee;

async function handleSend({ b, phone, rate, pricing, zoneSnap, res }) {
  if (!rate.sendEnabled) throw new OrderError('proxy_off', 'ขณะนี้ปิดรับบริการฝากส่งชั่วคราว');
  const pt = (x, label) => {
    const o = x || {}, lat = Number(o.lat), lng = Number(o.lng);
    if (o.lat == null || o.lng == null || !isFinite(lat) || !isFinite(lng)) throw new OrderError('no_zone', 'กรุณาเลือกที่อยู่' + label + 'ที่ปักหมุดไว้แล้ว');
    return { name: txt(o.name, 100), phone: normPhone(o.phone), address: String(o.address || '').slice(0, 500), lat, lng };
  };
  const from = pt(b.pickup, 'จุดรับของ'), to = pt(b.dropoff, 'จุดส่งถึง');
  if (from.phone.length < 9 || to.phone.length < 9) throw new OrderError('bad_request', 'ต้องมีเบอร์ติดต่อทั้งผู้ส่งและผู้รับ');
  const zones = []; zoneSnap.forEach(d => zones.push({ id: d.id, ...d.data() }));
  const zf = checkZone(zones, from.lat, from.lng), zt = checkZone(zones, to.lat, to.lng);
  if ((zf && !zf.inside) || (zt && !zt.inside)) throw new OrderError('out_of_zone', 'จุดรับหรือจุดส่งอยู่นอกพื้นที่ให้บริการ');
  const zoneFid = zf && zf.inside ? (zf.franchiseId || null) : null;
  if (!zoneFid) throw new OrderError('no_zone', 'ไม่พบเขตบริการของจุดรับของ');
  const zc = (await db.doc('proxyZones/' + zoneFid).get()).data() || {};
  if (zc.enabled === false || zc.sendEnabled === false) throw new OrderError('proxy_zone_off', 'เขตของคุณปิดรับบริการฝากส่งชั่วคราว');

  const km = distanceKm(from.lat, from.lng, to.lat, to.lng);
  if (km > rate.sendMaxKm) throw new OrderError('too_far', 'ระยะส่งไกลเกินไป (ส่งได้ไม่เกิน ' + rate.sendMaxKm + ' กม.)');
  const size = SIZES.includes(b.size) ? b.size : 's';
  const kind = ['doc', 'food', 'parcel', 'other'].includes(b.kind) ? b.kind : 'parcel';
  const KIND = { doc: 'เอกสาร', food: 'อาหาร/ของสด', parcel: 'พัสดุ/สิ่งของ', other: 'อื่นๆ' }[kind];
  const desc = txt(b.desc, 200);
  if (!desc) throw new OrderError('bad_request', 'กรุณาบอกว่าส่งอะไร');
  const fee = sendFee(rate, km, size);
  const walletPercent = pricing.walletPercent ?? 30, riderPercent = pricing.riderPercent ?? 70;
  const walletCut = Math.round(fee * walletPercent / 100), riderEarn = Math.round(fee * riderPercent / 100);
  const SZ = { s: 'เล็ก (ถือได้มือเดียว)', m: 'กลาง (กล่องรองเท้า)', l: 'ใหญ่ (ต้องใช้สองมือ)' }[size];

  // รูปแบบข้อมูลให้เข้ากับหน้าไรเดอร์/แอดมินเดิม: ร้าน = จุดรับของ, ลูกค้า = จุดส่งถึง (เบอร์บัญชีผู้สั่งใช้ติดตามออเดอร์)
  const groupId = genGroupId(), orderId = genOrderId();
  const ref = db.collection('orders').doc();
  const payload = JSON.parse(JSON.stringify({
    orderId, groupId, shopId: 'proxy_' + zoneFid, shopName: 'ฝากส่ง: ' + (from.name || 'ผู้ส่ง') + ' ไป ' + (to.name || 'ผู้รับ'), shopType: 'proxy', isProxyService: true, proxyMode: 'send',
    shopPhone: from.phone, shopAddress: from.address, shopLat: from.lat, shopLng: from.lng,
    sender: { name: from.name, phone: from.phone }, recipient: { name: to.name, phone: to.phone },
    sendInfo: { kind, size, km: Math.round(km * 10) / 10, desc },
    proxyNote: txt(b.note, 300),
    customer: { name: to.name, phone, address: to.address, lat: to.lat, lng: to.lng },
    items: [
      { name: 'ส่ง: ' + desc, qty: 1, price: 0, note: KIND + ' · ขนาด' + SZ, options: [] },
      { name: 'ผู้ส่ง: ' + (from.name || '-') + ' โทร ' + from.phone, qty: 1, price: 0, note: '', options: [] },
      { name: 'ผู้รับ: ' + (to.name || '-') + ' โทร ' + to.phone, qty: 1, price: 0, note: '', options: [] },
    ],
    subtotal: fee, baseCost: 0, deliveryFee: 0, grandTotal: fee, totalDiff: fee, walletCut, riderEarn,
    baseRate: { mode: 'send', baseFee: rate.sendBaseFee, freeKm: rate.sendFreeKm, perKm: rate.sendPerKm, km: Math.round(km * 10) / 10, size, fee },
    paymentMethod: 'cash', status: 'pending', franchiseId: zoneFid,
  }));
  await db.runTransaction(async (t) => { t.set(ref, { ...payload, createdAt: FV.serverTimestamp() }); });
  const out = [{ docId: ref.id, orderId, shopId: payload.shopId, shopName: payload.shopName }];
  await Promise.race([notifyNewOrders(db, out), new Promise((r) => setTimeout(r, 3000))]);
  return res.status(200).json({ ok: true, groupId, fee, orders: out });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method' });
  try {
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'x';
    if (!(await rateLimit(ip))) return res.status(429).json({ ok: false, error: 'rate', message: 'สั่งถี่เกินไป รอสักครู่แล้วลองใหม่' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const mode = b.mode === 'send' ? 'send' : 'buy';
    const a = (mode === 'send' ? b.pickup : b.address) || {};
    const phone = normPhone(mode === 'send' ? (b.custPhone || a.phone) : a.phone);
    if (phone.length < 9) throw new OrderError('bad_request', 'ไม่พบเบอร์ลูกค้า');
    const addr = { name: txt(a.name, 100), phone, address: String(a.address || '').slice(0, 500) };
    const lat = Number(a.lat), lng = Number(a.lng);
    const hasPin = a.lat != null && a.lng != null && isFinite(lat) && isFinite(lng);

    const [rateSnap, priceSnap, zoneSnap] = await Promise.all([
      db.doc('settings/proxy').get(), db.doc('settings/pricing').get(), db.collection('franchiseZones').get(),
    ]);
    const rate = proxyRate(rateSnap.exists ? rateSnap.data() : null);
    if (!rate.enabled) throw new OrderError('proxy_off', 'ขณะนี้ปิดรับบริการฝากซื้อชั่วคราว');
    const pricing = priceSnap.exists ? priceSnap.data() : {};

    if (mode === 'send') return await handleSend({ b, a, phone, rate, pricing, zoneSnap, res });

    // โซนบริการ
    const zones = []; zoneSnap.forEach(d => zones.push({ id: d.id, ...d.data() }));
    let zoneFid = null;
    if (hasPin) {
      const z = checkZone(zones, lat, lng);
      if (z && !z.inside) throw new OrderError('out_of_zone', 'ที่อยู่นี้อยู่นอกพื้นที่ให้บริการ');
      if (z && z.inside) zoneFid = z.franchiseId || null;
    }
    if (!zoneFid) throw new OrderError('no_zone', 'กรุณาปักหมุดที่อยู่ให้ชัดเจนก่อนสั่งฝากซื้อ');

    // ค่าตั้งของเขต: เปิดรับ/ปิดรับ + รายชื่อร้านที่แอดมินเขตตั้งไว้
    const zcSnap = await db.doc('proxyZones/' + zoneFid).get();
    const zc = zcSnap.exists ? zcSnap.data() : {};
    if (zc.enabled === false) throw new OrderError('proxy_zone_off', 'เขตของคุณปิดรับบริการฝากซื้อชั่วคราว');
    const preset = new Map((Array.isArray(zc.stores) ? zc.stores : []).filter(s => s && s.id && s.name).map(s => [String(s.id), txt(s.name, 80)]));

    // ร้านที่เลือก: ตรวจกับรายชื่อจริงของเขต ไม่เชื่อชื่อที่ส่งมา
    const stores = []; const seen = new Set();
    for (const s of (Array.isArray(b.stores) ? b.stores : [])) {
      let name, custom = false;
      if (s && s.id && preset.has(String(s.id))) name = preset.get(String(s.id));
      else if (rate.allowCustom && s && s.custom) { name = txt(s.name, 80); custom = true; }
      else throw new OrderError('bad_store', 'ร้านที่เลือกไม่อยู่ในรายการของเขตนี้');
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue; seen.add(key);
      stores.push({ name, custom, ...(custom ? {} : { id: String(s.id) }) });
    }
    if (!stores.length) throw new OrderError('bad_request', 'กรุณาเลือกหรือพิมพ์ชื่อร้านอย่างน้อย 1 ร้าน');
    if (stores.length > rate.maxStores) throw new OrderError('bad_request', 'เลือกได้ไม่เกิน ' + rate.maxStores + ' ร้านต่อครั้ง');

    // รายการที่ฝากซื้อ: 1 ร้าน = 1 ช่องข้อความอิสระ (ทุกร้านที่เลือกต้องมีรายการ เพราะคิดค่าบริการต่อร้าน)
    const lines = [];
    const given = Array.isArray(b.items) ? b.items : [];
    for (let i = 0; i < stores.length; i++) {
      const it = given.find(x => int(x?.store, -1, -1, 99) === i);
      const name = txtML(it?.name, 600);
      if (!name) throw new OrderError('bad_request', 'กรุณาเขียนรายการที่ฝากซื้อของร้าน ' + stores[i].name);
      lines.push({ name, qty: 1, price: 0, note: '', store: stores[i].name, options: [] });
    }

    // ราคา: ล็อกตามเรทผู้พัฒนา (ไม่รับราคาจากลูกค้า)
    const fee = proxyFee(rate, stores.length);
    const walletPercent = pricing.walletPercent ?? 30, riderPercent = pricing.riderPercent ?? 70;
    const walletCut = Math.round(fee * walletPercent / 100), riderEarn = Math.round(fee * riderPercent / 100);

    const groupId = genGroupId(), orderId = genOrderId();
    const names = stores.map(s => s.name);
    const ref = db.collection('orders').doc();
    const payload = JSON.parse(JSON.stringify({
      orderId, groupId, shopId: 'proxy_' + zoneFid, shopName: 'ฝากซื้อ: ' + names.join(', ').slice(0, 120), shopType: 'proxy', isProxyService: true,
      shopPhone: '', shopAddress: '', shopLat: null, shopLng: null,
      stores, proxyNote: txt(b.note, 300), proxyIfOut: ['wait', 'skip', 'call'].includes(b.ifOut) ? b.ifOut : 'call', proxyBudget: int(b.budget, 0, 0, 100000),
      customer: { name: addr.name, phone, address: addr.address, lat: hasPin ? lat : null, lng: hasPin ? lng : null },
      items: lines, subtotal: fee, baseCost: 0, deliveryFee: 0, grandTotal: fee, totalDiff: fee, walletCut, riderEarn,
      baseRate: { baseFee: rate.baseFee, extraStoreFee: rate.extraStoreFee, stores: stores.length, fee },
      paymentMethod: 'cash', status: 'pending', franchiseId: zoneFid,
    }));
    await db.runTransaction(async (t) => {
      t.set(ref, { ...payload, createdAt: FV.serverTimestamp() });
      t.set(db.doc('customers/' + phone), { ...addr, lat: hasPin ? lat : null, lng: hasPin ? lng : null, franchiseId: zoneFid, updatedAt: FV.serverTimestamp() }, { merge: true });
    });
    const out = [{ docId: ref.id, orderId, shopId: payload.shopId, shopName: payload.shopName }];
    await Promise.race([notifyNewOrders(db, out), new Promise((r) => setTimeout(r, 3000))]);
    return res.status(200).json({ ok: true, groupId, fee, orders: out });
  } catch (e) {
    if (e instanceof OrderError) return res.status(400).json({ ok: false, error: e.code, message: e.message });
    console.error('place-proxy-order', e);
    return res.status(500).json({ ok: false, error: 'server', message: 'ระบบขัดข้อง ลองใหม่อีกครั้ง' });
  }
}
