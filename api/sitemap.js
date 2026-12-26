// GET /sitemap.xml  (vercel.json rewrite → /api/sitemap) รายชื่อหน้าร้านทั้งหมดที่ให้ Google เห็น

import admin from 'firebase-admin';
import { isIndexable, shopUrl, renderSitemap } from './_seo.js';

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

export default async function handler(req, res) {
  try {
    const snap = await db.collection('shops').get();
    const rows = [];
    snap.forEach((d) => {
      const s = d.data() || {};
      if (!isIndexable(s)) return;
      const t = s.updatedAt && s.updatedAt.toDate ? s.updatedAt.toDate() : null;
      rows.push({ loc: shopUrl(s, d.id), lastmod: t ? t.toISOString().slice(0, 10) : '' });
    });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).send(renderSitemap(rows));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).send('error');
  }
}
