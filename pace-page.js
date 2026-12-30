// HHG Booking Pace. Add <script src="pace-page.js"></script> just before </body>.
// Reads pace_month_capture (Cloudbeds, every 15 min). Older days come from your ADR uploads.
(() => {
let month = 0;
const add = (d,n) => new Date(Date.parse(d)+n*864e5).toISOString().slice(0,10);
const monthAt = i => { const d=new Date(today().slice(0,7)+'-01'); d.setUTCMonth(d.getUTCMonth()+i); return d.toISOString().slice(0,10); };
const label = (d,o) => new Date(d).toLocaleDateString('en-US',{...o,timeZone:'UTC'});
const num = n => Math.round(n).toLocaleString('en-PH');
const total = (a,f) => a.reduce((s,x)=>s+f(x),0);
const signed = n => (n>0?'+':n<0?'−':'')+num(Math.abs(n));
const tone = n => n<0?'dn':n>0?'up':'mu';

async function render() {
  const t=today(), props=S.props.filter(p=>selectedCodes().includes(p.code));
  const days=Array.from({length:31},(_,i)=>add(t,i-30)), months=[0,1,2,3,4].map(monthAt);
  let rows;
  try { rows=await fetchAll('pace_month_capture', q=>q.gte('snapshot_date',days[0]).gte('stay_month',months[0]).order('snapshot_date').order('property_id').order('stay_month')); }
  catch(e) { $('#view').innerHTML=`<p class="err">Pace data did not load: ${escapeHtml(e.message)}</p>`; return; }
  if (S.view!=='pace') return;

  const V1={}, LY={}, key=(d,m,code)=>d+'|'+m+'|'+code;
  // Uploaded ADR history first (complete months only), then automatic captures on top.
  const code = Object.fromEntries(S.props.map(p=>[p.id,p.code]));
  // Older days: monthly figures from your ADR uploads, read directly so partial daily snapshots cannot replace them.
  let uploads=[];
  try { uploads=await fetchAll('adr_history', q=>q.gte('snapshot_date',days[0]).gte('stay_date',months[0]).is('ingestion_source',null).order('snapshot_date').order('property_id').order('stay_date')); }
  catch(e) { console.warn('ADR upload history unavailable', e); }
  if (S.view!=='pace') return;
  for (const r of uploads) {
    if (String(r.stay_date).slice(8,10)!=='01') continue;
    const k=key(String(r.snapshot_date).slice(0,10), String(r.stay_date).slice(0,10), code[r.property_id]);
    V1[k]=(V1[k]||0)+Number(r.rooms_sold||0);
  }
  let synced='';
  for (const r of rows) {
    V1[key(r.snapshot_date,r.stay_month,code[r.property_id])] = +r.room_nights;
    if (r.ly_room_nights!=null) LY[r.stay_month+'|'+code[r.property_id]] = +r.ly_room_nights;
    if (r.captured_at>synced) synced=r.captured_at;
  }
  const get=(d,m,p)=>V1[key(d,m,p.code)];
  // Latest value of a day, and its change from the previous day (same hotels only).
  const sum=(d,m,ps)=>{const h=ps.filter(p=>get(d,m,p)!=null); return h.length?{n:total(h,p=>get(d,m,p)),h}:null;};
  const diff=(d,m,ps)=>{const h=ps.filter(p=>get(d,m,p)!=null&&get(add(d,-1),m,p)!=null); return h.length?total(h,p=>get(d,m,p)-get(add(d,-1),m,p)):null;};

  const cards=months.map((m,i)=>{
    const now=sum(t,m,props), d=diff(t,m,props);
    const cap=now?total(now.h,p=>p.total_rooms)*dim(+m.slice(0,4),+m.slice(5,7)):0;
    const withLy=now?now.h.filter(p=>LY[m+'|'+p.code]!=null):[];
    const vs=withLy.length?total(withLy,p=>get(t,m,p)-LY[m+'|'+p.code]):null;
    return `<button class="c pp-card${i===month?' on':''}" data-m="${i}"><small>${(i+1)*30} days · ${label(m,{month:'short',year:'numeric'})}</small>
      <b>${now?num(now.n):'–'}</b><small class="${tone(d||0)}">${d==null?'no figure for yesterday yet':signed(d)+' today'}</small>
      <small>${cap?(now.n/cap*100).toFixed(1)+'% occupancy':''}</small><small class="mu">${vs==null?'':signed(vs)+' vs last year final'}</small></button>`;
  }).join('');

  const m=months[month], shown=days.filter(d=>d===t||sum(d,m,props));
  const cell=(d,ps)=>{const s=sum(d,m,ps); if(!s) return '<td class="mu">–</td>';
    const c=diff(d,m,ps), part=s.h.length<ps.length;
    return `<td><b>${num(s.n)}${part?'*':''}</b><small class="${tone(c||0)}">${c==null?'':signed(c)}</small></td>`;};
  const line=(name,ps,cls)=>`<tr class="${cls}"><td>${name}</td>${shown.map(d=>cell(d,ps)).join('')}</tr>`;
  const missing=props.filter(p=>get(t,m,p)==null).map(p=>p.name);

  $('#ttl').textContent='Booking Pace';
  $('#view').innerHTML=`<div class="bar">${sharedPropertyFilter()}</div><div class="cards">${cards}</div>
  <div class="p"><h3>Accommodations booked for ${label(m,{month:'long',year:'numeric'})}, at end of each day</h3>
  <div class="pp"><table><tr><th>Hotel</th>${shown.map(d=>`<th>${d===t?'Today':label(d,{month:'short',day:'numeric'})}<small>${label(d,{weekday:'short'})}</small></th>`).join('')}</tr>
  ${props.map(p=>line(escapeHtml(p.name),[p],'')).join('')}${line('All hotels',props,'tot')}</table></div>
  ${missing.length?`<p class="err">No figure today for: ${escapeHtml(missing.join(', '))}</p>`:''}
  <p class="note">Today is live, last synced ${synced?new Date(synced).toLocaleTimeString('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'}):'not yet'} (Philippine time). Past days are the last figure saved that day. * = not all hotels have a figure.</p></div>`;
  $('#view').querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{month=+b.dataset.m;render();});
  const box=$('#view').querySelector('.pp'); if(box) box.scrollLeft=box.scrollWidth;
}

document.head.insertAdjacentHTML('beforeend','<style>.pp{overflow-x:auto}.pp td,.pp th{text-align:right;padding:8px 10px;white-space:nowrap}.pp small{display:block;font-size:10px}.pp tr>:first-child{position:sticky;left:0;background:var(--card,#fff);text-align:left;min-width:190px;z-index:1}.pp .tot td{font-weight:800}.pp-card{text-align:left;cursor:pointer;font:inherit;color:inherit}.pp-card small{display:block}.pp-card.on{border:2px solid var(--sea)}</style>');
V.pace=render;
})();
