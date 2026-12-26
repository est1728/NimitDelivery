// ตัวช่วยทำ SEO: สร้างหน้า HTML ของร้าน (ให้ Google อ่านได้โดยไม่ต้องรัน JavaScript), แคปชั่นอัตโนมัติ, sitemap
// ไฟล์ขึ้นต้นด้วย _ = ไม่ใช่ endpoint ใช้ร่วมกันระหว่าง shop-page.js กับ sitemap.js
// ข้อมูลส่วนตัวที่ไม่เอาออกหน้าเว็บ: เบอร์ร้าน/เบอร์ลูกค้า/ชื่อลูกค้า (รีวิวแสดงเป็น "ลูกค้า Nimit" เท่านั้น)

export const SITE = (process.env.SITE_URL || 'https://nimitdelivery.vercel.app').replace(/\/+$/, '');

export const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function clip(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

const httpUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');

// ร้านที่ปล่อยให้ Google เห็น: ไม่ใช่ร้านฝากซื้อ/ฝากส่ง, มีชื่อ, และร้านไม่ได้ปิดการแสดงบน Google
export function isIndexable(s) {
  s = s || {};
  if (!s.name || !String(s.name).trim()) return false;
  if (s.shopType === 'proxy') return false;
  if (s.seoHidden === true) return false;
  return true;
}

export function shopSlug(s, id) { return String((s && s.slug) || id || ''); }
export function shopUrl(s, id) { return SITE + '/shop/' + encodeURIComponent(shopSlug(s, id)); }

const baht = (n) => '฿' + (Math.round(Number(n) * 100) / 100).toLocaleString('en-US');

// แคปชั่นอัตโนมัติ (ใช้เมื่อร้านไม่ได้เขียนเอง): ชื่อร้าน + คำอธิบายสั้นของร้าน + เมนูเด่น + ราคาเริ่มต้น + เวลาส่ง + คะแนน
export function autoCaption(shop, menus) {
  shop = shop || {};
  const name = String(shop.name || 'ร้านค้า').trim();
  const list = (menus || []).filter((m) => m && m.name && m.available !== false);
  const top = list.slice(0, 3).map((m) => String(m.name).trim());
  const prices = list.map((m) => Number(m.price)).filter((p) => isFinite(p) && p > 0);
  const parts = [];
  parts.push(name + ' สั่งอาหารเดลิเวอรีออนไลน์ผ่าน Nimit Delivery');
  if (shop.desc && String(shop.desc).trim()) parts.push(clip(shop.desc, 50));
  if (top.length) parts.push('เมนูเด่น: ' + top.join(', '));
  if (prices.length) parts.push('เริ่มต้น ' + baht(Math.min(...prices)));
  if (shop.deliveryTime && String(shop.deliveryTime).trim()) parts.push('ส่งใน ' + String(shop.deliveryTime).trim());
  if (Number(shop.ratingCount) > 0 && Number(shop.rating) > 0) parts.push('คะแนน ' + Number(shop.rating).toFixed(1) + '/5 จาก ' + shop.ratingCount + ' รีวิว');
  return clip(parts.join(' · '), 160);
}

export function captionFor(shop, menus) {
  const own = shop && shop.seoCaption ? String(shop.seoCaption).trim() : '';
  return own ? clip(own, 160) : autoCaption(shop, menus);
}

function jsonLd(shop, id, menus, reviews, caption) {
  const url = shopUrl(shop, id);
  const o = {
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    name: String(shop.name).trim(),
    description: caption,
    url,
  };
  const img = httpUrl(shop.bannerUrl) || httpUrl(shop.avatarUrl);
  if (img) o.image = img;
  if (shop.address && String(shop.address).trim()) o.address = { '@type': 'PostalAddress', streetAddress: clip(shop.address, 200), addressCountry: 'TH' };
  if (isFinite(Number(shop.lat)) && isFinite(Number(shop.lng)) && shop.lat !== '' && shop.lng !== '' && shop.lat != null && shop.lng != null) {
    o.geo = { '@type': 'GeoCoordinates', latitude: Number(shop.lat), longitude: Number(shop.lng) };
  }
  if (Number(shop.ratingCount) > 0 && Number(shop.rating) > 0) {
    o.aggregateRating = { '@type': 'AggregateRating', ratingValue: Number(Number(shop.rating).toFixed(1)), ratingCount: Number(shop.ratingCount), bestRating: 5, worstRating: 1 };
  }
  const rv = (reviews || []).filter((r) => r.comment).slice(0, 5);
  if (rv.length) {
    o.review = rv.map((r) => ({
      '@type': 'Review',
      reviewRating: { '@type': 'Rating', ratingValue: r.rating, bestRating: 5, worstRating: 1 },
      author: { '@type': 'Person', name: 'ลูกค้า Nimit' },
      reviewBody: clip(r.comment, 300),
      ...(r.date ? { datePublished: r.date } : {}),
    }));
  }
  o.potentialAction = { '@type': 'OrderAction', target: SITE + '/menu.html?id=' + encodeURIComponent(id) };
  // กัน </script> ในข้อความ
  return JSON.stringify(o).replace(/</g, '\\u003c');
}

export function renderShopHtml({ shop, id, menus, reviews }) {
  const name = String(shop.name).trim();
  const caption = captionFor(shop, menus);
  const url = shopUrl(shop, id);
  const img = httpUrl(shop.bannerUrl) || httpUrl(shop.avatarUrl);
  const title = clip(name + ' สั่งอาหารเดลิเวอรี | Nimit Delivery', 70);
  const rated = Number(shop.ratingCount) > 0 && Number(shop.rating) > 0;
  const menuItems = (menus || []).filter((m) => m && m.name && m.available !== false).slice(0, 30);
  const rv = (reviews || []).filter((r) => r.comment).slice(0, 5);

  const menuHtml = menuItems.length
    ? '<h2>เมนูของร้าน</h2><ul class="menu">' + menuItems.map((m) =>
      '<li><span>' + esc(m.name) + '</span>' + (Number(m.price) > 0 ? '<b>' + esc(baht(m.price)) + '</b>' : '') + '</li>').join('') + '</ul>'
    : '';
  const reviewHtml = rv.length
    ? '<h2>รีวิวจากลูกค้า</h2>' + rv.map((r) =>
      '<div class="rv"><div class="st" aria-label="' + r.rating + ' จาก 5 ดาว">' + '★'.repeat(r.rating) + '<span>' + '★'.repeat(5 - r.rating) + '</span></div><p>' + esc(clip(r.comment, 300)) + '</p></div>').join('')
    : '';

  return '<!doctype html>\n<html lang="th"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + esc(title) + '</title>'
    + '<meta name="description" content="' + esc(caption) + '">'
    + '<link rel="canonical" href="' + esc(url) + '">'
    + '<meta property="og:type" content="website"><meta property="og:locale" content="th_TH"><meta property="og:site_name" content="Nimit Delivery">'
    + '<meta property="og:title" content="' + esc(title) + '"><meta property="og:description" content="' + esc(caption) + '"><meta property="og:url" content="' + esc(url) + '">'
    + (img ? '<meta property="og:image" content="' + esc(img) + '"><meta name="twitter:card" content="summary_large_image">' : '')
    + '<script type="application/ld+json">' + jsonLd(shop, id, menus, reviews, caption) + '</script>'
    + '<style>body{margin:0;font-family:system-ui,-apple-system,"Noto Sans Thai",sans-serif;background:#f4f7fc;color:#0f172a}'
    + '.w{max-width:640px;margin:0 auto;padding:0 16px 40px}.hero{height:200px;background:#0c4aa6 center/cover no-repeat;border-radius:0 0 22px 22px}'
    + 'h1{font-size:24px;margin:16px 0 4px}h2{font-size:17px;margin:24px 0 8px}.sub{color:#475569;line-height:1.6}.rt{color:#b45309;font-weight:700;margin:6px 0}'
    + '.cta{display:block;text-align:center;background:#0c4aa6;color:#fff;text-decoration:none;font-weight:800;padding:14px;border-radius:14px;margin:18px 0}'
    + '.menu{list-style:none;padding:0;margin:0;background:#fff;border-radius:14px}.menu li{display:flex;justify-content:space-between;gap:12px;padding:12px 14px;border-bottom:1px solid #eef2f7}.menu li:last-child{border:0}'
    + '.rv{background:#fff;border-radius:14px;padding:12px 14px;margin-bottom:8px}.rv p{margin:6px 0 0;line-height:1.6}.st{color:#f59e0b;letter-spacing:2px}.st span{color:#e2e8f0}'
    + 'a.b{color:#0c4aa6}</style></head><body>'
    + '<div class="hero"' + (img ? ' style="background-image:url(' + esc(img) + ')"' : '') + '></div><div class="w">'
    + '<h1>' + esc(name) + '</h1>'
    + (rated ? '<div class="rt">★ ' + Number(shop.rating).toFixed(1) + ' / 5 · ' + esc(shop.ratingCount) + ' รีวิว</div>' : '')
    + '<p class="sub">' + esc(caption) + '</p>'
    + '<a class="cta" href="/menu.html?id=' + encodeURIComponent(id) + '">ดูเมนูและสั่งอาหารร้านนี้</a>'
    + menuHtml + reviewHtml
    + '<p class="sub" style="margin-top:28px"><a class="b" href="/shops.html">ดูร้านทั้งหมดบน Nimit Delivery</a></p>'
    + '</div></body></html>';
}

export function renderSitemap(rows) {
  const urls = [{ loc: SITE + '/shops.html', lastmod: '' }].concat(rows);
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => '<url><loc>' + esc(u.loc) + '</loc>' + (u.lastmod ? '<lastmod>' + esc(u.lastmod) + '</lastmod>' : '') + '</url>').join('\n')
    + '\n</urlset>\n';
}
