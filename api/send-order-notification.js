// Vercel Serverless Function — ยิง push notification จริงผ่าน Firebase Cloud Messaging
// ใช้ Firebase Admin SDK กับ Environment Variables ที่ตั้งไว้แล้ว (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY)
// เรียกใช้จาก rider.html ทุกครั้งที่ไรเดอร์เปลี่ยนสถานะออเดอร์สำเร็จ (ส่ง token เดี่ยว)
// และจาก checkout.html/order-create.html ตอนมีออเดอร์ใหม่เข้า (ส่ง tokens หลายอันพร้อมกัน — แอดมิน+ไรเดอร์ทุกคน+ร้าน)

import { deliver } from './_push.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'ใช้ได้แค่ POST เท่านั้น' });
    return;
  }

  const { token, tokens, title, body, orderId, url, type, test, orderDocId } = req.body || {};
  // สำคัญมาก: กรองค่าว่างและ token ซ้ำออกก่อนส่ง (deliver() ทำให้) เพื่อกันเครื่องเดียวได้รับข้อความซ้ำ
  const rawTokenList = Array.isArray(tokens) ? tokens.filter(Boolean) : (token ? [token] : []);

  if (!rawTokenList.length || !title || !body) {
    res.status(400).json({ error: 'ข้อมูลไม่ครบ ต้องมี token หรือ tokens อย่างน้อย 1 อัน, title, body' });
    return;
  }

  const out = await deliver({ tokens: rawTokenList, title, body, orderId, url, type, test, orderDocId });
  res.status(200).json(out);
}
