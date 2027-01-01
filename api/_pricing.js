// ตรรกะคิดราคา/ค่าส่ง/คูปอง/ส่วนแบ่ง ฝั่งเซิร์ฟเวอร์ (ฟังก์ชันล้วน ไม่แตะ Firestore)
// ย้ายมาจาก checkout.html + menu.html เพื่อไม่ให้ลูกค้าแก้ราคาจากฝั่งเบราว์เซอร์ได้
// สูตรทุกบรรทัดต้องเท่ากับของเดิมเป๊ะ (มีสคริปต์ทดสอบเทียบ)

export class OrderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const bad = (code, msg) => { throw new OrderError(code, msg); };
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const toNum = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

function inTier(i, v, t) {
  return i === 0 ? (v >= (t.min ?? 0) && v <= (t.max ?? Infinity)) : (v > (t.min ?? 0) && v <= (t.max ?? Infinity));
}
function tierValue(tiers, v, key, fallback) {
  if (Array.isArray(tiers) && tiers.length) {
    const sorted = [...tiers].sort((a, b) => (a.min ?? 0) - (b.min ?? 0));
    for (let i = 0; i < sorted.length; i++) if (inTier(i, v, sorted[i])) return sorted[i][key] || 0;
  }
  return fallback;
}

export function makePricer(settings, isProxy) {
  const s = settings || {};
  const gpPercent = s.gpPercent || 0, gpSubPercent = s.gpSubPercent || 0;
  const gpTiers = Array.isArray(s.gpTiers) ? s.gpTiers : [], gpSubTiers = Array.isArray(s.gpSubTiers) ? s.gpSubTiers : [];
  return {
    calcPrice(base, menuGp) {
      if (isProxy) return Math.ceil(base);
      return Math.ceil(base * (1 + (tierValue(gpTiers, base, 'gp', gpPercent) + (menuGp || 0)) / 100));
    },
    calcSubPrice(opt) {
      if (isProxy) return Math.ceil(opt);
      return Math.ceil(opt * (1 + tierValue(gpSubTiers, opt, 'gp', gpSubPercent) / 100));
    },
  };
}

