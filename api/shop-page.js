// หน้าร้านสำหรับ Google: GET /shop/<slug>  (vercel.json rewrite → /api/shop-page?slug=<slug>)
// สร้าง HTML ฝั่งเซิร์ฟเวอร์ ให้บอตอ่านชื่อ/แคปชั่น/เมนู/รีวิวได้ทันทีโดยไม่ต้องรัน JavaScript
// อ่านอย่างเดียว ไม่แก้ข้อมูลใดๆ

import admin from 'firebase-admin';
import { isIndexable, renderShopHtml, esc } from './_seo.js';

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

const notFound = (res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Cache-Control', 'public, s-maxage=300');
  return res.status(404).send('<!doctype html><meta charset="utf-8"><title>ไม่พบร้านนี้</title><p>ไม่พบร้านนี้ <a href="/shops.html">ดูร้านทั้งหมด</a></p>');
};

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  let slug = String((req.query && req.query.slug) || '');
  try { slug = decodeURIComponent(slug); } catch (e) { /* ใช้ค่าเดิม */ }
  slug = slug.trim();
  if (!slug || slug.length > 100 || slug.includes('/')) return notFound(res);
  try {
    let id = '', shop = null;
    const q = await db.collection('shops').where('slug', '==', slug).limit(1).get();
    if (!q.empty) { id = q.docs[0].id; shop = q.docs[0].data(); }
    else {
      const d = await db.doc('shops/' + slug).get();
      if (d.exists) { id = d.id; shop = d.data(); }
    }
    if (!shop || !isIndexable(shop)) return notFound(res);

    const [mSnap, rSnap] = await Promise.all([
      db.collection('shops').doc(id).collection('menus').get(),
      db.collection('reviews').where('shopId', '==', id).get(),
    ]);
    const menus = [];
    mSnap.forEach((d) => { const m = d.data() || {}; menus.push({ name: m.name, price: m.price, available: m.available, order: Number(m.order) || 0 }); });
    menus.sort((a, b) => a.order - b.order);
    const reviews = [];
    rSnap.forEach((d) => {
      const r = d.data() || {};
      const rating = Math.round(Number(r.shopRating) || 0);
      if (rating < 1 || rating > 5) return;
      const t = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
      reviews.push({ rating, comment: String(r.shopComment || '').trim(), ts: t ? t.getTime() : 0, date: t ? t.toISOString().slice(0, 10) : '' });
    });
    reviews.sort((a, b) => b.ts - a.ts);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=86400');
    return res.status(200).send(renderShopHtml({ shop, id, menus, reviews }));
  } catch (e) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).send('<!doctype html><meta charset="utf-8"><title>ผิดพลาด</title><p>' + esc('โหลดหน้าร้านไม่สำเร็จ ลองใหม่อีกครั้ง') + '</p>');
  }
}
