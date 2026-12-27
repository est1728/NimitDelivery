// ขอตำแหน่งลูกค้าผ่านลิงก์ SMS (ออเดอร์ที่ลูกค้าโทรสั่ง ไม่รู้ว่าอยู่ตรงไหน)
//   POST { action:'create', orderId }                 แอดมินสร้างลิงก์ (orderId = รหัสเอกสารออเดอร์) → { url }
//   POST { action:'info',   token }                   หน้าลูกค้าเช็กว่าลิงก์ยังใช้ได้ไหม
//   POST { action:'submit', token, lat, lng, accuracy } ลูกค้ากดอนุญาตแล้วส่งพิกัด → เขียนลงออเดอร์
// เก็บโทเคนที่ locRequests/{token} ผ่าน Admin SDK เท่านั้น (ไม่ต้องแก้กฎ Firestore)
// ส่งพิกัดเขียนที่ orders/{id}.customer.lat/lng (ไรเดอร์นำทางจากฟิลด์นี้) + customerLoc (ความแม่นยำ/เวลา)

import admin from 'firebase-admin';
import crypto from 'node:crypto';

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
const SITE = (process.env.SITE_URL || 'https://nimitdelivery.vercel.app').replace(/\/+$/, '');
const TTL_MS = 6 * 3600 * 1000;       // ลิงก์ใช้ได้ 6 ชั่วโมง
const MAX_SUBMITS = 5;                // ลูกค้ากดส่งซ้ำได้ไม่เกิน 5 ครั้งต่อลิงก์
const MAX_CREATE_PER_HOUR = 10;       // สร้างลิงก์ต่อออเดอร์ไม่เกิน 10 ลิงก์ต่อชั่วโมง
const DONE = new Set(['delivered', 'cancelled', 'completed', 'done']);

const bad = (res, code, error) => res.status(code).json({ ok: false, error });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return bad(res, 405, 'method');
  const b = req.body || {};
  try {
    if (b.action === 'create') {
      const orderId = String(b.orderId || '');
      if (!/^[A-Za-z0-9]{10,40}$/.test(orderId)) return bad(res, 400, 'bad_order');
      const o = await db.doc('orders/' + orderId).get();
      if (!o.exists) return bad(res, 404, 'order_not_found');
      if (DONE.has(String((o.data() || {}).status || ''))) return bad(res, 409, 'order_finished');
      const now = Date.now();
      const recent = await db.collection('locRequests').where('orderId', '==', orderId).get();
      let n = 0;
      recent.forEach((d) => { if (now - (d.data().createdMs || 0) < 3600 * 1000) n++; });
      if (n >= MAX_CREATE_PER_HOUR) return bad(res, 429, 'too_many');
      const token = crypto.randomBytes(8).toString('hex'); // 16 ตัวอักษร
      await db.doc('locRequests/' + token).set({ orderId, createdMs: now, expiresMs: now + TTL_MS, submits: 0 });
      return res.status(200).json({ ok: true, token, url: SITE + '/l/' + token, expiresMs: now + TTL_MS });
    }

    const token = String(b.token || '');
    if (!/^[a-f0-9]{16}$/.test(token)) return bad(res, 400, 'bad_token');
    const ref = db.doc('locRequests/' + token);
    const snap = await ref.get();
    if (!snap.exists) return bad(res, 404, 'not_found');
    const r = snap.data() || {};
    if (Date.now() > Number(r.expiresMs || 0)) return bad(res, 410, 'expired');

    if (b.action === 'info') return res.status(200).json({ ok: true, valid: true });

    if (b.action === 'submit') {
      const lat = Number(b.lat), lng = Number(b.lng), acc = Number(b.accuracy);
      if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) return bad(res, 400, 'bad_coords');
      if ((r.submits || 0) >= MAX_SUBMITS) return bad(res, 429, 'too_many_submits');
      const orderRef = db.doc('orders/' + r.orderId);
      const o = await orderRef.get();
      if (!o.exists) return bad(res, 404, 'order_not_found');
      const cur = (o.data() || {}).customer || {};
      const loc = {
        lat, lng, acc: isFinite(acc) ? Math.round(acc) : null, via: 'sms',
        at: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (isFinite(Number(cur.lat)) && isFinite(Number(cur.lng)) && cur.lat != null && cur.lng != null) { loc.prevLat = Number(cur.lat); loc.prevLng = Number(cur.lng); }
      await orderRef.update({ 'customer.lat': lat, 'customer.lng': lng, customerLoc: loc });
      await ref.update({ submits: (r.submits || 0) + 1, lastSubmitMs: Date.now() });
      return res.status(200).json({ ok: true });
    }
    return bad(res, 400, 'bad_action');
  } catch (e) {
    return bad(res, 500, 'server');
  }
}
