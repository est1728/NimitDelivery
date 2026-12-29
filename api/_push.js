// ตัวส่ง push กลาง (FCM) ใช้ร่วมกันระหว่าง send-order-notification.js และ place-order.js (ไฟล์ขึ้นต้นด้วย _ ไม่ถูกเปิดเป็น endpoint)
// ใช้ Firebase Admin SDK กับ Environment Variables ที่ตั้งไว้แล้ว (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY)
// เรียกใช้จาก rider.html ทุกครั้งที่ไรเดอร์เปลี่ยนสถานะออเดอร์สำเร็จ (ส่ง token เดี่ยว)
// และจาก checkout.html/order-create.html ตอนมีออเดอร์ใหม่เข้า (ส่ง tokens หลายอันพร้อมกัน — แอดมิน+ไรเดอร์ทุกคน+ร้าน)

import admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      // ค่าที่เก็บใน Vercel Environment Variables จะมี \n เป็นตัวอักษรตรงๆ (ไม่ใช่ขึ้นบรรทัดจริง)
      // ต้องแปลงกลับเป็นการขึ้นบรรทัดจริงก่อน ไม่งั้น Firebase Admin จะอ่านกุญแจไม่ออก
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}

const db = admin.firestore();

// token ที่ตายแล้วจริงๆ (ผู้ใช้ปิดแจ้งเตือน/ลบข้อมูลเบราว์เซอร์/ยกเลิกสิทธิ์ถาวร) ให้ลบทิ้งจาก Firestore
// อัตโนมัติเลย ไม่ต้องรอให้ใครมาจัดการเอง — กันไม่ให้ยิงไปหา token ตายซ้ำๆทุกครั้งที่มีออเดอร์เข้า
// (ส่วนกรณี token หมดอายุแค่ชั่วคราวเพราะเปลี่ยนการตั้งค่า/VAPID key ฝั่ง fcm.js เองมีระบบรีเฟรชเงียบๆ
// ให้อัตโนมัติอยู่แล้วทุกครั้งที่ลูกค้าเปิดแอปมา ถ้ายังเคยอนุญาตไว้ก่อนหน้า — ไม่ต้องรอให้ตรงนี้ลบทิ้งก่อน)
async function cleanupDeadToken(token){
  try{
    // เอกสารที่ token ตัวนี้อยู่ได้ 2 แบบ: ฟิลด์ token เดี่ยว (เว็บ/แอปเก่า) และ array tokens (แอปร้านหลายเครื่อง)
    const [s1, s2] = await Promise.all([
      db.collection('fcmTokens').where('token','==',token).get(),
      db.collection('fcmTokens').where('tokens','array-contains',token).get(),
    ]);
    const docs = new Map();
    s1.forEach(d=>docs.set(d.ref.path, d));
    s2.forEach(d=>docs.set(d.ref.path, d));
    if(!docs.size) return;
    const batch = db.batch();
    docs.forEach(d=>{
      const data = d.data() || {};
      const rest = (Array.isArray(data.tokens) ? data.tokens : []).filter(t=>t && t!==token);
      if(rest.length){
        // ยังมีเครื่องอื่นของร้านเหลืออยู่: เอาเฉพาะตัวที่ตายออก ไม่ลบทั้งเอกสาร
        const upd = { tokens: rest };
        if(data.token===token) upd.token = rest[rest.length-1];
        batch.update(d.ref, upd);
      } else {
        batch.delete(d.ref);
      }
    });
    await batch.commit();
  }catch(e){} // การลบพลาดไม่ควรทำให้ทั้ง request ล้มเหลว
}
function isDeadTokenError(err){
  const code = err?.code || err?.errorInfo?.code || '';
  return code.includes('registration-token-not-registered') || code.includes('invalid-argument');
}

