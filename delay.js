/* แจ้งลูกค้าเมื่อออเดอร์อาจล่าช้า (ใช้ร่วมหน้า track / orders / shops)
   ตั้งค่าได้ที่ Firestore settings/delay (ถ้าไม่มี ใช้ค่าเริ่มต้นด้านล่าง):
   { enabled:true, busy:false, message:"", total:60, min:{pending:8,accepted:10,picking:15,arrived:20,delivering:30} }
   busy:true = เปิดโหมดช่วงออเดอร์เยอะ แสดงข้อความกับทุกออเดอร์ที่ยังไม่เสร็จทันที */
(function(){
  var DEF={enabled:true,busy:false,message:'',total:60,min:{pending:8,accepted:10,picking:15,arrived:20,delivering:30}};
  var cfg=DEF;
  var ACTIVE={pending:1,accepted:1,picking:1,arrived:1,delivering:1};
  var SUB={
    pending:'กำลังหาไรเดอร์ให้คุณ ขอบคุณที่รอครับ',
    accepted:'ไรเดอร์รับงานแล้ว กำลังเตรียมตัวไปที่ร้าน',
    picking:'ไรเดอร์กำลังเดินทางไปที่ร้าน อาจใช้เวลานานกว่าปกติ',
    arrived:'ร้านกำลังเตรียมอาหารจำนวนมาก ไรเดอร์รออยู่ที่ร้านแล้ว',
    delivering:'ไรเดอร์กำลังนำส่ง อาจใช้เวลานานกว่าปกติ'
  };
  function ms(t){ if(!t) return 0; if(t.toMillis) return t.toMillis(); if(t.seconds) return t.seconds*1000; return +t||0; }
  function set(c){
    c=c||{}; var m={}, k;
    for(k in DEF.min) m[k]=(c.min&&typeof c.min[k]==='number')?c.min[k]:DEF.min[k];
    cfg={enabled:c.enabled!==false,busy:c.busy===true,message:String(c.message||''),total:typeof c.total==='number'?c.total:DEF.total,min:m};
  }
  function inject(){
    if(document.getElementById('nd-style')) return;
    var s=document.createElement('style'); s.id='nd-style';
    s.textContent='.nd{display:flex;gap:10px;align-items:flex-start;background:#fff7ed;border:1px solid #fed7aa;border-radius:14px;padding:11px 13px;margin:0 0 12px;color:#9a3412;text-align:left}'
      +'.nd svg{width:20px;height:20px;flex-shrink:0;margin-top:1px;fill:none;stroke:#c2410c;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}'
      +'.nd b{display:block;font-size:13.5px;color:#c2410c;line-height:1.45}.nd span{display:block;font-size:12px;line-height:1.5;margin-top:2px}'
      +'.nd.sm{padding:8px 11px;margin:8px 0 0;border-radius:11px}.nd.sm b{font-size:12.5px}.nd.sm svg{width:17px;height:17px}'
      +'.nd-tag{display:inline-block;margin-top:4px;font-size:11.5px;font-weight:700;color:#c2410c;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:2px 8px}';
    document.head.appendChild(s);
  }
  /* คืน null ถ้ายังไม่ล่าช้า หรือ {mins, since, sub} */
  function check(o){
    if(!cfg.enabled||!o||!ACTIVE[o.status]) return null;
    var now=Date.now(), created=ms(o.createdAt), since=ms(o.updatedAt)||created;
    var inStatus=since?Math.floor((now-since)/60000):0, total=created?Math.floor((now-created)/60000):0;
    var lim=cfg.min[o.status];
    var late=cfg.busy||(since&&inStatus>=lim)||(created&&total>=cfg.total);
    return late?{mins:total,sub:SUB[o.status]||''}:null;
  }
  var ICON='<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  var TITLE='ขณะนี้มีออเดอร์จำนวนมาก อาจได้รับล่าช้า ขออภัยในความล่าช้า';
  function html(o,small){
    var c=check(o); if(!c) return ''; inject();
    var title=cfg.message||TITLE;
    var meta=(c.mins>=5?'สั่งมาแล้ว '+c.mins+' นาที · ':'')+c.sub;
    return '<div class="nd'+(small?' sm':'')+'" role="status">'+ICON+'<div><b>'+title.replace(/</g,'&lt;')+'</b>'+(small?'':'<span>'+meta+'</span>')+'</div></div>';
  }
  function tag(o){ var c=check(o); if(!c) return ''; inject(); return '<div class="nd-tag">อาจล่าช้า ขออภัย</div>'; }
  window.NimitDelay={set:set,check:check,html:html,tag:tag};
})();