export function tierDeliveryFee(settings, km) {
  const s = settings || {};
  return tierValue(Array.isArray(s.deliveryTiers) ? s.deliveryTiers : [], km, 'fee', s.deliveryFee ?? 9);
}
export function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---- โซนบริการ ----
function pointInPolygon(pt, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].lng, yi = poly[i].lat, xj = poly[j].lng, yj = poly[j].lat;
    if (((yi > pt.lat) !== (yj > pt.lat)) && (pt.lng < (xj - xi) * (pt.lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
// คืน null ถ้ายังไม่มีเขตเลย (ไม่บล็อก) หรือ {franchiseId, inside}; ใช้เฉพาะ inside (ระยะขอบไม่ใช้ตัดสิน)
export function checkZone(zones, lat, lng) {
  const pt = { lat, lng }; let found = null, any = false;
  for (const f of zones) {
    if (!f.zone || f.zone.length < 3) continue;
    any = true;
    if (pointInPolygon(pt, f.zone)) { found = f.franchiseId || f.id; break; }
  }
  if (!any) return null;
  return { inside: !!found, franchiseId: found };
}

// ---- ตัวเลือกเมนู ----
const splitTitle = (t) => String(t || '').split(' → ');
function findGroup(m, title) { return (m.optionGroups || []).find(g => g.title === title); }

// ตรวจตัวเลือกที่ลูกค้าส่งมา เทียบกับ optionGroups จริงของเมนู แล้วคืน {options, extra}
function validateOptions(m, clientOpts, P) {
  const out = []; let extra = 0;
  const perGroup = {};
  for (const co of (Array.isArray(clientOpts) ? clientOpts : [])) {
    const name = String(co?.name ?? '').slice(0, 200), price = num(co?.price, NaN);
    if (!isFinite(price) || price < 0 || price > 1e6) bad('bad_option', 'ตัวเลือกไม่ถูกต้อง');
    const parts = splitTitle(co.groupTitle);
    const g = findGroup(m, parts[0]);
    if (!g) bad('bad_option', 'ตัวเลือกไม่ตรงกับเมนู');
    const isSub = parts.length > 1;
    // หา "กลุ่มที่ถูกเลือกจริง" (กลุ่มหลัก หรือกลุ่มย่อยภายในตัวเลือกใดตัวเลือกหนึ่ง)
    let grp = g, candidates = [g];
    if (isSub) {
      candidates = [];
      for (const o of (g.options || [])) for (const sg of (o.subGroups || [])) if (sg.title === parts[1]) candidates.push(sg);
      if (!candidates.length) bad('bad_option', 'ตัวเลือกย่อยไม่ตรงกับเมนู');
    }
    const calc = isSub ? P.calcSubPrice : (v) => P.calcPrice(v, m.gp);
    let matched = false;
    for (grp of candidates) {
      const type = grp.type || 'normal';
      if (type === 'price') {
        if (name !== `${grp.title} ฿${price}`) continue;
        extra += calc(price); matched = true; break;
      }
      if (type === 'kg') {
        const mm = name.match(/^(\d+) กก\. (\d+) ขีด$/); if (!mm) continue;
        const tk = (+mm[1]) * 10 + (+mm[2]);
        if (tk <= 0 || price !== tk * (Number(grp.kgRate) || 0)) continue;
        extra += price ? calc(price) : 0; matched = true; break;
      }
      for (const o of (grp.options || [])) {
        const on = String(o.name || '').trim(), op = Number(o.price) || 0; // ราคาในเมนูอาจถูกเก็บเป็นข้อความ ("10") ต้องแปลงเป็นตัวเลขก่อนเทียบ
        if (name.trim() === on && price === op) { extra += (isSub ? P.calcSubPrice(op) : P.calcSubPrice(op)); matched = true; break; }
        if (isSub) {
          const qm = name.match(/^(.*) x(\d+)$/);
          if (qm && qm[1] === on) { const q = +qm[2]; if (q >= 2 && q <= 99 && price === op * q) { extra += P.calcSubPrice(op) * q; matched = true; break; } }
        }
      }
      if (matched) break;
    }
    if (!matched) bad('bad_option', `ตัวเลือก "${name.slice(0, 60)}" ของเมนู "${String(m.name || '').slice(0, 60)}" ไม่ตรงกับเมนูปัจจุบัน (ร้านอาจแก้เมนู) กรุณาลบเมนูนี้ออกจากรถเข็นแล้วเลือกใหม่`);
    if (!isSub && (g.type || 'normal') === 'normal') {
      perGroup[g.title] = (perGroup[g.title] || 0) + 1;
      // นับเฉพาะรายการระดับหลัก (ไม่ใช่ย่อย) ต้องไม่เกินที่กลุ่มอนุญาต
      if (g.maxSelect > 0 && perGroup[g.title] > g.maxSelect) bad('bad_option', 'เลือกตัวเลือกเกินจำนวนที่กำหนด');
    }
    out.push({ groupTitle: String(co.groupTitle), name, price });
  }
  return { options: out, extra };
}

// ---- คูปอง ----
export function couponEligible(c, checkoutShopIds, foodTotal, now) {
  if (!c || !(c.endAt > now)) return false;
  if (c.shopId && !checkoutShopIds.includes(c.shopId)) return false;
  if (c.minOrderAmount && foodTotal < c.minOrderAmount) return false;
  return true;
}
export function couponDiscount(c, foodTotal, deliveryTotal) {
  let d = 0;
  if (c.type === 'percent') { d = Math.round(foodTotal * c.value / 100); if (c.maxDiscount) d = Math.min(d, c.maxDiscount); }
  else if (c.type === 'fixed') d = c.value;
  else if (c.type === 'freeship') d = deliveryTotal;
  return Math.max(0, Math.min(num(d), foodTotal + deliveryTotal));
}

/**
 * ctx = { settings, shops:{[id]:{meta, menus:{[menuId]:doc}}}, addr:{lat,lng,...},
 *         coupon|null, now, loyalty:{[shopId]:points}, redeem:{shopId, existingIdx|null, newItem|null}|null }
 * req = { shops:[{shopId, items:[{id,qty,note,options}]}] }
 * คืน { orders:[ {shopId, ...ฟิลด์ที่เหมือนเดิม} ], couponApplied }
 */
/* โปรโมชันอัตโนมัติ (settings/promo): ลด pct% ของ "กำไรส่วนต่าง" (ขาย - ราคาฐาน) ต่อออเดอร์ร้านปกติ จำกัดด้วย maxPerOrder */
export function promoActive(p, now) {
  return !!(p && p.enabled && num(p.pct, 0) > 0 && (!p.startMs || now >= p.startMs) && (!p.endMs || now <= p.endMs));
}
export function promoFor(p, now, subtotal, baseCost, isProxy, room) {
  if (isProxy || !promoActive(p, now)) return 0;
  let v = Math.round(Math.max(0, subtotal - baseCost) * Math.min(100, num(p.pct, 0)) / 100);
  const mx = num(p.maxPerOrder, 0); if (mx > 0) v = Math.min(v, mx);
  return Math.max(0, Math.min(v, room));
}
export function priceOrders(ctx, req) {
  const { settings, shops, addr, coupon, now, loyalty, redeem, promo } = ctx;
  const walletPercent = settings?.walletPercent ?? 30, riderPercent = settings?.riderPercent ?? 70;
  if (!Array.isArray(req.shops) || !req.shops.length || req.shops.length > 10) bad('bad_request', 'ตะกร้าไม่ถูกต้อง');
  const alat = toNum(addr.lat), alng = toNum(addr.lng);
  if (!isFinite(alat) || !isFinite(alng) || Math.abs(alat) > 90 || Math.abs(alng) > 180 || (alat === 0 && alng === 0)) bad('need_pin', 'กรุณาปักหมุดที่อยู่ก่อนสั่งซื้อ');
  const seen = new Set();
  const rows = [];
  for (const rs of req.shops) {
    const shopId = String(rs.shopId || '');
    if (!shops[shopId]) bad('bad_shop', 'ไม่พบร้านค้า');
    if (seen.has(shopId)) bad('bad_request', 'ร้านซ้ำในตะกร้า'); seen.add(shopId);
    const { meta, menus } = shops[shopId];
    const isProxy = meta.shopType === 'proxy';
    const P = makePricer(settings, isProxy);
    if (!Array.isArray(rs.items) || !rs.items.length || rs.items.length > 60) bad('bad_request', 'รายการอาหารไม่ถูกต้อง');
    let items = rs.items.map(ri => {
      const m = menus[String(ri.id)];
      if (!m) bad('bad_menu', 'ไม่พบเมนูบางรายการ (อาจถูกลบแล้ว)');
      const qty = Math.floor(num(ri.qty, 0));
      if (qty < 1 || qty > 99) bad('bad_request', 'จำนวนไม่ถูกต้อง');
      const base = num(m.price, NaN); if (!isFinite(base) || base < 0) bad('bad_menu', 'ราคาเมนูไม่ถูกต้อง');
      const { options, extra } = validateOptions(m, ri.options, P);
      return { id: m.id, name: m.name || '', basePrice: base, price: P.calcPrice(base, m.gp) + extra, qty,
        options, note: String(ri.note || '').slice(0, 300), gp: m.gp || 0, category: m.category || '' };
    });
    // แลกแต้มฟรี
    const redeeming = redeem && redeem.shopId === shopId && (redeem.existingIdx != null || redeem.newItem);
    let loyaltyDiscount = 0;
    if (redeeming) {
      if (!meta.loyaltyEnabled) bad('bad_redeem', 'ร้านนี้ไม่มีบัตรสะสมแต้ม');
      const target = meta.loyaltyTarget || 10;
      if ((loyalty?.[shopId] || 0) < target) bad('bad_redeem', 'แต้มสะสมไม่พอแลก');
      if (redeem.existingIdx != null) {
        const it = items[redeem.existingIdx]; if (!it) bad('bad_redeem', 'รายการที่แลกไม่ถูกต้อง');
        loyaltyDiscount = it.price;
      } else {
        const nm = String(redeem.newItem?.name || '').slice(0, 120); if (!nm) bad('bad_redeem', 'เมนูที่แลกไม่ถูกต้อง');
        items = items.concat([{ name: nm, price: 0, basePrice: 0, qty: 1, note: 'แลกด้วยแต้มสะสม (ฟรี)' }]);
      }
    }
    const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0) - loyaltyDiscount;
    const baseCost = isProxy ? 0 : items.reduce((s, i) => s + (i.basePrice + (i.options || []).reduce((os, o) => os + (o.price || 0), 0)) * i.qty, 0) - (loyaltyDiscount ? loyaltyDiscount : 0);
    let deliveryFee = 0, rawFee = 0;
    const mlat = toNum(meta.lat), mlng = toNum(meta.lng);
    if (isFinite(mlat) && isFinite(mlng)) rawFee = tierDeliveryFee(settings, distanceKm(mlat, mlng, alat, alng));
    // ร้านฝากซื้อไม่คิดค่าส่งในออเดอร์ แต่ยอดค่าส่งรวมสำหรับคูปองส่งฟรี "นับ" เหมือนหน้าเว็บเดิมเป๊ะ (rawFee)
    if (!isProxy) deliveryFee = rawFee;
    // ยอดอาหารสำหรับคูปองไม่รวมของที่แลกฟรี (เหมือน currentFoodDeliveryTotals เดิม: ใช้ราคารวมทุกชิ้นลบรายการที่แลก)
    const foodForCoupon = items.filter(i => !(i.note === 'แลกด้วยแต้มสะสม (ฟรี)' && i.price === 0)).reduce((s, i) => s + i.price * i.qty, 0) - (redeeming && redeem.existingIdx != null ? loyaltyDiscount : 0);
    rows.push({ shopId, meta, isProxy, items, subtotal, baseCost, deliveryFee, rawFee, loyaltyDiscount, redeeming: !!redeeming, foodForCoupon });
  }
  // คูปอง: คิดรวมครั้งเดียว ทยอยหักทีละร้าน
  let couponRemaining = 0, couponApplied = null;
  if (coupon) {
    const foodTotal = rows.reduce((s, r) => s + r.foodForCoupon, 0), deliveryTotal = rows.reduce((s, r) => s + r.rawFee, 0);
    if (couponEligible(coupon, rows.map(r => r.shopId), foodTotal, now)) { couponRemaining = couponDiscount(coupon, foodTotal, deliveryTotal); couponApplied = coupon; }
  }
  const orders = rows.map(r => {
    let cd = 0;
    if (couponRemaining > 0) { cd = Math.min(couponRemaining, r.subtotal + r.deliveryFee); couponRemaining -= cd; }
    const totalDiffRaw = r.isProxy ? (r.subtotal + r.deliveryFee) : ((r.subtotal - r.baseCost) + r.deliveryFee);
    // โปรอัตโนมัติ: หักจากส่วนต่างที่เหลือหลังคูปอง (ไม่ให้ติดลบ / ไม่แตะส่วนที่จ่ายร้าน)
    const promoDiscount = promoFor(promo, now, r.subtotal, r.baseCost, r.isProxy, Math.max(0, totalDiffRaw - cd));
    const grandTotal = r.subtotal + r.deliveryFee - cd - promoDiscount;
    // แยกว่าส่วนลดคูปองหักจากค่าอาหารเท่าไร ค่าส่งเท่าไร (ให้แอดมิน/ไรเดอร์/ลูกค้าเห็นตรงกัน)
    let couponFood = 0, couponDelivery = 0;
    if (cd > 0) {
      if (couponApplied.type === 'freeship') { couponDelivery = Math.min(cd, r.deliveryFee); couponFood = cd - couponDelivery; }
      else { couponFood = Math.min(cd, r.subtotal); couponDelivery = cd - couponFood; }
    }
    // ส่วนลดคูปองหักจาก "ส่วนต่าง" ที่แบ่งกัน (ระบบ/ไรเดอร์) ตามสัดส่วนเดิม ส่วนที่จ่ายร้าน (baseCost) ไม่ถูกแตะ
    const totalDiff = Math.max(0, totalDiffRaw - cd - promoDiscount);
    return { shopId: r.shopId, meta: r.meta, items: r.items, subtotal: r.subtotal, baseCost: r.baseCost, deliveryFee: r.deliveryFee,
      grandTotal, totalDiff, walletCut: Math.round(totalDiff * walletPercent / 100), riderEarn: Math.round(totalDiff * riderPercent / 100),
      loyaltyRedeemed: r.redeeming, loyaltyDiscount: r.loyaltyDiscount, couponDiscount: cd, couponFood, couponDelivery, promoDiscount };
  });
  return { orders, couponApplied };
}