// หาโทเคนของ "แอปร้านค้าบน Android" (fcmTokens role:'shop' + platform:'android') จากรายการที่ส่งมา
// แล้วขยายเป็นทุกเครื่องของร้านนั้น (tokens array) เพื่อให้ร้านที่มีหลายเครื่องดังทุกเครื่อง
async function findAndroidShopTokens(tokenList){
  const found = new Set();
  const requested = new Set(tokenList);
  for(let i=0;i<tokenList.length;i+=30){
    const chunk = tokenList.slice(i,i+30);
    const [a, b] = await Promise.all([
      db.collection('fcmTokens').where('token','in',chunk).get(),
      db.collection('fcmTokens').where('tokens','array-contains-any',chunk).get(),
    ]);
    const seen = new Set();
    for(const snap of [a,b]) snap.forEach(d=>{
      if(seen.has(d.ref.path)) return; seen.add(d.ref.path);
      const x = d.data() || {};
      if(x.role!=='shop' || x.platform!=='android') return;
      if(x.token) found.add(x.token);
      if(Array.isArray(x.tokens)) x.tokens.forEach(t=>{ if(t) found.add(t); });
    });
  }
  return found;
}


// ส่ง push ไปยัง token ที่ระบุ คืน {success,sent,failed,cleaned,shopData[,error]}
export async function deliver({ tokens, title, body, orderId, url, type, test, orderDocId }) {
  const tokenList = [...new Set((Array.isArray(tokens) ? tokens : []).filter(Boolean))];
  if (!tokenList.length) return { success: true, sent: 0, failed: 0, cleaned: 0, shopData: 0 };
  const isNewOrder = type === 'new_order' || (!type && String(title).startsWith('มีออเดอร์ใหม่'));
  const isTest = test === '1' || test === 1 || test === true;
  const message = {
    // data-only: ให้ service worker (sw.js) เป็นตัวแสดงแจ้งเตือนเพียงทางเดียว กันเด้งซ้ำ 2 อัน (เดิมมีทั้งบล็อก notification ของ FCM และ sw แสดงซ้ำ)
    // orderDocId = id เอกสารออเดอร์ (แอปลูกค้าใช้เปิดหน้าติดตามเมื่อแตะแจ้งเตือน) รับเฉพาะรูปแบบ id จริง
    data: { title: String(title), body: String(body), orderId: String(orderId || ''), type: String(type || ''), url: String(url || '/track.html'), orderDocId: /^[A-Za-z0-9]{10,40}$/.test(String(orderDocId || '')) ? String(orderDocId) : '' },
    webpush: { headers: { Urgency: 'high', TTL: '120' } },
    // แอป Android (ไรเดอร์/แอดมิน) ต้องได้ข้อความทันทีแม้ปิดแอปอยู่ — ถ้าไม่ตั้ง high เครื่องที่เข้าโหมดประหยัดไฟจะได้ช้าหรือไม่ได้เลย
    android: { priority: 'high', ttl: 120 * 1000 },
  };

  try {
    // แยกโทเคนแอปร้านค้า Android ออก ส่งแบบ data-only (ไม่มีบล็อก notification) เพื่อให้แอปรับเองแล้วดังเสียงวน
    // ส่วนโทเคนอื่นทั้งหมด (แอดมิน ไรเดอร์ ลูกค้า เว็บร้านค้า) ส่งแบบเดิมทุกอย่าง
    let shopTokens = [];
    let otherTokens = tokenList;
    if (isNewOrder) {
      try {
        const shopSet = await findAndroidShopTokens(tokenList);
        if (shopSet.size) {
          shopTokens = [...shopSet];
          otherTokens = tokenList.filter(t=>!shopSet.has(t));
        }
      } catch (e) {
        // หา role ไม่ได้ (เช่น query พลาด) → ถอยกลับส่งแบบเดิมทั้งหมด ดีกว่าไม่ส่งเลย
        shopTokens = []; otherTokens = tokenList;
      }
    }

    const groups = [];
    if (shopTokens.length) {
      const data = {
        type: 'new_order',
        orderId: String(orderId || ''),
        title: String(title),
        body: String(body),
        url: String(url || '/'),
      };
      if (isTest) data.test = '1';
      groups.push({ tokens: shopTokens, msg: { data, android: { priority: 'high', ttl: 60 * 1000 } } });
    }
    if (otherTokens.length) groups.push({ tokens: otherTokens, msg: message });

    let sent = 0, failed = 0, cleaned = 0, firstError = '';
    for (const g of groups) {
      // ส่งพร้อมกันได้สูงสุด 500 token ต่อครั้ง
      for (let i=0;i<g.tokens.length;i+=500) {
        const chunk = g.tokens.slice(i,i+500);
        const result = await admin.messaging().sendEachForMulticast({ ...g.msg, tokens: chunk });
        sent += result.successCount; failed += result.failureCount;
        // เช็คทีละ token ที่ส่งไม่ผ่าน ถ้าเป็น token ตายจริงๆ ลบทิ้ง/เอาออกจาก tokens อัตโนมัติ
        await Promise.all(result.responses.map(async (r, idx) => {
          if (!r.success) {
            if (!firstError) firstError = (r.error && r.error.message) || 'send failed';
            if (isDeadTokenError(r.error)) { await cleanupDeadToken(chunk[idx]); cleaned++; }
          }
        }));
      }
    }
    // success: ส่งผ่านอย่างน้อย 1 ตัว หรือไม่มีตัวไหนล้มเหลว (ตรงกับพฤติกรรมเดิมของแต่ละโหมด)
    const ok = sent > 0 || failed === 0;
    const out = { success: ok, sent, failed, cleaned, shopData: shopTokens.length };
    if (!ok) out.error = firstError;
    return out;
  } catch (e) {
    return { success: false, error: e.message };
  }
}

