// เช็คว่าร้านเปิดอยู่ตอนนี้ไหม (กติกาเดียวกับ shops.html effectiveOpen / menu.html computeShopOpenNow
// แต่ใช้เวลาไทย Asia/Bangkok เพราะเซิร์ฟเวอร์เป็น UTC)
// ธงหลักคือ shops.isOpen: false = ปิด (ถ้ามี closeUntil และถึงเวลาแล้ว ถือว่าเปิดเอง) ไม่มีค่า = เปิด
export function shopOpenNow(s, nowMs = Date.now()) {
  s = s || {};
  const b = new Date(nowMs + 7 * 3600 * 1000); // ฟิลด์ UTC ของตัวแปรนี้ = เวลาไทย
  const day = b.getUTCDate();
  const local = b.getUTCFullYear() + '-' + String(b.getUTCMonth() + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  if (Array.isArray(s.closedDates) && s.closedDates.some(cd => (cd && typeof cd === 'object') ? (cd.type === 'monthly' ? cd.day === day : cd.date === local) : cd === local)) return false;
  if (s.isOpen === false) {
    if (s.closeUntil) { if (nowMs < Number(s.closeUntil)) return false; } else return false;
  }
  if (!s.autoSchedule) return true;
  const days = Array.isArray(s.openDays) && s.openDays.length ? s.openDays : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(b.getUTCDay())) return false;
  if (s.scheduleOpen && s.scheduleClose) {
    const [oh, om] = String(s.scheduleOpen).split(':').map(Number), [ch, cm] = String(s.scheduleClose).split(':').map(Number);
    const nowMin = b.getUTCHours() * 60 + b.getUTCMinutes(), o = oh * 60 + om, c = ch * 60 + cm;
    if (o !== c) {
      const within = o < c ? (nowMin >= o && nowMin < c) : (nowMin >= o || nowMin < c);
      if (!within) return false;
    }
  }
  return true;
}
