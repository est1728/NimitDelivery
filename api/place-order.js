// Vercel Serverless Function — สร้างออเดอร์ (ย้ายสูตรราคา/ค่าส่ง/คูปอง/แต้ม มาคิดฝั่งเซิร์ฟเวอร์)
// ลูกค้าส่งแค่ "เจตนา" (ร้าน เมนู จำนวน ตัวเลือก คูปองที่ใช้ แลกแต้ม ที่อยู่) ราคาทุกตัวคำนวณใหม่จาก Firestore
// เขียนออเดอร์+ตัดคูปอง+แต้มสะสม ใน transaction เดียว (กันใช้คูปองซ้ำพร้อมกัน)
import admin from 'firebase-admin';
import { priceOrders, checkZone, OrderError } from './_pricing.js';
import { notifyNewOrders } from './_push.js';
import { shopOpenNow } from './_shopopen.js';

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

const RL_MAX = 12, RL_WINDOW = 60_000;
async function rateLimit(ip) {
  const ref = db.collection('authAttempts').doc('po_' + String(ip).replace(/[^0-9a-fA-F:.]/g, '_'));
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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method' });
  try {
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'x';
    if (!(await rateLimit(ip))) return res.status(429).json({ ok: false, error: 'rate', message: 'สั่งถี่เกินไป รอสักครู่แล้วลองใหม่' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    // แอปเวอร์ชันเก่ากว่าที่ผู้พัฒนากำหนด (settings/app.minBuild) สั่งไม่ได้ (เว็บไม่ส่ง appBuild จึงไม่ถูกบังคับ)
    if (b.appBuild != null) {
      const as = await db.doc('settings/app').get();
      const min = Number(as.exists ? as.data().minBuild : 0) || 0;
      if (!(Number(b.appBuild) >= min)) throw new OrderError('update_required', 'กรุณาอัปเดตแอปเป็นเวอร์ชันล่าสุดก่อนสั่งซื้อ');
    }
    const a = b.address || {};
    const phone = normPhone(a.phone);
    if (phone.length < 9) throw new OrderError('bad_request', 'ไม่พบเบอร์ลูกค้า');
    const acct = normPhone(b.custPhone) || phone; // เบอร์บัญชีที่ล็อกอิน (ใช้กับคูปอง/บัตรสะสม) อาจต่างจากเบอร์ผู้รับ
    // หมุดชั่วคราว (ลูกค้าปักหมุดเฉพาะออเดอร์นี้) + ข้อความถึงไรเดอร์ — ต่อท้ายที่อยู่ในออเดอร์ให้ไรเดอร์/แอดมินเห็นทุกหน้า และไม่ไปทับพิกัดที่บันทึกไว้ในโปรไฟล์
    const tempPin = b.tempPin === true;
    const riderNote = String(b.riderNote || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const addr = { name: String(a.name || '').slice(0, 100), phone, address: String(a.address || '').slice(0, 500), lat: a.lat ?? null, lng: a.lng ?? null };
    if (!Array.isArray(b.shops) || b.shops.length > 10) throw new OrderError('bad_request', 'ตะกร้าไม่ถูกต้อง');

    // โหลดข้อมูลจริงทั้งหมดจาก Firestore
    const ids = [...new Set(b.shops.map(s => String(s.shopId || '')))].filter(Boolean);
    const [setSnap, zoneSnap, ...shopSnaps] = await Promise.all([
      db.doc('settings/pricing').get(), db.collection('franchiseZones').get(),
      ...ids.map(id => db.doc('shops/' + id).get()),
    ]);
    const settings = setSnap.exists ? setSnap.data() : {};
    const shops = {};
    await Promise.all(shopSnaps.map(async (s, i) => {
      if (!s.exists) return;
      const menuSnap = await db.collection('shops/' + ids[i] + '/menus').get();
      const menus = {}; menuSnap.forEach(d => { menus[d.id] = { id: d.id, ...d.data() }; });
      shops[ids[i]] = { meta: s.data(), menus };
    }));

    // ร้านปิดอยู่ = สั่งไม่ได้ แม้หน้าเว็บ/แอปของลูกค้าจะยังแสดงร้านอยู่ (หน้าค้าง) ใช้ค่าสดจากฐานข้อมูลเสมอ
    for (const id of ids) {
      const sh = shops[id];
      if (sh && !shopOpenNow(sh.meta)) throw new OrderError('shop_closed', 'ร้าน ' + (sh.meta.name || '') + ' ปิดอยู่ในขณะนี้ ไม่สามารถสั่งได้');
    }

    // โซนบริการ (บล็อกเฉพาะเมื่อเช็คแล้วอยู่นอกทุกเขตจริงๆ เหมือนเดิม)
    const zones = []; zoneSnap.forEach(d => zones.push({ id: d.id, ...d.data() }));
    const lat = Number(a.lat), lng = Number(a.lng);
    let zoneFid = null;
    if (isFinite(lat) && isFinite(lng) && a.lat != null && a.lng != null) {
      const z = checkZone(zones, lat, lng);
      if (z && !z.inside) throw new OrderError('out_of_zone', 'ที่อยู่นี้อยู่นอกพื้นที่ให้บริการ');
      if (z && z.inside) zoneFid = z.franchiseId || null;
    }

    // คูปอง + แต้มสะสม (อ่านเพื่อคิดราคา; ตอนเขียนจริงอ่านซ้ำใน transaction)
    let coupon = null, claimRef = null;
    if (b.couponClaimId) {
      claimRef = db.doc('claimedCoupons/' + String(b.couponClaimId));
      const cs = await claimRef.get();
      if (cs.exists && cs.data().used === false && normPhone(cs.data().phone) === acct) {
        const cp = await db.doc('coupons/' + cs.data().couponId).get();
        if (cp.exists) coupon = { claimId: cs.id, ...cp.data(), id: cp.id };
      }
    }
    const loyalty = {};
    await Promise.all(ids.map(async id => {
      if (!shops[id]?.meta.loyaltyEnabled) return;
      const c = await db.doc('loyaltyCards/' + id + '_' + acct).get();
      loyalty[id] = c.exists ? (c.data().points || 0) : 0;
    }));

    const redeem = b.redeem && b.redeem.shopId ? { shopId: String(b.redeem.shopId), existingIdx: Number.isInteger(b.redeem.existingIdx) ? b.redeem.existingIdx : null, newItem: b.redeem.newItem && b.redeem.newItem.name ? { name: String(b.redeem.newItem.name) } : null } : null;

    let promo = null;
    try { const ps = await db.doc('settings/promo').get(); if (ps.exists) promo = ps.data(); } catch (e) {}
    const { orders, couponApplied } = priceOrders({ settings, shops, addr, coupon, now: Date.now(), loyalty, redeem, promo }, { shops: b.shops });

    // เขียนทั้งหมดใน transaction เดียว
    const groupId = genGroupId();
    const out = await db.runTransaction(async (t) => {
      if (couponApplied) {
        const cs = await t.get(claimRef);
        if (!cs.exists || cs.data().used !== false) throw new OrderError('coupon_used', 'คูปองนี้ถูกใช้ไปแล้ว');
      }
      const cards = {};
      for (const o of orders) if (o.meta.loyaltyEnabled) cards[o.shopId] = await t.get(db.doc('loyaltyCards/' + o.shopId + '_' + acct));
      const docs = [];
      for (const o of orders) {
        const orderId = genOrderId();
        const ref = db.collection('orders').doc();
        const payload = JSON.parse(JSON.stringify({
          orderId, groupId, shopId: o.shopId, shopName: o.meta.name || o.meta.shopName || '', shopType: o.meta.shopType || 'normal',
          shopPhone: o.meta.phone || '', shopAddress: o.meta.address || '', shopLat: o.meta.lat || null, shopLng: o.meta.lng || null,
          customer: { name: addr.name, phone, address: addr.address + (tempPin ? ' (ส่งตามหมุดที่ลูกค้าปักไว้บนแผนที่)' : '') + (riderNote ? ' | ถึงไรเดอร์: ' + riderNote : ''), lat: isFinite(lat) ? lat : null, lng: isFinite(lng) ? lng : null },
          items: o.items, subtotal: o.subtotal, baseCost: o.baseCost, deliveryFee: o.deliveryFee, grandTotal: o.grandTotal,
          totalDiff: o.totalDiff, walletCut: o.walletCut, riderEarn: o.riderEarn,
          ...(o.loyaltyRedeemed ? { loyaltyRedeemed: true, loyaltyDiscount: o.loyaltyDiscount } : {}),
          ...(o.couponDiscount ? { couponId: couponApplied.id, couponTitle: couponApplied.title, couponDiscount: o.couponDiscount,
            couponType: couponApplied.type || '', couponValue: couponApplied.value || 0, couponFood: o.couponFood, couponDelivery: o.couponDelivery,
            couponScope: couponApplied.shopId ? 'shop' : 'all', couponInDiff: true } : {}),
          ...(o.promoDiscount ? { promoDiscount: o.promoDiscount, promoTitle: String(promo.title || 'โปรโมชัน').slice(0, 60) } : {}),
          ...(riderNote ? { riderNote } : {}), ...(tempPin ? { tempPin: true } : {}),
          paymentMethod: 'cash', status: 'pending', franchiseId: zoneFid,
        }));
        t.set(ref, { ...payload, createdAt: FV.serverTimestamp() });
        docs.push({ docId: ref.id, orderId, shopId: o.shopId, shopName: payload.shopName });
        if (o.meta.loyaltyEnabled) {
          const cref = db.doc('loyaltyCards/' + o.shopId + '_' + acct), cur = cards[o.shopId];
          if (o.loyaltyRedeemed) t.update(cref, { points: Math.max(0, (cur.exists ? cur.data().points || 0 : 0) - (o.meta.loyaltyTarget || 10)), updatedAt: FV.serverTimestamp() });
          else if (cur.exists) t.update(cref, { points: FV.increment(1), updatedAt: FV.serverTimestamp() });
          else t.set(cref, { shopId: o.shopId, shopName: payload.shopName, customerPhone: acct, customerName: addr.name, points: 1, updatedAt: FV.serverTimestamp() });
        }
      }
      if (couponApplied) t.update(claimRef, { used: true, usedAt: FV.serverTimestamp() });
      if (tempPin) t.set(db.doc('customers/' + phone), { name: addr.name, phone, updatedAt: FV.serverTimestamp() }, { merge: true });
      else t.set(db.doc('customers/' + phone), { ...addr, lat: isFinite(lat) ? lat : null, lng: isFinite(lng) ? lng : null, ...(zoneFid ? { franchiseId: zoneFid } : {}), updatedAt: FV.serverTimestamp() }, { merge: true });
      return docs;
    });
    // ส่งแจ้งเตือนออเดอร์ใหม่จากเซิร์ฟเวอร์ทันทีที่ออเดอร์ถูกเขียน (ไม่ต้องรอให้หน้าเว็บส่งต่ออีกรอบ) รอไม่เกิน 3 วินาที
    await Promise.race([notifyNewOrders(db, out), new Promise((r) => setTimeout(r, 3000))]);
    return res.status(200).json({ ok: true, groupId, orders: out });
  } catch (e) {
    if (e instanceof OrderError) return res.status(400).json({ ok: false, error: e.code, message: e.message });
    console.error('place-order', e);
    return res.status(500).json({ ok: false, error: 'server', message: 'ระบบขัดข้อง ลองใหม่อีกครั้ง' });
  }
}