const tkOf = (x) => { x = x || {}; return [x.token, ...(Array.isArray(x.tokens) ? x.tokens : [])].filter(Boolean); };

// แจ้งออเดอร์ใหม่: ร้านนั้น + ไรเดอร์ทุกคน + แอดมินทุกคน แยกส่งตามบทบาทเพื่อให้แตะแล้วเปิดหน้าของตัวเอง
// (ร้าน -> หน้าร้าน, ไรเดอร์ -> หน้าไรเดอร์, แอดมิน -> หน้าแอดมิน) และ token ที่ซ้ำข้ามบทบาทส่งครั้งเดียว
// list = [{ shopId, shopName, orderId }]  send ใส่เองได้เพื่อทดสอบ
export async function notifyNewOrders(db, list, send = deliver) {
  try {
    const [adminSnap, riderSnap] = await Promise.all([
      db.collection('fcmTokens').where('role', '==', 'admin').get(),
      db.collection('fcmTokens').where('role', '==', 'rider').get(),
    ]);
    const adminT = [], riderT = [];
    adminSnap.forEach(d => adminT.push(...tkOf(d.data())));
    riderSnap.forEach(d => riderT.push(...tkOf(d.data())));
    await Promise.all(list.map(async (o) => {
      const shopSnap = await db.doc('fcmTokens/' + o.shopId + '_shop').get();
      const used = new Set();
      const pick = (l) => l.filter(t => { if (used.has(t)) return false; used.add(t); return true; });
      const shopT = shopSnap.exists ? pick(tkOf(shopSnap.data())) : [];
      const riderP = pick(riderT), adminP = pick(adminT);
      const base = { title: 'มีออเดอร์ใหม่เข้ามา 🔔', body: o.orderId + ' จาก ' + (o.shopName || 'ร้านค้า'), orderId: o.orderId, type: 'new_order' };
      await Promise.all([
        shopT.length ? send({ ...base, tokens: shopT, url: '/shop-admin.html?id=' + encodeURIComponent(o.shopId) }) : null,
        riderP.length ? send({ ...base, tokens: riderP, url: '/rider.html' }) : null,
        adminP.length ? send({ ...base, tokens: adminP, url: '/admin.html' }) : null,
      ]);
    }));
  } catch (e) { /* แจ้งเตือนพลาดต้องไม่ทำให้การสั่งซื้อล้มเหลว */ }
}
