/* Keuangan Mandiri. Pure browser JS, no npm, no external CDN, no spreadsheet. */
'use strict';
const $ = s => document.querySelector(s);
const fmt = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const jakarta = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const initialMonth = () => jakarta().slice(0,7);
const dateLabel = s => s ? new Date(s + 'T12:00:00').toLocaleDateString('id-ID',{day:'2-digit',month:'short',year:'numeric'}) : '—';
const pct = (a,b) => b > 0 ? Math.max(0, Math.round(a / b * 100)) : 0;
const st = { user:'owner', csrf:'', data:null, section:'dashboard', month:initialMonth(), modal:null, filter:'' };
const navNames = {dashboard:'Ringkasan',transactions:'Transaksi',accounts:'Akun & Saldo',categories:'Kategori',budgets:'Anggaran',goals:'Target Keuangan',debts:'Hutang & Piutang',recurring:'Berulang',reports:'Laporan',portfolio:'Aset saya',planner:'Rencana anggaran',wealth:'Kekayaan saya',settings:'Pengaturan'};
let toastTimer;

async function api(path, options={}) {
  const headers = {'Accept':'application/json', ...(options.body ? {'Content-Type':'application/json'} : {}), ...options.headers};
  if (options.method && options.method.toUpperCase() !== 'GET' && st.csrf) headers['X-CSRF-Token'] = st.csrf;
  const res = await fetch('/api'+path, {...options, headers,credentials:'same-origin', cache:'no-store'});
  let data;
  try { data = await res.json(); } catch (_) { throw new Error('Respons server tidak valid. Periksa log Vercel.'); }
  if (!res.ok) {
    if (res.status===401 && !path.startsWith('/auth/')) showAuth();
    throw new Error(typeof data.detail === 'string' ? data.detail : 'Gagal menghubungi server.');
  }
  return data;
}
function toast(message) { const t=$('#toast'); t.textContent=message;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),3700); }
function showAuth(){ lastAnimatedBalance=null; const command=document.getElementById('km-command');if(command?.open)command.close();const modal=$('#modal');if(modal?.open)modal.close();$('#content').replaceChildren();publicView('login'); closeTour();guideVisible=false;guideState={status:'new',step:0,hidden:false};valuationBasis='global';loadGeneration++;loadedMonth=null;st.csrf='';st.data=null;$('#mobile-drawer').classList.add('hidden');$('#auth-screen').classList.remove('hidden');$('#workspace').classList.add('hidden'); }
function showWork(){ $('#auth-screen').classList.add('hidden');$('#workspace').classList.remove('hidden');$('#side-username').textContent=st.user; }
async function enter(){
  showWork(); $('#month-picker').value=st.month;
  await load();
  if(st.csrf)void initGuide();
  if(st.csrf)void api('/recurring/process',{method:'POST'}).then(r=>{if(r.processed&&st.csrf)return load();}).catch(e=>toast('Berulang: '+e.message));
}
let loadGeneration=0;
let loadedMonth=null;
async function load(){
  const generation=++loadGeneration, month=st.month, token=st.csrf;
  const content=$('#content');
  const keepView=!!st.data&&loadedMonth===month;
  if(!keepView)content.innerHTML='<div class="panel"><p class="muted"><span class="spin">↻</span> Mengambil data dari Neon...</p></div>';
  content.setAttribute('aria-busy','true');
  try {
    const data=await api('/bootstrap?month='+encodeURIComponent(month));
    if(generation!==loadGeneration||token!==st.csrf||month!==st.month)return;
    st.data=data;loadedMonth=month;render();
  }catch(e){
    if(generation!==loadGeneration||token!==st.csrf)return;
    if(keepView)toast('Data terakhir ditampilkan; sinkronisasi gagal: '+e.message);
    else content.innerHTML='<div class="panel"><h2>Gagal memuat data</h2><p class="muted">'+esc(e.message)+'</p><button class="btn primary" id="retry-load">Coba ulang</button></div>';
  }finally{if(generation===loadGeneration)content.removeAttribute('aria-busy');}
}
const d = () => st.data || {accounts:[],categories:[],transactions:[],budgets:[],goals:[],debts:[],recurring:[],expense_by_category:[],summary:{income:0,expense:0,balance:0},trend:[]};
const find = (type,id) => d()[type]?.find(x=>Number(x.id)===Number(id));
const acct = id => find('accounts',id)?.name || 'Akun tidak dikenal';
const cat = id => find('categories',id)?.name || 'Tanpa kategori';
const titleBlock = (title,sub,kicker='KEUANGAN MANDIRI',button='') => `<div class="page-header"><div><p class="kicker">${esc(kicker)}</p><h1>${esc(title)}</h1><p class="subtitle">${esc(sub)}</p></div>${button?`<div class="actions">${button}</div>`:''}</div>`;
const addBtn = (entity,text='Tambah baru') => `<button class="btn primary" data-new="${entity}">＋ ${esc(text)}</button>`;
const panelTitle = (title,button='') => `<div class="panel-head"><h2>${esc(title)}</h2>${button}</div>`;
const empty = (title,detail='Klik tambah untuk mulai mencatat.') => `<div class="empty"><div class="empty-symbol">◌</div><strong>${esc(title)}</strong>${esc(detail)}</div>`;
const smallAct = (entity,id) => `<div class="row-actions"><button data-edit="${entity}:${Number(id)}" title="Edit">Edit</button><button data-delete="${entity}:${Number(id)}" title="Hapus atau arsipkan">✕</button></div>`;
const badge = (type) => `<span class="badge ${esc(type)}">${{income:'Pemasukan',expense:'Pengeluaran',transfer:'Transfer'}[type]||esc(type)}</span>`;
const numClass = kind => kind==='income'?'amount-pos':kind==='expense'?'amount-neg':'amount-neutral';
const moneySigned = t => (t.kind==='income'?'+':t.kind==='expense'?'-':'')+fmt(t.amount);
const kindTitle = kind => ({cash:'Tunai',bank:'Bank',ewallet:'E-Wallet',savings:'Tabungan',other:'Lainnya'}[kind]||kind);
const safeProgress = (a,b) => `<div class="progress-track"><div class="progress-fill ${pct(a,b)>=100?'over':pct(a,b)>=80?'warning':''}" style="width:${Math.min(100,pct(a,b))}%"></div></div>`;

function render(){
  for(const b of document.querySelectorAll('[data-section]'))b.classList.toggle('active',b.dataset.section===st.section);
  $('#breadcrumb-label').textContent=navNames[st.section];
  const pages={dashboard:dashboard,transactions:transactions,accounts:accounts,categories:categories,budgets:budgets,goals:goals,debts:debts,recurring:recurring,reports:reports,portfolio:portfolioPage,planner:plannerPage,wealth:wealthPage,settings:settings};
  $('#content').innerHTML=pages[st.section]();
  if(st.section==='dashboard') animateBalance();
  if(sectionHelp[st.section])$('#content').querySelector('.page-header')?.insertAdjacentHTML('afterend',contextualHelp(st.section));
  if(st.section==='portfolio') loadPortfolio();
  if(st.section==='dashboard'){void loadDashboardPortfolio();void loadDashboardWealth();}
  if(st.section==='planner') void loadPlanner();
  if(st.section==='wealth') void loadWealth();
}
function chart(){
  const trends=d().trend;
  const max=Math.max(1,...trends.flatMap(r=>[r.income,r.expense]));
  return `<div class="trend-chart">${trends.map(r=>`<div class="chart-col"><div class="bar-pair"><div title="Pemasukan ${esc(r.month)}: ${fmt(r.income)}" class="bar" style="--height:${Math.max(1,Math.round(r.income/max*100))}%"></div><div title="Pengeluaran ${esc(r.month)}: ${fmt(r.expense)}" class="bar expense" style="--height:${Math.max(1,Math.round(r.expense/max*100))}%"></div></div><span class="chart-label">${esc(new Date(r.month+'-01T12:00:00').toLocaleDateString('id-ID',{month:'short'}))}</span></div>`).join('')}</div><div class="legend"><span><i></i>Pemasukan</span><span><i class="lg-expense"></i>Pengeluaran</span></div>`;
}
function breakdown(){
  const items=[...d().expense_by_category].sort((a,b)=>b.amount-a.amount).slice(0,6);
  if(!items.length)return empty('Belum ada pengeluaran','Grafik kategori muncul setelah transaksi pertama.');
  const total=d().summary.expense||1;
  return items.map(r=>`<div class="stack-item"><div class="stack-row"><span>${esc(cat(r.category_id))}</span><b>${fmt(r.amount)}</b></div><div class="subtle">${pct(r.amount,total)}% dari total pengeluaran</div>${safeProgress(r.amount,total)}</div>`).join('');
}
function metric(tag,val,detail,icon='',cls=''){
  return `<div class="metric ${cls}"><div class="metric-tag"><span class="circle">${icon}</span>${esc(tag)}</div><div class="metric-amount" title="${fmt(val)}">${fmt(val)}</div><div class="metric-detail">${esc(detail)}</div></div>`;
}
let valuationBasis='global';
function portfolioTotals(p,basis=valuationBasis){
 const rows=p.assets.map(a=>{
  const qty=Number(a.quantity),v=a.provider_value;
  const useProvider=basis==='provider'&&v?.valid&&Number(v.quantity)===qty;
  const value=qty===0?0:useProvider?Number(v.value_idr):a.market_value_idr===null?null:Number(a.market_value_idr);
  return {asset:a,value,cost:Number(a.cost_idr),pnl:value===null?null:value-Number(a.cost_idr),source:useProvider?v.provider+' (manual)':a.quote_source||'Harga global',provider:useProvider};
 });
 const known=rows.filter(r=>r.value!==null),cost=rows.reduce((n,r)=>n+r.cost,0),value=known.reduce((n,r)=>n+r.value,0),pricedCost=known.reduce((n,r)=>n+r.cost,0);
 const pnl=value-pricedCost,liquid=Number(d().summary.balance);
 const debtNet=d().debts.reduce((sum,x)=>sum+(x.kind==='receivable'?1:-1)*Math.max(0,Number(x.amount)-Number(x.paid||0)),0);
 return {rows,cost,value,pnl,pricedCost,liquid,net:liquid+value+debtNet,realized:p.assets.reduce((n,a)=>n+Number(a.realized_idr||0),0),complete:known.length===rows.length,providerCount:rows.filter(r=>r.provider).length};
}
function valuationSummary(p){
 const t=portfolioTotals(p), signed=n=>(n>0?'+':'')+fmt(n);
 const pct=t.pricedCost? (t.pnl/t.pricedCost*100).toLocaleString('id-ID',{maximumFractionDigits:2}):null;
 const rows=t.rows.filter(r=>r.value!==null&&r.value>0);
 const colors=['#bd943f','#397ba7','#409782','#8871ae','#d28b56'];
 const total=rows.reduce((n,r)=>n+r.value,0);
 const allocation=total>0?'<div class="pf-allocation-bar" role="img" aria-label="Komposisi nilai aset diketahui">'+rows.map((r,i)=>'<span style="width:'+100*r.value/total+'%;background:'+colors[i%colors.length]+'"></span>').join('')+'</div><div class="pf-legend">'+rows.map((r,i)=>'<div><i style="background:'+colors[i%colors.length]+'"></i><span>'+esc(r.asset.name)+'</span><b>'+ (100*r.value/total).toLocaleString('id-ID',{maximumFractionDigits:1})+'%</b></div>').join('')+'</div>':'<p class="muted">Belum ada nilai aset positif yang tercatat.</p>';
 return '<section class="pf-hero"><small>'+(t.complete?'Total nilai aset':'Nilai aset diketahui (parsial)')+'</small><h2>'+fmt(t.value)+'</h2><span class="pf-change '+(t.pnl<0?'loss':'gain')+'">P/L '+signed(t.pnl)+(pct===null?'':' ('+esc(pct)+'%)')+(t.complete?'':' · parsial')+'</span><div class="pf-hero-bottom"><span>Modal kepemilikan</span><b>'+fmt(t.cost)+'</b></div></section>'+
 '<section class="pf-surface"><div class="pf-section-title">Komposisi aset <small>'+rows.length+' aset bernilai positif</small></div>'+allocation+'</section>'+
 '<details class="pf-surface pf-basis"><summary>Basis valuasi & ringkasan lainnya</summary><label class="valuation-basis-label">Basis valuasi<select data-valuation-basis><option value="global"'+(valuationBasis==='global'?' selected':'')+'>Harga pasar global</option><option value="provider"'+(valuationBasis==='provider'?' selected':'')+'>Laporan penyedia (jika tersedia)</option></select></label><div class="compact-pair"><span>Saldo likuid</span><b>'+fmt(t.liquid)+'</b></div><div class="compact-pair"><span>Untung/rugi terealisasi</span><b>'+signed(t.realized)+'</b></div><div class="compact-pair"><span>Kekayaan bersih'+(t.complete?'':' (parsial)')+'</span><b>'+fmt(t.net)+'</b></div><p class="muted">'+(valuationBasis==='provider'?'Laporan manual digunakan pada '+t.providerCount+' aset; sisanya harga pasar.':'Harga pasar terakhir tersimpan.')+' Periksa tanggal harga dan pencatatan kas. Nilai aset sudah mencakup P/L.</p></details>';
}
function bindValuation(container,callback){
 const select=container.querySelector('[data-valuation-basis]');
 if(select)select.onchange=()=>{valuationBasis=select.value==='provider'?'provider':'global';callback();};
}
async function loadDashboardPortfolio(){
 const panel=$('#dashboard-portfolio'),token=st.csrf;if(!panel)return;
 const active=()=>panel.isConnected&&st.section==='dashboard'&&st.csrf===token;
 const header=()=>panelTitle('Aset saya','<button data-section="portfolio" class="link-button">Lihat detail →</button>');
 try{
  const p=await api('/portfolio');if(!active())return;
  const t=portfolioTotals(p,'global');
  const tone=t.pnl<0?'amount-neg':t.pnl>0?'amount-pos':'amount-neutral';
  panel.innerHTML=header()+'<div class="compact-asset-total"><small>'+(t.complete?'Nilai aset tercatat':'Nilai aset diketahui (parsial)')+'</small><strong>'+fmt(t.value)+'</strong><span class="'+tone+'">Untung/rugi '+fmt(t.pnl)+(t.complete?'':' (parsial)')+'</span></div><div class="compact-pair"><span>Modal aset</span><b>'+fmt(t.cost)+'</b></div>'+
    (t.rows.filter(r=>Number(r.asset.quantity)>0).map(r=>'<div class="compact-pair"><span>'+esc(r.asset.name)+'</span><b>'+(r.value===null?'Belum dinilai':fmt(r.value))+'</b></div>').join('')||'<p class="muted">Belum ada aset.</p>')+'<p class="muted compact-note">Harga pasar tersimpan. Detail valuasi dan sumber harga tersedia di Portofolio.</p>';
 }catch(e){if(active())panel.innerHTML=header()+'<p class="muted">'+esc(e.message)+'</p>';}
}
async function loadDashboardWealth(){
 const panel=$('#dashboard-wealth'),token=st.csrf;if(!panel)return;
 const active=()=>panel.isConnected&&st.section==='dashboard'&&st.csrf===token;
 const header=()=>panelTitle('Kekayaan saya','<button class="link-button" data-section="wealth">Lihat detail →</button>');
 try{
  const w=await api('/wealth');if(!active())return;
  const c=w.current,m=w.mission, incomplete=Number(c.missing_quotes)>0,stale=Number(c.stale_quotes)>0;
  const target=Number(m?.target_idr||0),monthly=Number(m?.monthly_savings_idr||0),net=Number(c.net_worth_idr);
  const progress=target>0&&!incomplete&&!stale?Math.min(100,Math.max(0,net/target*100)):null;
  const eta=target>0&&!incomplete&&!stale?wealthProjection(target,net,monthly):null;
  const recent=(w.months||[]).slice(-3),covered=recent.length===3&&recent.every(x=>x.income_count>0&&x.expense_count>0);
  const surplus=covered?Math.round(recent.reduce((n,x)=>n+Number(x.income),0)/3)-Math.max(...recent.map(x=>Number(x.expense))):null;
  const snapshots=w.snapshots||[],last=snapshots.at(-1),first=snapshots[0];
  const growth=snapshots.length>1?last.net_worth_idr-first.net_worth_idr:null;
  panel.innerHTML=header()+'<div class="wealth-hero"><p class="kicker">KEKAYAAN BERSIH TERCATAT</p><h2>'+fmt(net)+'</h2><p>'+ (incomplete?'Valuasi belum lengkap':stale?'Harga aset perlu diperbarui':'Per '+esc(w.as_of)+' · harga pasar tersimpan')+'</p>'+
   (target>0?'<p>Target '+fmt(target)+'</p>'+(progress===null?'<p>Progres belum dapat dihitung.</p>':'<div class="progress-track"><div class="progress-fill" style="width:'+progress+'%"></div></div><p>'+progress.toFixed(2)+'% tercapai</p>'):'<p>Belum ada target kekayaan.</p>')+'</div>'+
   '<div class="compact-pair"><span>Target tabungan / bulan</span><b>'+(m?fmt(monthly):'Belum ditetapkan')+'</b></div><div class="compact-pair"><span>Estimasi surplus / bulan</span><b>'+(surplus===null?'Data belum cukup':fmt(surplus))+'</b></div>'+
   (eta===null?'':'<div class="compact-pair"><span>Estimasi target</span><b>'+(eta===0?'Tercapai':Math.floor(eta/12)+' th '+eta%12+' bln')+'</b></div>')+
   (c.unlinked_assets?'<p class="muted compact-note">Periksa pencatatan aset dan saldo agar tidak dihitung ganda.</p>':'')+
   (surplus!==null&&surplus<0?'<p class="info-box warning-box">Potensi defisit berdasarkan riwayat.</p>':'')+
   '<p class="muted compact-note">Proyeksi tanpa asumsi imbal hasil. Laporan per hari ini.</p><div class="wealth-actions"><button class="btn primary" data-section="wealth">Kelola target</button></div>';

 }catch(e){if(active())panel.innerHTML=header()+'<p class="muted">'+esc(e.message)+'</p>';}
}


let guideVisible=false,guideState={status:'new',step:0,hidden:false},guideQueue=Promise.resolve(),guideReady=false;
function guideHidden(){return guideState.hidden;}
function saveGuide(patch){
 guideState={...guideState,...patch};const payload={...guideState},token=st.csrf;
 guideQueue=guideQueue.catch(()=>{}).then(async()=>{if(token!==st.csrf||!token)return;try{await api('/preferences/guide',{method:'PUT',body:JSON.stringify(payload)});}catch(e){toast('Preferensi panduan belum tersimpan: '+e.message);}});
}
function setGuideHidden(hidden){guideVisible=!hidden;saveGuide({hidden});}
const tourSteps=[
 ['Beranda','Lihat saldo rekening, uang masuk, dan uang keluar.','dashboard','.home-balance'],
 ['Rekening','Catat tempat menyimpan uang dan saldo awal yang benar-benar dimiliki.','accounts','.page-header'],
 ['Transaksi','Catat uang masuk, keluar, atau perpindahan antar rekening sendiri.','transactions','.page-header'],
 ['Anggaran','Buat batas pengeluaran sesuai kebutuhan.','budgets','.page-header'],
 ['Kekayaan','Lihat rangkuman aset, piutang, dan utang yang sudah tercatat.','wealth','.page-header'],
 ['Menu lainnya','Fitur lainnya tersedia di menu. Panduan dapat dibuka ulang dari Pengaturan.','dashboard','.home-shortcuts']
];
function clearTourHighlight(){document.querySelectorAll('.tour-highlight').forEach(el=>el.classList.remove('tour-highlight'));}
function closeTour(){clearTourHighlight();const dialog=$('#guide-dialog');if(dialog?.open)dialog.close();}
function showTour(index){
 if(!st.csrf||!st.data)return;
 const i=Math.max(0,Math.min(tourSteps.length-1,index)),step=tourSteps[i];
 st.section=step[2];st.filter='';$('#mobile-drawer').classList.add('hidden');render();
 clearTourHighlight();const target=$('#content').querySelector(step[3]);target?.classList.add('tour-highlight');target?.scrollIntoView({block:'center',behavior:'auto'});
 const dialog=$('#guide-dialog');$('#guide-title').textContent=step[0];$('#guide-description').textContent=step[1];$('#guide-count').textContent='Langkah '+(i+1)+' dari '+tourSteps.length;$('#guide-progress').value=i+1;$('#guide-prev').disabled=i===0;$('#guide-next').textContent=i===tourSteps.length-1?'Selesai':'Lanjut';
 saveGuide({status:'active',step:i});if(!dialog.open)dialog.show();
}
function finishTour(status){saveGuide({status});closeTour();st.section='dashboard';render();window.scrollTo(0,0);}
async function initGuide(){
 const token=st.csrf;guideReady=false;guideVisible=false;
 try{const state=await api('/preferences/guide');if(token!==st.csrf)return;guideState=state;guideReady=true;if(st.data&&st.section==='dashboard')render();
 // Tutorial is opt-in; an unfinished session can be restarted from Help.
 }catch(e){if(token===st.csrf)toast('Preferensi panduan tidak dapat dimuat. Panduan tetap bisa dibuka manual.');}
}
function onboarding(){
 const x=d(),hasAccount=x.accounts.some(a=>!a.archived);
 const steps=[
  [hasAccount,'Tambahkan rekening & saldo awal','Masukkan uang tunai, bank atau dompet digital beserta saldo yang sudah dimiliki.','accounts'],
  [x.transactions.length>0||x.trend.some(m=>Number(m.income)>0||Number(m.expense)>0),'Catat uang masuk atau keluar','Gunakan tombol + untuk mencatat transaksi sehari-hari.','transactions'],
  [x.budgets.length>0,'Buat anggaran bulan ini','Tentukan batas pengeluaran per kategori.','budgets'],
  [x.goals.length>0,'Buat target tabungan','Catat tujuan dan nominal yang ingin dikumpulkan.','goals']
 ];
 const count=steps.filter(x=>x[0]).length;
 if(!guideVisible&&(guideHidden()||count===steps.length))return '<button class="btn ghost sm guide-reopen" data-guide="tour">? Panduan penggunaan</button>';
 return '<section class="panel guide-card"><div class="panel-head"><div><p class="kicker">MULAI DI SINI</p><h2>Siapkan pencatatan keuangan</h2></div><div class="guide-actions"><button class="link-button" data-guide="tour">Tutorial</button><button class="link-button" data-guide="hide">Sembunyikan</button></div></div><p class="muted">Empat langkah sederhana. Status mengikuti catatan yang tersedia pada bulan pilihan.</p><div class="guide-progress"><span>'+count+' dari '+steps.length+' langkah terdeteksi</span><div class="progress-track"><div class="progress-fill" style="width:'+count/steps.length*100+'%"></div></div></div>'+steps.map(([done,label,desc,section])=>'<button class="guide-step" data-section="'+section+'"><span class="guide-check '+(done?'done':'')+'">'+(done?'✓':'○')+'</span><span><b>'+esc(label)+'</b><small>'+esc(desc)+'</small></span><span aria-hidden="true">›</span></button>').join('')+'</section>';
}
const sectionHelp={
 accounts:'Rekening adalah tempat uang disimpan, misalnya tunai, bank atau dompet digital. Saldo awal adalah jumlah sebelum mulai mencatat.',
 transactions:'Catat pemasukan dan pengeluaran yang benar-benar terjadi. Gunakan transfer jika uang hanya berpindah antar rekening sendiri.',
 budgets:'Anggaran membatasi pengeluaran per kategori dalam bulan yang dipilih. Membuat anggaran tidak memindahkan uang.',
 goals:'Target membantu mencatat tujuan tabungan. Setoran target adalah catatan kemajuan; periksa apakah perpindahan uang juga sudah dicatat.',
 debts:'Utang adalah uang yang harus dibayar; piutang adalah uang yang harus diterima. Catat pembayaran untuk memperbarui sisanya.',
 recurring:'Gunakan untuk transaksi rutin. Aplikasi memproses catatan yang jatuh tempo ketika sesi dibuka.',
 categories:'Kategori mengelompokkan pemasukan dan pengeluaran agar laporan mudah dibaca.',
 portfolio:'Catat aset yang sudah dimiliki atau sudah dilepas di luar aplikasi. Harga pasar hanya referensi pencatatan, bukan transaksi jual beli. Ketuk aset untuk melihat harga, grafik dan riwayat.',
 wealth:'Kekayaan bersih adalah saldo rekening ditambah nilai aset dan piutang, dikurangi utang. Nilainya bisa belum lengkap jika harga aset belum tersedia.',
 planner:'Simulasikan pemasukan, pengeluaran dan cadangan. Mode otomatis memakai riwayat; mode manual memakai angka yang dimasukkan. Tidak mengubah saldo.',
 reports:'Lihat rangkuman catatan berdasarkan periode yang dipilih.',
 settings:'Atur keamanan sesi dan unduh cadangan. Cadangan berisi data pribadi.'
};
function contextualHelp(section){const hint=sectionHelp[section];return hint?'<details class="context-help"><summary>Cara menggunakan halaman ini</summary><p>'+esc(hint)+'</p></details>':'';}

function homeHint(x){
 if(guideHidden())return '';
 const accounts=x.accounts.filter(a=>!a.archived);
 const hasActivity=x.transactions.length>0||x.trend.some(m=>Number(m.income)||Number(m.expense));
 let hint=null;
 if(!accounts.length)hint=['Mulai dari rekening','Catat tempat uangmu disimpan.','accounts','Tambah rekening'];
 else if(!hasActivity)hint=['Sudah mencatat uang hari ini?','Mulai dari satu transaksi yang sudah terjadi.','transactions','Catat transaksi'];
 else if(!x.budgets.length)hint=['Bikin batas pengeluaran','Anggaran membantu melihat sisa jatah belanja bulan ini.','budgets','Lihat anggaran'];
 else if(!x.goals.length)hint=['Punya tujuan tabungan?','Catat target supaya kemajuannya mudah dilihat.','goals','Buat target'];
 if(!hint)return '';
 return '<aside class="home-hint"><div><b>'+esc(hint[0])+'</b><p>'+esc(hint[1])+'</p><button class="link-button" data-section="'+hint[2]+'">'+esc(hint[3])+' ›</button></div><button type="button" class="hint-close" data-guide="hide" aria-label="Sembunyikan petunjuk">×</button></aside>';
}
function dashboard(){
 const x=d(),s=x.summary,net=s.income-s.expense,accountsOpen=x.accounts.filter(a=>!a.archived);
 const recent=x.transactions.slice(0,4).map(t=>`<div class="home-tx"><div class="home-tx-icon ${esc(t.kind)}">${t.kind==='income'?'↙':t.kind==='expense'?'↗':'⇄'}</div><div class="home-tx-name"><b>${esc(t.payment_id?t.note:t.kind==='transfer'?'Transfer':cat(t.category_id))}</b><small>${esc(dateLabel(t.tx_date))} · ${esc(acct(t.account_id))}</small></div><strong class="${numClass(t.kind)}">${esc(moneySigned(t))}</strong></div>`).join('');
 const shortcut=(section,label,path)=>'<button data-section="'+section+'"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg></span>'+label+'</button>';
 return `<header class="home-welcome"><div><small>${esc(monthLong(st.month))}</small><h1>Uangmu, hari ini.</h1></div><button class="home-help" data-guide="tour" aria-label="Panduan penggunaan">?</button></header><div class="home-dashboard experience-home">
 <section class="home-balance"><div class="home-balance-top"><span>Total saldo rekening</span><button data-section="accounts" class="home-balance-link">Detail ›</button></div><h2>${fmt(s.balance)}</h2><p>${accountsOpen.length} rekening aktif</p><div class="home-flow"><div><small>↙ Uang masuk</small><b>${fmt(s.income)}</b></div><div><small>↗ Uang keluar</small><b>${fmt(s.expense)}</b></div></div><div class="home-net"><span>Selisih bulan ini</span><b>${fmt(net)}</b></div></section>
 <section class="home-shortcuts" aria-label="Akses cepat">${shortcut('accounts','Rekening','M3 6h18v14H3z M3 10h18 M16 15h3')}${shortcut('budgets','Anggaran','M4 19V5h16v14z M8 9h8 M8 13h5')}${shortcut('goals','Tabungan','M12 3v18 M3 12h18 M5 5l14 14 M19 5 5 19')}${shortcut('portfolio','Aset','M4 18V6 M4 18h16 M7 14l5-5 4 3 4-6')}</section>
 <div class="home-hint-slot">${homeHint(x)}</div>
 <section class="panel home-recent">${panelTitle('Aktivitas terbaru','<button data-section="transactions" class="link-button">Lihat semua ›</button>')}${recent||'<div class="home-empty"><p>Belum ada transaksi bulan ini.</p><button class="btn primary" data-new="transaction">Catat transaksi</button></div>'}</section>
 <section class="panel home-wealth" id="dashboard-wealth"><h2>Kekayaan saya</h2><div class="home-skeleton" role="status" aria-label="Memuat ringkasan kekayaan"><i></i><i></i></div></section>
 <section class="panel dashboard-portfolio home-portfolio" id="dashboard-portfolio"><h2>Aset saya</h2><div class="home-skeleton" role="status" aria-label="Memuat ringkasan aset"><i></i><i></i></div></section>
 <section class="panel home-chart">${panelTitle('Uang masuk & keluar')}${chart()}</section>
 <section class="panel home-categories">${panelTitle('Pengeluaran terbesar')}${breakdown()}</section>
 <section class="panel home-accounts">${panelTitle('Rekening & saldo','<button data-section="accounts" class="link-button">Kelola ›</button>')}${accountsOpen.length?accountsOpen.map(a=>`<div class="summary-strip"><span>${esc(a.name)}<small class="muted"> · ${esc(kindTitle(a.kind))}</small></span><b>${fmt(a.balance)}</b></div>`).join(''):empty('Belum ada rekening')}</section></div>`;
}
function tableTransactions(items, editable=true){
 if(!items.length)return empty('Belum ada transaksi di bulan ini');
 return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Transaksi</th><th>Tanggal</th><th>Jenis</th><th>Nominal</th>${editable?'<th></th>':''}</tr></thead><tbody>${items.map(t=>`<tr><td><div class="record-name">${esc(t.payment_id?t.note:(t.kind==='transfer'?'Transfer '+acct(t.account_id)+' → '+acct(t.to_account_id):cat(t.category_id)))}</div><div class="record-note">${esc(t.payment_id?acct(t.account_id):(t.note||acct(t.account_id)))}${t.payment_id?' · pembayaran hutang/piutang':''}</div></td><td class="subtle">${dateLabel(t.tx_date)}</td><td>${badge(t.kind)}</td><td class="${numClass(t.kind)}">${esc(moneySigned(t))}</td>${editable?`<td>${t.payment_id?'<span class="subtle">Terkunci</span>':smallAct('transaction',t.id)}</td>`:''}</tr>`).join('')}</tbody></table></div>`;
}
function transactions(){
 const list=d().transactions.filter(t=>[t.note,cat(t.category_id),acct(t.account_id),String(t.amount)].join(' ').toLowerCase().includes(st.filter.toLowerCase()));
 return titleBlock('Daftar transaksi',`Riwayat ${monthLong(st.month)}. Menampilkan ${d().transactions.length} dari ${d().transaction_count} transaksi bulan ini.`,'TRANSAKSI',addBtn('transaction','Transaksi baru'))+
 `<div class="panel"><div class="search-row"><input class="search-input" id="filter-transaction" type="search" placeholder="Cari catatan, kategori, nominal..." value="${esc(st.filter)}"><div class="subtle">Maksimal 400 transaksi terbaru per bulan</div></div><div id="transaction-table">${tableTransactions(list)}</div></div>`;
}
function accounts(){
 const list=d().accounts;
 return titleBlock('Akun & saldo','Kelola kas tunai, rekening, e-wallet, dan tabungan.','REKENING / WALLET',addBtn('account','Tambah akun'))+
 `<div class="info-box">Saldo dihitung otomatis: saldo awal + pemasukan - pengeluaran ± transfer. Mengarsipkan akun tidak menghapus riwayatnya.</div><div class="card-grid">${list.map(a=>`<div class="small-card"><div class="icon-box">▣</div><h3>${esc(a.name)} ${a.archived?'<span class="badge">Arsip</span>':''}</h3><div class="meta">${esc(kindTitle(a.kind))} · Saldo awal ${fmt(a.opening_balance)}</div><div class="big">${fmt(a.balance)}</div><div class="actions-bottom"><button class="btn ghost sm" data-edit="account:${a.id}">Edit ${a.archived?' / Aktifkan':''}</button><button class="btn ${a.archived?'ghost':'danger'} sm" data-delete="account:${a.id}">${a.archived?'Arsip':'Arsipkan'}</button></div></div>`).join('')}</div>`;
}
function categories(){
 const cs=d().categories;
 return titleBlock('Kategori transaksi','Atur jenis pemasukan dan pengeluaran.','KATEGORI',addBtn('category','Buat kategori'))+
 `<div class="grid-2">${['income','expense'].map(k=>`<div class="panel">${panelTitle(k==='income'?'Kategori pemasukan':'Kategori pengeluaran')}${cs.filter(c=>c.kind===k).map(c=>`<div class="summary-strip"><div>${esc(c.name)} ${c.archived?'<span class="badge">Arsip</span>':''}</div>${smallAct('category',c.id)}</div>`).join('')||empty('Kosong')}</div>`).join('')}</div>`;
}
function budgets(){
 const list=d().budgets;
 const expense=d().summary.expense;
 return titleBlock('Kontrol anggaran',`Batas belanja kategori untuk ${monthLong(st.month)}.`,'BUDGET BULANAN',addBtn('budget','Tambah budget'))+
 `<div class="info-box">Budget mengikuti bulan yang dipilih di bagian atas. Persentase pengeluaran dihitung dari transaksi aktual pada kategori tersebut.</div><div class="card-grid">${list.length?list.map(b=>`<div class="small-card"><div class="stack-row"><strong>${esc(cat(b.category_id))}</strong><span class="badge ${b.spent>b.amount?'expense':'income'}">${pct(b.spent,b.amount)}%</span></div><div class="big">${fmt(b.spent)}</div><div class="meta">Dari batas ${fmt(b.amount)}</div>${safeProgress(b.spent,b.amount)}<div class="meta">Sisa anggaran: ${fmt(b.amount-b.spent)}</div><div class="actions-bottom">${smallAct('budget',b.id)}</div></div>`).join(''):empty('Belum ada budget','Buat batas pengeluaran untuk kategori pilihan.')}</div><div class="panel" style="margin-top:18px"><div class="summary-strip"><span>Jumlah pengeluaran seluruh kategori</span><b>${fmt(expense)}</b></div><div class="summary-strip"><span>Total anggaran yang diset</span><b>${fmt(list.reduce((n,b)=>n+b.amount,0))}</b></div></div>`;
}
function goals(){
 return titleBlock('Target keuangan','Rencanakan tabungan dan pantau progres setoran.','SAVING GOALS',addBtn('goal','Target baru'))+
 `<div class="info-box">Setoran target hanya mencatat progres tujuan, tidak memotong saldo akun. Catat transfer ke tabungan secara terpisah bila uang benar-benar dipindahkan.</div><div class="card-grid">${d().goals.length?d().goals.map(g=>`<div class="small-card"><div class="icon-box">◎</div><h3>${esc(g.name)}</h3><div class="meta">Terkumpul</div><div class="big">${fmt(g.saved)}</div><div class="stack-row"><span class="meta">Target ${fmt(g.target)}</span><b>${pct(g.saved,g.target)}%</b></div>${safeProgress(g.saved,g.target)}<div class="actions-bottom"><button class="btn light sm" data-deposit="${g.id}">+ Setoran</button><button class="btn ghost sm" data-edit="goal:${g.id}">Edit</button><button class="btn danger sm" data-delete="goal:${g.id}">✕</button></div></div>`).join(''):empty('Belum ada target','Bikin tujuan baru, misalnya dana darurat.')}</div>`;
}
function debts(){
 const list=d().debts;
 const owing=list.filter(x=>x.kind==='debt').reduce((s,x)=>s+Math.max(0,x.amount-x.paid),0);
 const receivable=list.filter(x=>x.kind==='receivable').reduce((s,x)=>s+Math.max(0,x.amount-x.paid),0);
 return titleBlock('Hutang & piutang','Pantau siapa harus bayar, dan siapa yang harus dibayar.','KEWAJIBAN',addBtn('debt','Tambah catatan'))+
 `<div class="metrics">${metric('Sisa hutang',owing,'Yang perlu kamu bayar','↘')}${metric('Sisa piutang',receivable,'Yang perlu kamu terima','↗')}</div><div class="info-box">Mencatat hutang/piutang tidak otomatis mengubah saldo. Saat mencatat pembayarannya, saldo akun dan riwayat transaksi berubah otomatis.</div><div class="card-grid">${list.length?list.map(x=>`<div class="small-card"><div class="stack-row"><span class="badge ${x.kind==='debt'?'expense':'income'}">${x.kind==='debt'?'Hutang':'Piutang'}</span><span class="subtle">${x.due_date?'Tenggat '+dateLabel(x.due_date):'Tanpa tenggat'}</span></div><h3>${esc(x.person)}</h3><div class="big">${fmt(x.amount-x.paid)}</div><div class="meta">Sisa dari ${fmt(x.amount)} · Terbayar ${fmt(x.paid)}</div>${safeProgress(x.paid,x.amount)}${x.note?`<p class="subtle">${esc(x.note)}</p>`:''}<div class="actions-bottom">${x.amount>x.paid?`<button class="btn light sm" data-pay="${x.id}">+ Pembayaran</button>`:''}<button class="btn ghost sm" data-edit="debt:${x.id}">Edit</button><button class="btn danger sm" data-delete="debt:${x.id}">✕</button></div></div>`).join(''):empty('Belum ada hutang atau piutang')}</div>`;
}
function recurring(){
 return titleBlock('Transaksi berulang','Buat transaksi rutin otomatis ketika aplikasi dibuka.','RECURRING',`${addBtn('recurring','Jadwal baru')}<button class="btn ghost" id="process-recurring">↻ Proses sekarang</button>`)+
 `<div class="info-box warning-box">Jadwal diproses saat kamu membuka dan login ke aplikasi atau menekan "Proses sekarang". Tidak berjalan setiap hari ketika aplikasi tidak diakses. Maksimal 24 kejadian tertunda per jadwal setiap pemrosesan.</div><div class="panel">${d().recurring.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Transaksi</th><th>Jumlah</th><th>Interval</th><th>Berikutnya</th><th>Status</th><th></th></tr></thead><tbody>${d().recurring.map(r=>`<tr><td><div class="record-name">${esc(r.note||cat(r.category_id))}</div><div class="record-note">${esc(acct(r.account_id))}</div></td><td class="${numClass(r.kind)}">${fmt(r.amount)}</td><td>${({weekly:'Mingguan',monthly:'Bulanan',yearly:'Tahunan'}[r.interval]||'')}</td><td>${dateLabel(r.next_date)}</td><td><span class="badge ${r.active?'income':''}">${r.active?'Aktif':'Nonaktif'}</span></td><td>${smallAct('recurring',r.id)}</td></tr>`).join('')}</tbody></table></div>`:empty('Belum ada jadwal berulang')}</div>`;
}
function reports(){
 const x=d(),s=x.summary,net=s.income-s.expense;
 const rate=s.income>0?Math.round(net/s.income*100):0;
 return titleBlock('Laporan keuangan',`Rangkuman arus kas ${monthLong(st.month)}.`,'FINANCIAL REPORT')+
 `<div class="metrics">${metric('Pemasukan',s.income,'Bulan laporan','↗')}${metric('Pengeluaran',s.expense,'Bulan laporan','↘')}${metric('Net cashflow',net,'Pemasukan − pengeluaran','⇌')}${metric('Saldo keseluruhan',s.balance,'Semua akun','▣')}</div><div class="grid-2"><div class="panel">${panelTitle('Tren enam bulan')}${chart()}</div><div class="panel">${panelTitle('Ringkasan laporan')}<div class="summary-strip"><span>Jumlah transaksi bulan ini</span><b>${x.transaction_count}</b></div><div class="summary-strip"><span>Cashflow bersih</span><b class="${net>=0?'amount-pos':'amount-neg'}">${fmt(net)}</b></div><div class="summary-strip"><span>Rasio sisa pemasukan</span><b>${rate}%</b></div><div class="summary-strip"><span>Kategori pengeluaran aktif</span><b>${x.expense_by_category.filter(c=>c.category_id).length}</b></div></div></div><section class="panel">${panelTitle('Rincian pengeluaran per kategori')}${breakdown()}</section>`;
}
function settings(){
 return titleBlock('Pengaturan','Kelola keamanan dan cadangan data pribadi.','SETTINGS')+'<section class="panel guide-card"><h2>Butuh panduan?</h2><p class="muted">Buka kembali langkah persiapan dan pengenalan fitur.</p><button class="btn ghost" data-guide="tour">Jalankan tutorial</button></section>'+
 `<div class="panel narrow"><h2>Data & keamanan</h2><p class="muted">Semua catatan ada di database Neon PostgreSQL. Kode GitHub tidak berisi password atau koneksi database.</p><div class="summary-strip"><div><b>Cadangan JSON</b><div class="subtle">Unduh seluruh isi database tanpa Excel/Spreadsheet.</div></div><button class="btn ghost sm" id="download-backup">Unduh backup</button></div><div class="summary-strip"><div><b>Keamanan akun</b><div class="subtle">Ganti APP_PASSWORD melalui Environment Variables Vercel.</div></div><span class="badge income">Login aktif</span></div><div class="summary-strip"><div><b>Keluar dari akun</b><div class="subtle">Hapus sesi login pada perangkat ini.</div></div><button class="btn danger sm" id="logout">Logout</button></div></div><div class="info-box warning-box" style="margin-top:20px">Penting: file backup JSON berisi riwayat keuangan pribadi. Simpan secara aman. Backup belum memiliki tombol restore otomatis. Hindari mengunggahnya ke GitHub publik.</div>`;
}
function monthLong(m){ return new Date(m+'-01T12:00:00').toLocaleDateString('id-ID',{month:'long',year:'numeric'}); }

function input(name,label,type,value='',attrs=''){
 return `<div class="field"><label for="f-${esc(name)}">${esc(label)}</label><input id="f-${esc(name)}" name="${esc(name)}" type="${type}" ${attrs} value="${esc(value??'')}"></div>`;
}
function select(name,label,choices,value='',attrs=''){
 return `<div class="field"><label for="f-${esc(name)}">${esc(label)}</label><select name="${esc(name)}" id="f-${esc(name)}" ${attrs}>${choices.map(([v,l])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(l)}</option>`).join('')}</select></div>`;
}
function textArea(name,label,value=''){
 return `<div class="field"><label for="f-${esc(name)}">${esc(label)}</label><textarea id="f-${esc(name)}" name="${esc(name)}" maxlength="240">${esc(value)}</textarea></div>`;
}
const amountInput=(name,label,value=0,allowZero=false) => input(name,label,'number',value,`step="1" min="${allowZero?0:1}" max="10000000000000" required`);
const dateInput=(name,label,value)=>input(name,label,'date',value||jakarta(),'required');
const accountOpts=()=>d().accounts.filter(x=>!x.archived).map(a=>[a.id,a.name]);
const categoryOpts=(kind)=>d().categories.filter(c=>!c.archived&&c.kind===kind).map(c=>[c.id,c.name]);
const selectAccount=(name,value,label='Akun')=>select(name,label,accountOpts(),value,'required');
const selectCat=(name,kind,value)=>select(name,'Kategori',categoryOpts(kind),value,'required');

function fields(entity,obj={}){
 const o=obj;
 if (entity==='transaction' || entity==='recurring') {
  const kind=o.kind||'expense';
  const catType=kind==='income'?'income':'expense';
  const html=`${select('kind','Jenis transaksi',[['expense','Pengeluaran'],['income','Pemasukan'],['transfer','Transfer antar akun']],kind,'required')}
  ${amountInput('amount','Nominal (Rp)',o.amount||'')}
  ${selectAccount('account_id',o.account_id,'Akun asal / digunakan')}
  <div id="extra-transfer" ${kind!=='transfer'?'hidden':''}>${selectAccount('to_account_id',o.to_account_id,'Akun tujuan')}</div>
  <div id="extra-category" ${kind==='transfer'?'hidden':''}>${selectCat('category_id',catType,o.category_id)}</div>
  ${entity==='transaction'?dateInput('tx_date','Tanggal',o.tx_date):`${select('interval','Frekuensi',[['weekly','Mingguan'],['monthly','Bulanan'],['yearly','Tahunan']],o.interval||'monthly')}${dateInput('next_date','Jalankan mulai',o.next_date)}${select('active','Status',[['true','Aktif'],['false','Nonaktif']],String(o.active??true))}`}
  ${textArea('note','Catatan',o.note)}`;
  return html;
 }
 if(entity==='account')return `${input('name','Nama akun','text',o.name,'required maxlength="90"')}${select('kind','Jenis akun',[['cash','Tunai'],['bank','Bank'],['ewallet','E-wallet'],['savings','Tabungan'],['other','Lainnya']],o.kind||'cash')}${input('opening_balance','Saldo awal (Rp)','number',o.opening_balance??0,'step="1" required')}${o.archived?select('archived','Status arsip',[['true','Diarsipkan'],['false','Aktifkan kembali']],'true'):''}`;
 if(entity==='category')return `${input('name','Nama kategori','text',o.name,'required maxlength="70"')}${select('kind','Jenis kategori',[['expense','Pengeluaran'],['income','Pemasukan']],o.kind||'expense',o.id?'disabled':'')}${o.archived?select('archived','Status arsip',[['true','Diarsipkan'],['false','Aktifkan kembali']],'true'):''}`;
 if(entity==='budget')return `${selectCat('category_id','expense',o.category_id)}${input('month','Bulan','month',o.month||st.month,'required')}${amountInput('amount','Batas budget (Rp)',o.amount||'')}`;
 if(entity==='goal')return `${input('name','Nama target','text',o.name,'required maxlength="100"')}${amountInput('target','Target nominal (Rp)',o.target||'')}`;
 if(entity==='goal_deposit')return `${select('goal_id','Target',d().goals.map(g=>[g.id,g.name]),o.goal_id)}${amountInput('amount','Setoran (Rp)','')}${dateInput('deposit_date','Tanggal')}${textArea('note','Catatan')}`;
 if(entity==='debt')return `${select('kind','Jenis',[['debt','Hutang (harus dibayar)'],['receivable','Piutang (harus diterima)']],o.kind||'debt')}${input('person','Nama orang / pihak','text',o.person,'required maxlength="110"')}${amountInput('amount','Total nilai (Rp)',o.amount||'')}${input('due_date','Tanggal jatuh tempo (opsional)','date',o.due_date||'')}${textArea('note','Catatan',o.note)}`;
 if(entity==='debt_payment')return `${select('debt_id','Hutang / piutang',d().debts.map(x=>[x.id,`${x.person} · sisa ${fmt(x.amount-x.paid)}`]),o.debt_id)}${selectAccount('account_id',o.account_id,'Akun untuk bayar / terima')}${amountInput('amount','Jumlah pembayaran (Rp)','')}${dateInput('paid_date','Tanggal')}`;
 return '';
}
function updateTxnFields(){
 const f=$('#modal-form');if(!f || !(st.modal?.entity==='transaction'||st.modal?.entity==='recurring'))return;
 const kind=f.elements.kind.value,trans=kind==='transfer';
 $('#extra-transfer').hidden=!trans;$('#extra-category').hidden=trans;
 const t=f.elements.to_account_id,catEl=f.elements.category_id;
 t.required=trans;catEl.required=!trans;
 if(!trans){
   const old=catEl.value;
   catEl.innerHTML=categoryOpts(kind).map(([v,l])=>`<option value="${v}" ${String(v)===old?'selected':''}>${esc(l)}</option>`).join('');
 }
}
function modalOpen(entity,obj={},id=null){
 if(!d().accounts.length && ['transaction','debt_payment','recurring'].includes(entity))return toast('Tambahkan akun terlebih dahulu.');
 st.modal={entity,id};
 const name={transaction:'transaksi',account:'akun',category:'kategori',budget:'budget',goal:'target',goal_deposit:'setoran target',debt:'hutang / piutang',debt_payment:'pembayaran',recurring:'transaksi berulang'}[entity]||entity;
 $('#modal-title').textContent=id?'Ubah '+name:'Tambah '+name;
 $('#modal-fields').innerHTML=fields(entity,obj);
 $('#modal-error').textContent='';
 $('#modal').showModal();
 if(['transaction','recurring'].includes(entity))updateTxnFields();
}
function modalClose(){$('#modal').close();st.modal=null;}
async function submitModal(ev){
 ev.preventDefault();const meta=st.modal;if(!meta)return;
 const form=ev.target;const data=Object.fromEntries(new FormData(form));
 if(meta.id)data.id=meta.id;
 if(meta.entity==='category' && meta.id)data.kind=find('categories',meta.id).kind; // field is disabled on edits
 if(meta.entity==='transaction'||meta.entity==='recurring'){
    if(data.kind==='transfer')delete data.category_id;
    else delete data.to_account_id;
    if(meta.entity==='recurring')data.active=data.active==='true';
 }
 if(data.archived!==undefined)data.archived=data.archived==='true';
 const btn=form.querySelector('[type=submit]');if(btn.disabled)return;btn.disabled=true;const buttonText=btn.textContent;btn.textContent='Menyimpan...';$('#modal-error').textContent='';
 try{await api('/command',{method:'POST',body:JSON.stringify({entity:meta.entity,action:meta.id?'update':'create',data})});modalClose();toast('Data berhasil disimpan.');await load();}
 catch(e){$('#modal-error').textContent=e.message;}finally{btn.disabled=false;btn.textContent=buttonText;}
}
async function removeEntity(entity,id){
 const target=find(({transaction:'transactions',account:'accounts',category:'categories',budget:'budgets',goal:'goals',debt:'debts',recurring:'recurring'})[entity],id);
 if(!target)return;
 if(entity==='account'&&target.archived)return toast('Akun sudah diarsipkan. Gunakan Edit untuk mengaktifkannya.');
 if(entity==='category'&&target.archived)return toast('Kategori sudah diarsipkan. Gunakan Edit untuk mengaktifkannya.');
 const msg=entity==='debt'?'Menghapus catatan hutang/piutang akan menghapus pembayaran dan transaksi kas terkait. Yakin?':entity==='goal'?'Hapus target dan seluruh riwayat setorannya?': ['category','account'].includes(entity)?'Arsipkan data ini? Riwayat lama tetap tersimpan.':'Hapus data ini?';
 if(!confirm(msg))return;
 try{await api('/command',{method:'POST',body:JSON.stringify({entity,action:'delete',data:{id}})});toast('Perubahan berhasil disimpan.');await load();}
 catch(e){toast(e.message);}
}
function download(name,data){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}

function publicView(view){
  const landing=$('#v6-landing'),auth=$('#v6-auth'),login=$('#v6-login'),register=$('#v6-register');
  if(!landing||!auth||!login||!register)return;
  const isLanding=view==='landing',isRegister=view==='register';
  landing.classList.toggle('hidden',!isLanding);auth.classList.toggle('hidden',isLanding);
  login.classList.toggle('hidden',isRegister);register.classList.toggle('hidden',!isRegister);
  $('#login-password').value='';$('#login-password').type='password';
  const toggle=document.querySelector('[data-password="login-password"]');if(toggle){toggle.textContent='Lihat';toggle.setAttribute('aria-pressed','false');}
  $('#login-error').textContent='';
  window.scrollTo(0,0);
}
window.addEventListener('DOMContentLoaded',async()=>{
  document.querySelectorAll('[data-auth]').forEach(button=>button.addEventListener('click',()=>publicView(button.dataset.auth)));
  document.querySelectorAll('[data-password]').forEach(button=>button.addEventListener('click',()=>{const input=document.getElementById(button.dataset.password);const reveal=input.type==='password';input.type=reveal?'text':'password';button.textContent=reveal?'Sembunyikan':'Lihat';button.setAttribute('aria-pressed',String(reveal));}));
  initBeta();
  try{initExperience();}catch(err){console.warn('Optional interface controls unavailable',err);}

  const demo=$('.v6-demo');
  if(demo){
    const controls=document.createElement('div');controls.className='v6-demo-controls';
    const label=document.createElement('span');label.textContent='Periode contoh';controls.append(label);
    const periods={'7 hari':[34,67,43,76,58,90],'30 hari':[46,30,70,48,90,53],'90 hari':[27,45,55,49,73,94]};
    Object.entries(periods).forEach(([name,values])=>{
      const button=document.createElement('button');button.type='button';button.textContent=name;button.setAttribute('aria-pressed',String(name==='30 hari'));
      button.addEventListener('click',()=>{
        controls.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
        demo.querySelectorAll('.v6-bars i').forEach((bar,i)=>bar.style.setProperty('--h',values[i]+'%'));
        demo.querySelector('.v6-demo-chart small').textContent='Data ilustrasi · '+name;
      });controls.append(button);
    });
    demo.querySelector('.v6-demo-chart').prepend(controls);
  }

  $('#month-picker').value=st.month;
  $('#guide-prev').onclick=()=>showTour(guideState.step-1);
  $('#guide-next').onclick=()=>guideState.step===tourSteps.length-1?finishTour('done'):showTour(guideState.step+1);
  $('#guide-skip').onclick=()=>finishTour('skipped');
  $('#guide-dialog').addEventListener('cancel',e=>{e.preventDefault();finishTour('skipped');});
  $('#login-form').addEventListener('submit',async e=>{
    e.preventDefault();if($('#login-mode').value==='beta'){await betaLogin(e.target);return;}const btn=e.target.querySelector('button[type="submit"]');if(btn.disabled)return;btn.disabled=true;
    $('#login-error').textContent='';
    try{
      const data=await api('/auth/login',{method:'POST',body:JSON.stringify({username:$('#login-name').value,password:$('#login-password').value})});
      st.csrf=data.csrf;st.user=data.username;$('#login-password').value='';await enter();
    } catch(err){$('#login-error').textContent=err.message;}finally{btn.disabled=false;}
  });
  $('#month-picker').addEventListener('change',e=>{if(e.target.value){st.month=e.target.value;st.filter='';load();}});
  $('#quick-add').addEventListener('click',()=>{if(st.csrf&&st.data)modalOpen('transaction');});
  $('#mobile-add').addEventListener('click',()=>{if(st.csrf&&st.data)modalOpen('transaction');});
  $('#mobile-menu').addEventListener('click',()=>$('#mobile-drawer').classList.toggle('hidden'));
  $('#drawer-close').addEventListener('click',()=>$('#mobile-drawer').classList.add('hidden'));
  $('#mobile-drawer').addEventListener('click',e=>{if(e.target.id==='mobile-drawer')$('#mobile-drawer').classList.add('hidden');});
  document.body.addEventListener('click',async e=>{
    const target=e.target.closest('button');if(!target || target.disabled)return;
    if(target.dataset.guide){if(target.dataset.guide==='tour'){showTour(guideState.status==='active'?guideState.step:0);return;}setGuideHidden(target.dataset.guide==='hide');st.section='dashboard';render();return;}
    if(target.dataset.section){if(!st.csrf||!st.data||!Object.prototype.hasOwnProperty.call(navNames,target.dataset.section))return;if($('#guide-dialog')?.open){saveGuide({status:'skipped'});closeTour();}st.section=target.dataset.section;st.filter='';$('#mobile-drawer').classList.add('hidden');render();window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}
    if(target.dataset.new)modalOpen(target.dataset.new,target.dataset.new==='budget'?{month:st.month}:{});
    if(target.dataset.edit){const [entity,id]=target.dataset.edit.split(':'); const prop={transaction:'transactions',account:'accounts',category:'categories',budget:'budgets',goal:'goals',debt:'debts',recurring:'recurring'}[entity]; modalOpen(entity,find(prop,id),Number(id));}
    if(target.dataset.delete){const [entity,id]=target.dataset.delete.split(':');target.disabled=true;try{await removeEntity(entity,Number(id));}finally{target.disabled=false;}}
    if(target.dataset.deposit)modalOpen('goal_deposit',{goal_id:target.dataset.deposit});
    if(target.dataset.pay)modalOpen('debt_payment',{debt_id:target.dataset.pay});
    if(target.id==='retry-load')load();
    if(target.id==='process-recurring'){
      target.disabled=true;try{const res=await api('/recurring/process',{method:'POST'});toast(res.processed?`${res.processed} transaksi rutin diproses.`:'Semua jadwal sudah diproses.');await load();}catch(err){toast(err.message)}finally{target.disabled=false;}
    }
    if(target.id==='logout'){
      try{await api('/auth/logout',{method:'POST'});showAuth();}catch(err){toast(err.message)}
    }
    if(target.id==='download-backup'){
      try{const data=await api('/backup');download(`keuangan-mandiri-${jakarta()}.json`,data);}catch(err){toast(err.message)}
    }
  });
  $('#content').addEventListener('input',e=>{
    if(e.target.id==='filter-transaction'){
      st.filter=e.target.value;
      $('#transaction-table').innerHTML=tableTransactions(d().transactions.filter(t=>[t.note,cat(t.category_id),acct(t.account_id),String(t.amount)].join(' ').toLowerCase().includes(st.filter.toLowerCase())));
    }
  });
  $('#modal-form').addEventListener('submit',submitModal);
  $('#modal-fields').addEventListener('change',e=>{if(e.target.name==='kind')updateTxnFields();});
  $('#modal-close').addEventListener('click',modalClose);
  $('#cancel-modal').addEventListener('click',modalClose);
  $('#modal').addEventListener('close',()=>{st.modal=null;});
  if(await restoreBeta())return;
  try { const user=await api('/auth/me');st.csrf=user.csrf;st.user=user.username;await enter(); }
  catch(e){showAuth();publicView('landing');}
});



function wealthPage(){
 return titleBlock('Kekayaan saya','Pantau kekayaan bersih, target tabungan, dan perkembangan penghasilan.','RINGKASAN KEKAYAAN')+'<section class="panel" id="wealth-panel"><p class="muted">Memuat laporan kekayaan...</p></section>';
}

function rupiahField(input,min=0){
 const max=10000000000000;
 function parse(){
  const raw=input.value.trim();
  if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw))return NaN;
  const n=Number(raw.replace(/\./g,''));
  return Number.isSafeInteger(n)&&n>=min&&n<=max?n:NaN;
 }
 function set(n){input.value=Number.isSafeInteger(n)&&n>=min&&n<=max?n.toLocaleString('id-ID'):'';validate();}
 function validate(){const valid=Number.isFinite(parse());input.setCustomValidity(valid||(!input.required&&!input.value)?'':'Masukkan rupiah bulat yang valid (maksimal Rp10 triliun).');}
 const initial=Number(input.value);
 const blank=input.value==='';
 input.type='text';input.inputMode='numeric';input.autocomplete='off';
 input.removeAttribute('min');input.removeAttribute('max');input.removeAttribute('step');
 input.classList.add('rupiah-input');
 if(!blank)set(initial);else validate();
 input.addEventListener('input',()=>{
  const old=input.value, pos=input.selectionStart??old.length, digits=old.slice(0,pos).replace(/\./g,'').length;
  if(/^[\d.]+$/.test(old)){
   const n=Number(old.replace(/\./g,''));
   if(Number.isSafeInteger(n)&&n<=max){
    input.value=n.toLocaleString('id-ID');let at=0,count=0;
    while(at<input.value.length&&count<digits){if(/\d/.test(input.value[at]))count++;at++;}
    input.setSelectionRange(at,at);
   }
  }
  validate();
 });
 input.addEventListener('blur',validate);
 return {get:parse,set};
}

function wealthProjection(target,current,monthly){
 const gap=Math.max(0,target-current);
 return gap===0?0:monthly>0?Math.ceil(gap/monthly):null;
}
async function loadWealth(){
 const panel=$('#wealth-panel'), token=st.csrf;if(!panel)return;
 const active=()=>panel.isConnected&&st.csrf===token&&st.section==='wealth';
 try{
  const w=await api('/wealth');if(!active())return;
  const c=w.current, mission=w.mission, incomplete=Number(c.missing_quotes)>0, stale=Number(c.stale_quotes)>0;
  const months=w.months||[], recent=months.slice(-3), covered=recent.filter(m=>m.income_count>0&&m.expense_count>0).length===recent.length&&recent.length===3;
  const avgIncome=Math.round(recent.reduce((n,m)=>n+m.income,0)/Math.max(1,recent.length));
  const highestExpense=Math.max(0,...recent.map(m=>m.expense));
  const estimated=covered?Math.max(0,avgIncome-highestExpense):0;
  const latest=months[months.length-1],prev=months[months.length-2];
  const change=latest&&prev&&latest.income_count&&prev.income_count?latest.income-prev.income:null;
  const snapshots=w.snapshots||[],first=snapshots[0],last=snapshots[snapshots.length-1];
  const growth=snapshots.length>=2?last.net_worth_idr-first.net_worth_idr:null;
  const max=Math.max(1,...months.flatMap(m=>[m.income,m.expense]));
  panel.innerHTML='<div class="wealth-hero"><p class="kicker">KEKAYAAN BERSIH TERCATAT</p><h2>'+fmt(c.net_worth_idr)+'</h2><p>Per '+esc(w.as_of)+' · '+(incomplete?'Valuasi belum lengkap':stale?'Sebagian harga aset sudah lama':'Berdasarkan harga tersimpan')+'</p><div class="progress-track"><div class="progress-fill" id="wealth-progress" style="width:0%"></div></div><p id="wealth-progress-label"></p></div>'+
  '<div class="wealth-metrics">'+[['Saldo rekening',c.liquid_idr],['Nilai aset diketahui',c.asset_value_idr],['Piutang dikurangi utang',c.debt_net_idr],['Perubahan sejak snapshot pertama',growth]].map(([label,v])=>'<div class="wealth-metric"><small>'+esc(label)+'</small><strong>'+(v===null?'Belum ada data':fmt(v))+'</strong></div>').join('')+'</div>'+
  (c.unlinked_assets?'<p class="muted">Ada '+Number(c.unlinked_assets)+' aset dengan transaksi yang tidak terhubung ke saldo rekening. Periksa pencatatan kas untuk menghindari penghitungan ganda.</p>':'')+
  '<h2>Target kekayaan</h2><p class="muted">Simulasi tabungan tanpa asumsi imbal hasil. Target dan nominal tabungan dapat diubah.</p><form id="wealth-mission-form"><div class="planner-controls"><label>Target kekayaan (Rp)<input required name="target" type="number" min="1" max="10000000000000" step="1" value="'+Number(mission?.target_idr||100000000)+'"></label><label>Target tabungan per bulan (Rp)<input required name="monthly" type="number" min="0" max="10000000000000" step="1" value="'+Number(mission?.monthly_savings_idr??estimated)+'"></label></div><div id="wealth-projection" aria-live="polite"></div><div class="wealth-actions"><button type="submit" class="btn primary">Simpan target</button><button type="button" id="wealth-use-estimate" class="btn ghost" '+(!covered?'disabled':'')+'>Gunakan estimasi surplus</button></div></form>'+
  '<h2>Analisis keuangan</h2><p class="muted">Dasar: 3 bulan kalender terakhir yang selesai. Pencatatan lengkap tetap perlu diperiksa.</p><div class="wealth-metrics">'+[['Rata-rata pemasukan',covered?avgIncome:null],['Pengeluaran tertinggi',covered?highestExpense:null],['Estimasi surplus konservatif',covered?estimated:null],['Perubahan pemasukan bulan terakhir',change]].map(([label,v])=>'<div class="wealth-metric"><small>'+esc(label)+'</small><strong>'+(v===null?'Data belum cukup':fmt(v))+'</strong></div>').join('')+'</div><p class="info-box">'+(!covered?'Riwayat belum mencukupi untuk estimasi otomatis.':avgIncome<highestExpense?'Potensi defisit. Prioritaskan kebutuhan dan kewajiban.':'Estimasi surplus belum memperhitungkan kewajiban baru atau pengeluaran yang belum tercatat. Periksa cadangan sebelum menentukan target tabungan.')+'</p>'+
  '<h2>Perkembangan penghasilan</h2><p class="muted">Enam bulan kalender terakhir. Transfer internal tidak dihitung sebagai pemasukan.</p><div class="wealth-history">'+months.filter(m=>m.income_count||m.expense_count).map(m=>'<div class="wealth-history-row"><b>'+esc(m.month)+'</b><div class="wealth-bars"><div style="width:'+Math.max(0,m.income/max*100)+'%"></div><div class="expense" style="width:'+Math.max(0,m.expense/max*100)+'%"></div></div><div class="wealth-history-values">Masuk '+fmt(m.income)+' · Keluar '+fmt(m.expense)+'<br>Gaji '+fmt(m.salary)+' · Usaha '+fmt(m.business)+' · Lainnya '+fmt(m.other_income)+'</div></div>').join('')+'</div>'+
  '<h2>Riwayat kekayaan</h2><p class="muted">Snapshot harian dibuat ketika tombol Simpan snapshot ditekan. Catatan tanggal sama diperbarui, bukan digandakan. Tidak ada rekonstruksi saldo masa lalu.</p><button id="wealth-snapshot" class="btn primary" '+(incomplete||stale?'disabled':'')+'>Simpan snapshot hari ini</button><div class="wealth-history">'+(snapshots.length?snapshots.slice(-30).reverse().map(x=>'<div class="summary-strip"><b>'+esc(x.snapshot_date)+'</b><strong>'+fmt(x.net_worth_idr)+'</strong></div>').join(''):'<p class="muted">Belum ada snapshot.</p>')+'</div>';
  // Move existing live nodes, keeping form behavior and IDs intact.
  const groups={overview:document.createElement('section'),mission:document.createElement('section'),analysis:document.createElement('section'),history:document.createElement('section')};
  let group='overview';
  for(const child of Array.from(panel.children)){
   if(child.tagName==='H2'){
    if(child.textContent==='Target kekayaan')group='mission';
    if(child.textContent==='Analisis keuangan')group='analysis';
    if(child.textContent==='Riwayat kekayaan')group='history';
   }
   groups[group].append(child);
  }
  if(!months.some(m=>m.income_count||m.expense_count)){const msg=document.createElement('p');msg.className='muted';msg.textContent='Belum ada riwayat bulan selesai. Catatan akan muncul setelah bulan berjalan berakhir.';groups.analysis.querySelector('.wealth-history')?.append(msg);}
  const nav=document.createElement('div');nav.className='wealth-tabs';nav.setAttribute('aria-label','Bagian Wealth OS');
  const names={overview:'Ringkasan',mission:'Target',analysis:'Analisis',history:'Riwayat'};
  function selectWealthTab(key){
   for(const [k,el] of Object.entries(groups))el.hidden=k!==key;
   for(const b of nav.children){const on=b.dataset.tab===key;b.classList.toggle('primary',on);b.classList.toggle('ghost',!on);b.setAttribute('aria-pressed',String(on));}
  }
  for(const [key,name] of Object.entries(names)){const b=document.createElement('button');b.type='button';b.className='btn ghost';b.dataset.tab=key;b.textContent=name;b.onclick=()=>selectWealthTab(key);nav.append(b);}
  panel.append(nav,...Object.values(groups));selectWealthTab('overview');
  const form=panel.querySelector('#wealth-mission-form'),target=form.elements.target,monthly=form.elements.monthly;
  const targetRp=rupiahField(target,1),monthlyRp=rupiahField(monthly);
  function paint(){
   const t=targetRp.get(),m=monthlyRp.get();
   if(!Number.isSafeInteger(t)||t<=0||t>1e13||!Number.isSafeInteger(m)||m<0||m>1e13){panel.querySelector('#wealth-projection').textContent='Masukkan nominal rupiah yang valid.';return;}
   const p=Math.max(0,Math.min(100,c.net_worth_idr/t*100));
   panel.querySelector('#wealth-progress').style.width=(incomplete?0:p)+'%';
   panel.querySelector('#wealth-progress-label').textContent=incomplete?'Progres belum dapat dihitung karena harga aset belum lengkap.':p.toFixed(2)+'% dari target '+fmt(t);
   const n=wealthProjection(t,c.net_worth_idr,m);
   panel.querySelector('#wealth-projection').textContent=incomplete||stale?'Estimasi waktu belum andal karena harga aset belum lengkap atau kedaluwarsa.':n===null?'Tidak ada estimasi waktu jika tabungan bulanan nol.':n===0?'Target tercapai berdasarkan nilai tercatat.':'Skenario: '+Math.floor(n/12)+' tahun '+(n%12)+' bulan jika tambahan tabungan konsisten dan nilai aset tidak berubah.';
  }
  target.oninput=monthly.oninput=paint;paint();
  panel.querySelector('#wealth-use-estimate').onclick=()=>{monthlyRp.set(estimated);paint();};
  form.onsubmit=async e=>{e.preventDefault();const b=form.querySelector('[type=submit]');b.disabled=true;try{await api('/wealth/mission',{method:'PUT',body:JSON.stringify({target_idr:targetRp.get(),monthly_savings_idr:monthlyRp.get()})});if(active())toast('Target tersimpan.');}catch(e){if(active())toast(e.message);}finally{b.disabled=false;}};
  const snap=panel.querySelector('#wealth-snapshot');snap.onclick=async()=>{snap.disabled=true;try{await api('/wealth/snapshot',{method:'POST'});if(active()){toast('Snapshot tersimpan.');await loadWealth();}}catch(e){if(active()){toast(e.message);snap.disabled=false;}}};
 }catch(e){if(active())panel.textContent=e.message;}
}

function plannerPage(){
 return titleBlock('Rencana anggaran','Rencana anggaran otomatis berdasarkan catatan keuangan.','PERENCANAAN')+'<section class="panel" id="planner-panel"><p class="muted">Menganalisis riwayat...</p></section>';
}
function calculateBudget(income,expense,extra,reserve){
 const balance=income-expense-extra-reserve;
 return {balance,unallocated:Math.max(0,balance),deficit:Math.max(0,-balance)};
}
async function loadPlanner(){
 const panel=$('#planner-panel');if(!panel)return;
 try{
  const history=await api('/planner/history');if(!panel.isConnected)return;
  panel.innerHTML='<div class="planner-controls"><label>Mode<select name="mode"><option value="auto">Smart Auto</option><option value="hybrid">Hybrid</option><option value="manual">Manual</option></select></label><label>Riwayat<select name="period"><option value="3">3 bulan</option><option value="1">1 bulan</option><option value="6">6 bulan</option></select></label></div><p id="planner-evidence" class="muted"></p><div class="planner-controls"><label>Pemasukan bulanan<input name="income" type="number" min="0" max="10000000000000" step="1"></label><label>Pengeluaran bulanan (termasuk kewajiban yang sudah tercatat)<input name="expense" type="number" min="0" max="10000000000000" step="1"></label><label>Kewajiban tambahan yang belum masuk pengeluaran<input name="extra" type="number" min="0" max="10000000000000" step="1" value="0"></label><label>Cadangan / tabungan bulanan<input name="reserve" type="number" min="0" max="10000000000000" step="1"></label></div><p id="planner-note" class="muted"></p><div id="planner-result" aria-live="polite"></div><details><summary>Dasar perhitungan dan riwayat</summary><div id="planner-history"></div></details>';
  const field=n=>panel.querySelector('[name="'+n+'"]');
  const evidence=panel.querySelector('#planner-evidence'),note=panel.querySelector('#planner-note'),result=panel.querySelector('#planner-result');
  const moneyFields=Object.fromEntries(['income','expense','extra','reserve'].map(n=>[n,rupiahField(field(n))]));
  let reliable=false, automaticExpense=0;
  function initialize(){
   const mode=field('mode').value, count=Number(field('period').value), months=history.months.slice(-count);
   const covered=months.filter(m=>m.income_count>0&&m.expense_count>0);
   reliable=covered.length===months.length;
   const avg=k=>Math.round(months.reduce((n,m)=>n+Number(m[k]),0)/Math.max(1,months.length));
   const income=avg('income'),expense=Math.max(avg('expense'),...months.map(m=>Number(m.expense)));
   automaticExpense=expense;
   evidence.textContent='Data lengkap secara pencatatan: '+covered.length+' dari '+months.length+' bulan. Keberadaan catatan tidak menjamin seluruh pemasukan dan pengeluaran sudah tercatat.';
   panel.querySelector('#planner-history').innerHTML=months.map(m=>'<div class="summary-strip"><b>'+esc(m.month)+'</b><div>Masuk '+fmt(m.income)+'<br>Keluar '+fmt(m.expense)+'</div></div>').join('');
   for(const name of ['income','expense','extra','reserve'])field(name).readOnly=mode==='auto';
   if(mode!=='manual'){
    moneyFields.income.set(income);moneyFields.expense.set(expense);moneyFields.extra.set(0);
    moneyFields.reserve.set(Math.max(0,income-expense));
   }
   note.textContent=mode==='auto'?'Auto memakai rata-rata pemasukan dan pengeluaran tertinggi dalam periode. Surplus dialokasikan sebagai cadangan; kewajiban tambahan belum otomatis diketahui. Gunakan Hybrid untuk menyesuaikan.':mode==='hybrid'?'Nilai awal dari sistem dapat dikoreksi. Tambahkan kewajiban yang belum tercatat saja.':'Masukkan anggaran sendiri. Jangan menghitung kewajiban yang sudah masuk pengeluaran dua kali.';
   paint();
  }
  function paint(){
   const mode=field('mode').value, nums=['income','expense','extra','reserve'].map(n=>moneyFields[n].get());
   if(nums.some(n=>!Number.isSafeInteger(n)||n<0||n>1e13)){result.textContent='Isi setiap nominal dengan rupiah bulat yang valid.';return;}
   const [income,expense,extra,reserve]=nums,t=calculateBudget(income,expense,extra,reserve);
   const blocked=mode==='auto'&&!reliable;
   const debt=d().debts.filter(x=>x.kind==='debt').reduce((n,x)=>n+Math.max(0,Number(x.amount)-Number(x.paid||0)),0);
   result.innerHTML='<div class="dashboard-portfolio-metrics"><div class="dashboard-portfolio-net"><small>'+(blocked?'Estimasi belum cukup andal':'Sisa anggaran setelah alokasi')+'</small><strong>'+(blocked?'—':fmt(t.balance))+'</strong></div><div><small>Anggaran kebutuhan</small><strong>'+fmt(expense)+'</strong></div><div><small>Cadangan / tabungan</small><strong>'+fmt(reserve)+'</strong></div><div><small>Kewajiban tambahan</small><strong>'+fmt(extra)+'</strong></div><div><small>Sisa utang tercatat (bukan cicilan bulanan)</small><strong>'+fmt(debt)+'</strong></div></div>'+
    '<div class="info-box'+(blocked||t.deficit?' warning-box':'')+'">'+(blocked?'Riwayat belum mencukupi. Gunakan Hybrid atau Manual dan periksa data.':t.deficit?'Anggaran defisit '+fmt(t.deficit)+'. Prioritaskan kebutuhan dan kewajiban.':'Anggaran tidak defisit berdasarkan input. Sisa dana belum dialokasikan: '+fmt(t.unallocated)+'. Periksa kebutuhan mendatang sebelum menggunakannya.')+'</div><p class="muted">Simulasi anggaran saja, bukan instruksi investasi. Tidak membuat transaksi, tidak mengubah saldo, dan tidak memindahkan uang.</p>';
  }
  field('mode').onchange=initialize;field('period').onchange=initialize;
  for(const n of ['income','expense','extra','reserve'])field(n).oninput=paint;
  initialize();
 }catch(e){if(panel.isConnected)panel.textContent=e.message;}
}

function portfolioPage(){
 return titleBlock('Aset saya','Pantau kepemilikan aset yang dicatat manual.','INVESTASI')+'<section class="panel" id="portfolio-panel">Memuat portofolio...</section>';
}
let portfolioTab='overview';
let portfolioSpotAttempt=0;
let portfolioLiveBusy=false;
let portfolioLiveTimer=null;
async function loadPortfolio(){
 const panel=document.querySelector('#portfolio-panel');
 if(!panel)return;
 try{
  let p=await api('/portfolio');
  // Render stored prices first; external refresh is non-blocking.
  if(!panel.isConnected)return;
  panel.innerHTML='<div id="portfolio-valuation-summary">'+valuationSummary(p)+'</div><p class="muted">Kartu aset di bawah menampilkan harga pasar global; laporan penyedia tersedia terpisah.</p>'+'<div class="portfolio-actions"><button id="refresh-quotes" class="btn primary">Perbarui harga pasar</button><button id="refresh-gold" class="btn primary">Perbarui Antam</button><button id="refresh-spot" class="btn primary">Perbarui emas spot</button></div><p class="muted">BTC, ETH, SOL dan ANTAM mendukung pembaruan harga. XAU adalah emas spot 24K per gram, sumber <a href="https://goldapi.dev/" target="_blank" rel="noopener noreferrer">goldapi.dev</a>, bukan buyback Antam. Aset lainnya menggunakan harga manual.</p><p class="muted">Saldo + nilai aset diketahui + piutang tersisa - utang tersisa. Hindari penghitungan modal dua kali.</p>'+(!p.valuation_complete?'<div class="info-box warning-box">Sebagian harga belum tersedia; total belum lengkap.</div>':'')+'<h2>Kepemilikan aset</h2>'+
  p.assets.map(a=>'<div class="summary-strip"><div><b>'+esc(a.name)+'</b><p>'+esc(a.quantity)+(a.kind==='gold'?' gram':' unit')+' · Modal '+fmt(a.cost_idr)+'</p><p>Harga beli rata-rata (termasuk biaya): '+(a.average_cost_idr==null?'—':fmt(Math.round(Number(a.average_cost_idr))))+'</p><p>Harga: '+(a.unit_price_idr===null?'Belum tersedia':fmt(Math.round(Number(a.unit_price_idr))))+' · '+esc(a.quote_source||'')+' '+esc(a.quote_at?new Date(a.quote_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':'')+(a.quote_stale?' · Harga lama':'')+'</p></div><div>'+ (a.market_value_idr===null?'Belum dinilai':fmt(a.market_value_idr))+'<p>P/L: '+(a.unrealized_idr===null?'—':fmt(a.unrealized_idr))+(a.return_pct===null?'':' ('+esc(String(a.return_pct))+'%)')+'</p></div></div>').join('')+
  '<h2>Daftarkan aset</h2><form id="asset-form"><label>Katalog aset<select id="asset-preset"><option value="">Isi manual</option><option value="XAU">Emas Spot 24K</option><option value="ANTAM">Emas Antam</option></select></label><label>Nama<input name="name" required maxlength="120"></label><label>Simbol<input name="symbol" required maxlength="60"></label><label>Jenis<select name="kind"><option value="gold">Emas</option><option value="stock">Saham</option><option value="crypto">Crypto</option><option value="fund">Reksa dana</option><option value="other">Lainnya</option></select></label><button class="btn primary">Simpan aset</button></form>'+
  '<h2>Catat kepemilikan</h2><form id="holding-form"><label>Aset<select name="asset_id" required>'+p.assets.map(a=>'<option value="'+Number(a.id)+'">'+esc(a.name)+'</option>').join('')+'</select></label><label>Rekening referensi<select name="account_id" required>'+d().accounts.map(a=>'<option value="'+Number(a.id)+'">'+esc(a.name)+'</option>').join('')+'</select></label><label>Jumlah unit<input name="quantity" type="number" min="0.000000000001" step="any" required></label><label>Metode pencatatan<select name="purchase_mode"><option value="total">Total pembelian aktual</option><option value="unit">Harga beli per unit</option></select></label><label>Harga pasar terakhir<input name="market_reference" readonly></label><label>Harga beli per unit (IDR)<input name="purchase_price" type="number" min="0.00000001" step="any" inputmode="decimal"></label><label>Total pembelian sebelum biaya<input name="gross_idr" type="number" min="1" step="1" required></label><label>Biaya transaksi tambahan (IDR)<input name="fee_idr" type="number" min="0" step="1" value="0" required></label><p id="holding-cost-preview" class="muted"></p><label>Tanggal<input name="trade_date" type="date" value="'+jakarta()+'" required></label><label><input type="checkbox" name="affects_cash"> Kurangi saldo rekening (hanya jika belum pernah dicatat)</label><button class="btn primary">Simpan kepemilikan</button></form>'+
  '<h2>Harga manual</h2><form id="quote-form"><label>Aset<select name="asset_id" required>'+p.assets.map(a=>'<option value="'+Number(a.id)+'">'+esc(a.name)+'</option>').join('')+'</select></label><label>Harga per unit (IDR)<input name="unit_price_idr" type="number" min="0.00000001" step="any" required></label><button class="btn primary">Simpan harga</button></form>';
  const valuationContainer=panel.querySelector('#portfolio-valuation-summary');
  function paintValuation(){valuationContainer.innerHTML=valuationSummary(p);bindValuation(valuationContainer,paintValuation);for(const card of panel.querySelectorAll('.exchange-asset-row'))card.paintExchangeDetail?.();}
  bindValuation(valuationContainer,paintValuation);
  const liveStatus=document.createElement('p');liveStatus.className='muted';liveStatus.textContent='Emas spot diperiksa setiap 60 detik selama halaman aktif.';panel.querySelector('#refresh-spot').parentElement.after(liveStatus);
  const cards=panel.querySelectorAll('.summary-strip');
  p.assets.forEach((a,i)=>{
   const card=cards[i];if(!card)return;
   const actions=document.createElement('div');actions.className='portfolio-actions';
   const edit=document.createElement('button');edit.className='btn ghost';edit.textContent='Edit nama';
   const del=document.createElement('button');del.className='btn ghost';del.textContent='Hapus aset';
   edit.onclick=async()=>{const name=prompt('Nama aset',a.name);if(name===null||!name.trim())return;edit.disabled=true;try{await api('/portfolio/assets/'+a.id,{method:'PUT',body:JSON.stringify({name})});await loadPortfolio();}catch(e){toast(e.message);}finally{edit.disabled=false;}};
   del.onclick=async()=>{if(!confirm('Hapus aset '+a.name+'? Aset dengan transaksi tidak dapat dihapus.'))return;del.disabled=true;try{await api('/portfolio/assets/'+a.id,{method:'DELETE'});await loadPortfolio();}catch(e){toast(e.message);}finally{del.disabled=false;}};
   const history=document.createElement('button');history.className='btn ghost';history.textContent='Grafik harga';
   let selectedPeriod='1d', chartRequest=0;
   const historyCache=new Map(),historyPending=new Map();
   async function fetchHistory(period,market){
    const cached=historyCache.get(period);if(cached&&Date.now()-cached.at<60000)return cached.data;
    if(historyPending.has(period))return historyPending.get(period);
    const promise=(async()=>{
     let result,fallback=false;
     try{result=await api('/portfolio/assets/'+a.id+(market?'/market-history':'/history')+'?period='+period);}
     catch(err){if(!market)throw err;result=await api('/portfolio/assets/'+a.id+'/history?period='+period);fallback=true;}
     if(!Array.isArray(result.history))throw Error('Format riwayat harga tidak valid');
     const data={result,fallback};if(!fallback)historyCache.set(period,{at:Date.now(),data});return data;
    })();historyPending.set(period,promise);
    try{return await promise;}finally{historyPending.delete(period);}
   }
   async function showHistory(period){
    selectedPeriod=period;
    const request=++chartRequest;
    let chart=card.querySelector('.market-chart');
    if(!chart){chart=document.createElement('section');chart.className='price-history market-chart';const screen=card.querySelector('.exchange-detail');if(screen)screen.querySelector('.exchange-market').after(chart);else card.append(chart);}
    chart.replaceChildren();
    const controls=document.createElement('div');controls.className='history-periods';
    for(const [key,label] of [['1d','1 Hari'],['7d','7 Hari'],['30d','1 Bulan']]){
     const b=document.createElement('button');b.type='button';b.className='btn '+(key===period?'primary':'ghost');b.textContent=label;b.setAttribute('aria-pressed',String(key===period));b.onclick=()=>showHistory(key);controls.append(b);
    }
    const body=document.createElement('div');body.className='history-body';body.textContent='Memuat harga...';chart.append(controls,body);
    try{
     const cryptoMarket=a.kind==='crypto'&&['BTC','ETH','SOL'].includes(a.symbol);
     const market=cryptoMarket||(a.kind==='gold'&&a.symbol==='XAU'&&period!=='1d');
     const {result,fallback}=await fetchHistory(period,market);
     if(request!==chartRequest||!chart.isConnected)return;
     body.replaceChildren();
     const points=Array.from(new Map(result.history.filter(q=>q&&q.unit_price_idr!=null&&Number(q.unit_price_idr)>0&&Number.isFinite(Number(q.unit_price_idr))&&Number.isFinite(Date.parse(q.observed_at))).map(q=>[Date.parse(q.observed_at),q])).values()).sort((x,y)=>Date.parse(x.observed_at)-Date.parse(y.observed_at));
     if(!points.length){body.textContent='Belum ada data harga pada periode ini.';return;}
     const prices=points.map(q=>Number(q.unit_price_idr)),lo=Math.min(...prices),hi=Math.max(...prices);
     const times=points.map(q=>Date.parse(q.observed_at)),requestedSpan=({'1d':1,'7d':7,'30d':30}[period])*86400000;
     const first=times[0],last=times[times.length-1],partial=last-first<requestedSpan*0.8;
     const end=last,start=first===last?first-60000:first;
     const span=Math.max(1,end-start);
     const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
     svg.setAttribute('viewBox','0 0 320 145');svg.setAttribute('role','img');svg.setAttribute('aria-label','Grafik riwayat harga '+a.name);
     const coords=prices.map((v,i)=>[12+Math.max(0,Math.min(1,(times[i]-start)/span))*220,120-(hi>lo?(v-lo)/(hi-lo):0.5)*100]);
     for(const fraction of [0,0.5,1]){
      const y=20+fraction*100;
      const grid=document.createElementNS(ns,'line');grid.setAttribute('x1','12');grid.setAttribute('x2','232');grid.setAttribute('y1',y);grid.setAttribute('y2',y);grid.setAttribute('stroke','currentColor');grid.setAttribute('stroke-opacity','.18');grid.setAttribute('stroke-dasharray','3 4');svg.append(grid);
      const axis=document.createElementNS(ns,'text');axis.setAttribute('x','240');axis.setAttribute('y',y+3);axis.setAttribute('fill','currentColor');axis.setAttribute('font-size','8');axis.textContent=new Intl.NumberFormat('id-ID',{notation:'compact',maximumFractionDigits:2}).format(hi-(hi-lo)*fraction);svg.append(axis);
     }
     const line=document.createElementNS(ns,'polyline');line.setAttribute('points',coords.map(p=>p.join(',')).join(' '));line.setAttribute('fill','none');line.setAttribute('stroke','currentColor');line.setAttribute('stroke-width','2');svg.append(line);
     for(const p of [coords[0],coords[coords.length-1]]){const c=document.createElementNS(ns,'circle');c.setAttribute('cx',p[0]);c.setAttribute('cy',p[1]);c.setAttribute('r','3');c.setAttribute('fill','currentColor');svg.append(c);}
     const label=document.createElement('p');label.textContent='Terendah '+fmt(Math.round(lo))+' · Tertinggi '+fmt(Math.round(hi))+' · '+points.length+' catatan';
     const sourceLabel=document.createElement('p');sourceLabel.textContent=market&&!fallback?(cryptoMarket?'CoinGecko · harga historis IDR per coin':'Estimasi harga penutupan harian IDR/gram · goldprice.dev + Frankfurter'):fallback?'API historis tidak tersedia · menampilkan riwayat lokal saja':'Riwayat harga lokal · IDR per unit';
     const dates=document.createElement('p');const opt=(last-first<86400000)?{timeZone:'Asia/Jakarta',hour:'2-digit',minute:'2-digit'}:{timeZone:'Asia/Jakarta',day:'numeric',month:'short'};dates.textContent='Data aktual: '+new Date(first).toLocaleString('id-ID',{...opt,day:'numeric',month:'short'})+' – '+new Date(last).toLocaleString('id-ID',{...opt,day:'numeric',month:'short'})+' WIB';
     body.append(sourceLabel,label,svg,dates);
     if(partial){const note=document.createElement('p');note.textContent='Data periode pilihan belum lengkap. Grafik diperbesar ke rentang data aktual, bukan riwayat penuh.';body.append(note);}
    }catch(e){if(request===chartRequest&&chart.isConnected){body.textContent='Riwayat harga belum tersedia. Coba ulang.';const retry=document.createElement('button');retry.type='button';retry.className='btn ghost';retry.textContent='Muat ulang grafik';retry.onclick=()=>{historyCache.delete(period);showHistory(period);};body.append(retry);}}
   }
   history.onclick=()=>{const existing=card.querySelector('.market-chart');if(existing){chartRequest++;existing.remove();return;}showHistory(selectedPeriod);};
   card.refreshOpenHistory=()=>{historyCache.delete('1d');if(selectedPeriod==='1d'&&!historyPending.has('1d')&&card.querySelector('.market-chart'))showHistory('1d');};
   const providerBox=document.createElement('section');providerBox.className='price-history';
   const pv=a.provider_value;
   const label=document.createElement('b');label.textContent='Valuasi penyedia (manual)';providerBox.append(label);
   const info=document.createElement('p');
   info.textContent=pv?(pv.provider+' · '+fmt(pv.value_idr)+' · '+(pv.valid?'P/L '+fmt(pv.unrealized_idr)+' ('+pv.return_pct+'%)':'Jumlah berubah; perbarui laporan')+' · Dicatat '+new Date(pv.observed_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})):'Belum ada laporan penyedia. Harga pasar global tetap ditampilkan terpisah.';
   providerBox.append(info);
   const form=document.createElement('form');
   form.innerHTML='<label>Penyedia<input name="provider" required maxlength="100"></label><label>Jumlah aset pada laporan<input name="quantity" type="number" min="0.000000000001" step="any" required></label><label>Nilai saldo pada laporan (IDR)<input name="value_idr" type="number" min="0" step="1" required></label><label>Screenshot saldo DANA (opsional)<input name="screenshot" type="file" accept="image/png,image/jpeg,image/webp"></label><button type="button" class="btn ghost" data-read>Baca screenshot saldo</button><p role="status"></p><button type="submit" class="btn primary">Simpan valuasi penyedia</button>';
   form.elements.provider.value=pv?.provider||(a.symbol==='XAU'?'DANA / Treasury':a.symbol==='BTC'?'FLOQ':'');
   form.elements.quantity.value=String(pv?.quantity||a.quantity);
   form.elements.value_idr.value=pv?String(pv.value_idr):'';
   const read=form.querySelector('[data-read]'),state=form.querySelector('[role="status"]'),save=form.querySelector('[type="submit"]');
   read.onclick=async()=>{
    if(a.symbol!=='XAU'){state.textContent='OCR saldo saat ini hanya mendukung DANA eMAS.';return;}
    read.disabled=true;save.disabled=true;
    try{
     const r=await window.ReceiptImport.read(form.elements.screenshot.files[0],m=>{state.textContent=m;});
     const t=r.text.replace(/\s+/g,' ');
     const q=t.match(/total\s*eMAS\s*(\d+[,.]\d+)\s*g\b/i);
     const v=t.match(/nilai\s+tabungan\s+eMAS\s+kamu\s*[^\d]{0,20}Rp\s*([\d.,]+)/i);
     if(!q||!v||!/treasury/i.test(t)){state.textContent='Format saldo belum terbaca lengkap; isi manual sesuai screenshot.';return;}
     form.elements.provider.value='DANA / Treasury';form.elements.quantity.value=q[1].replace(',','.');form.elements.value_idr.value=v[1].replace(/[.,]/g,'');
     state.textContent='Periksa jumlah dan nilai saldo sebelum menyimpan. Tidak ada transaksi yang dibuat.';
    }catch(e){state.textContent=e.message;}finally{read.disabled=false;save.disabled=false;}
   };
   form.onsubmit=async e=>{
    e.preventDefault();if(save.disabled)return;
    if(!confirm('Simpan nilai laporan penyedia ini? Modal dan saldo rekening tidak berubah.'))return;
    save.disabled=true;
    try{await api('/portfolio/assets/'+a.id+'/provider-value',{method:'PUT',body:JSON.stringify({provider:form.elements.provider.value,quantity:form.elements.quantity.value,value_idr:form.elements.value_idr.value})});toast('Valuasi penyedia disimpan');await loadPortfolio();}catch(e){state.textContent=e.message;}finally{save.disabled=false;}
   };
   const toggle=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Catat atau perbarui valuasi penyedia';toggle.append(summary,form);providerBox.append(toggle);
   if(pv){const clear=document.createElement('button');clear.type='button';clear.className='btn ghost';clear.textContent='Hapus valuasi penyedia';clear.onclick=async()=>{if(!confirm('Hapus laporan valuasi manual? Transaksi tetap tersimpan.'))return;clear.disabled=true;try{await api('/portfolio/assets/'+a.id+'/provider-value',{method:'DELETE'});await loadPortfolio();}catch(e){toast(e.message);clear.disabled=false;}};providerBox.append(clear);}
   actions.append(edit,del,history);card.append(actions,providerBox);
   const assetInfo=card.children[0],assetValue=card.children[1];
   card.classList.add('compact-asset-card','exchange-asset-row');
   const mark=document.createElement('span');mark.className='pf-asset-mark '+(a.kind==='gold'?'gold':'other');mark.textContent=a.kind==='gold'?'Au':'◇';mark.setAttribute('aria-hidden','true');assetInfo.prepend(mark);
   const open=document.createElement('button');open.type='button';open.className='exchange-open';open.setAttribute('aria-label','Buka detail '+a.name);open.textContent='›';card.append(open);
   const detail=document.createElement('section');detail.className='asset-detail exchange-detail';detail.hidden=true;
   const back=document.createElement('button');back.type='button';back.className='btn ghost exchange-back';back.textContent='← Semua aset';
   const hero=document.createElement('div');hero.className='exchange-market';
   const balance=document.createElement('div');balance.className='exchange-balance';
   const controls=document.createElement('div');controls.className='exchange-record-actions';
   const record=document.createElement('button');record.type='button';record.className='btn primary';record.textContent='+ Catat kepemilikan';
   const journal=document.createElement('button');journal.type='button';journal.className='btn ghost';journal.textContent='Riwayat catatan';
   const disposal=document.createElement('button');disposal.type='button';disposal.className='btn ghost';disposal.textContent='Catat aset keluar';
   const disposalForm=document.createElement('form');disposalForm.hidden=true;disposalForm.className='exchange-disposal';
   disposalForm.innerHTML='<p class="muted">Catat pelepasan yang sudah terjadi di luar aplikasi. Tidak menjalankan transaksi.</p><label>Jumlah aset keluar<input name="quantity" type="number" min="0.000000000001" step="any" required></label><label>Nominal penerimaan sebelum biaya (Rp)<input name="gross_idr" type="number" min="1" step="1" required></label><label>Biaya (Rp)<input name="fee_idr" type="number" min="0" step="1" value="0" required></label><label>Tanggal<input name="trade_date" type="date" max="'+jakarta()+'" value="'+jakarta()+'" required></label><label>Rekening referensi<select name="account_id" required>'+d().accounts.filter(x=>!x.archived).map(x=>'<option value="'+Number(x.id)+'">'+esc(x.name)+'</option>').join('')+'</select></label><label><input type="checkbox" name="affects_cash"> Tambah saldo rekening hanya jika penerimaan belum tercatat</label><p role="status"></p><button type="submit" class="btn primary">Simpan catatan keluar</button>';
   const grossRp=rupiahField(disposalForm.elements.gross_idr,1),feeRp=rupiahField(disposalForm.elements.fee_idr);
   const disposalKey=crypto.randomUUID();
   disposal.onclick=()=>{disposalForm.hidden=!disposalForm.hidden;};
   disposalForm.onsubmit=async e=>{
    e.preventDefault();const button=disposalForm.querySelector('[type=submit]'),status=disposalForm.querySelector('[role=status]');
    const gross=grossRp.get(),fee=feeRp.get();
    if(!Number.isSafeInteger(gross)||!Number.isSafeInteger(fee)||fee>gross){status.textContent='Periksa nominal dan biaya.';return;}
    if(!confirm('Simpan catatan pelepasan aset yang sudah terjadi?'))return;
    button.disabled=true;
    try{await api('/portfolio/disposals',{method:'POST',body:JSON.stringify({asset_id:a.id,account_id:disposalForm.elements.account_id.value,quantity:disposalForm.elements.quantity.value,gross_idr:gross,fee_idr:fee,trade_date:disposalForm.elements.trade_date.value,affects_cash:disposalForm.elements.affects_cash.checked,request_key:disposalKey})});toast('Catatan aset keluar tersimpan');if(panel.isConnected)await load();}
    catch(err){status.textContent=err.message;}finally{button.disabled=false;}
   };
   controls.append(record,disposal,journal);
   const settings=document.createElement('details');settings.className='exchange-settings';const settingsSummary=document.createElement('summary');settingsSummary.textContent='Informasi & pengelolaan aset';settings.append(settingsSummary,actions,providerBox);
   history.hidden=true;
   detail.append(back,hero,balance,controls,disposalForm,settings);card.append(detail);
   function paintDetail(){
    const row=portfolioTotals(p).rows.find(r=>r.asset.id===a.id);if(!row)return;
    const fresh=row.asset,unit=fresh.kind==='gold'?'gram':'unit';
    hero.innerHTML='<div class="exchange-symbol">'+esc(fresh.name)+' <small>'+esc(fresh.symbol)+' / IDR</small></div><small>Harga pasar per '+unit+'</small><h2>'+(fresh.unit_price_idr==null?'Belum tersedia':fmt(Math.round(Number(fresh.unit_price_idr))))+'</h2><p>'+esc(fresh.quote_source||'Harga manual')+(fresh.quote_stale?' · Harga lama':'')+(fresh.quote_at?' · '+esc(new Date(fresh.quote_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})):'')+'</p>';
    balance.innerHTML='<small>Kepemilikan tercatat</small><h2>'+esc(fresh.quantity)+' <small>'+unit+'</small></h2><small>Nilai saldo · '+esc(row.source)+'</small><h3>'+(row.value===null?'Belum dinilai':fmt(row.value))+'</h3><div class="compact-pair"><span>Total modal</span><b>'+fmt(row.cost)+'</b></div><div class="compact-pair"><span>Untung/rugi aset saat ini</span><b class="'+(row.pnl===null?'':row.pnl<0?'amount-neg':'amount-pos')+'">'+(row.pnl===null?'—':fmt(row.pnl))+'</b></div><div class="compact-pair"><span>Harga beli rata-rata / '+unit+'</span><b>'+(fresh.average_cost_idr==null?'—':fmt(Math.round(Number(fresh.average_cost_idr))))+'</b></div>';
   }
   card.paintExchangeDetail=paintDetail;
   function enterDetail(){
    for(const el of Array.from(sections.overview.children))el.hidden=el!==card;
    card.classList.add('exchange-focused');detail.hidden=false;nav.hidden=true;
    paintDetail();showHistory(selectedPeriod);window.scrollTo(0,0);
   }
   function leaveDetail(){
    chartRequest++;card.querySelector('.market-chart')?.remove();detail.hidden=true;card.classList.remove('exchange-focused');
    for(const el of Array.from(sections.overview.children))el.hidden=false;
    nav.hidden=false;
   }
   open.onclick=enterDetail;assetInfo.onclick=enterDetail;assetValue.onclick=enterDetail;
   back.onclick=()=>{leaveDetail();window.scrollTo(0,0);};
   record.onclick=()=>{leaveDetail();switchPortfolioTab('record');hf.elements.asset_id.value=String(a.id);updateHolding();hf.scrollIntoView({block:'start'});};
   journal.onclick=()=>{leaveDetail();switchPortfolioTab('history');};
   paintDetail();

  });
  if(portfolioLiveTimer!==null)clearInterval(portfolioLiveTimer);
  async function pollSpot(manual=false){
   if(!panel.isConnected||st.section!=='portfolio'||!st.csrf)return;
   if(portfolioLiveBusy||(!manual&&(document.hidden||Date.now()-portfolioSpotAttempt<60000)))return;
   if(!p.assets.some(a=>a.kind==='gold'&&a.symbol==='XAU')){if(manual)toast('Daftarkan aset XAU terlebih dahulu.');return;}
   portfolioLiveBusy=true;portfolioSpotAttempt=Date.now();
   try{
    const result=await api('/portfolio/quotes/spot/refresh',{method:'POST'});
    const fresh=await api('/portfolio');
    if(!panel.isConnected)return;
    liveStatus.textContent='GoldAPI diperiksa '+new Date().toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB · '+(result.updated?'Harga baru diterima':'Harga sumber belum berubah');
    p=fresh;
    paintValuation();
    for(const [i,a] of p.assets.entries()){
     const card=cards[i];if(!card||a.kind!=='gold'||a.symbol!=='XAU')continue;
     const priceLine=card.children[0]?.querySelectorAll('p')[2];
     if(priceLine)priceLine.textContent='Harga: '+(a.unit_price_idr===null?'Belum tersedia':fmt(Math.round(Number(a.unit_price_idr))))+' · '+(a.quote_source||'')+' '+(a.quote_at?new Date(a.quote_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':'')+(a.quote_stale?' · Harga lama':'');
     const value=card.children[1];if(value){value.replaceChildren(document.createTextNode(a.market_value_idr===null?'Belum dinilai':fmt(a.market_value_idr)));const pl=document.createElement('p');pl.textContent='P/L: '+(a.unrealized_idr===null?'—':fmt(a.unrealized_idr))+(a.return_pct===null?'':' ('+a.return_pct+'%)');value.append(pl);}
     card.paintExchangeDetail?.();if(result.updated)card.refreshOpenHistory?.();
    }
    if(manual)toast(result.updated?'Harga spot diperbarui':'Harga sumber belum berubah');
   }catch(e){if(panel.isConnected){liveStatus.textContent='Pembaruan gagal: '+e.message+' · Harga terakhir dipertahankan.';if(manual)toast(e.message);}}
   finally{portfolioLiveBusy=false;}
  }
  portfolioLiveTimer=setInterval(()=>{if(!panel.isConnected||st.section!=='portfolio'||!st.csrf){clearInterval(portfolioLiveTimer);portfolioLiveTimer=null;return;}pollSpot();},60000);
  void pollSpot();
  panel.querySelector('#asset-preset').addEventListener('change',e=>{const f=panel.querySelector('#asset-form');const v=e.target.value;if(v){f.elements.name.value=v==='XAU'?'Emas Spot 24K':'Emas Antam';f.elements.symbol.value=v;f.elements.kind.value='gold';}});
  panel.querySelector('#refresh-spot').addEventListener('click',()=>pollSpot(true));
  panel.querySelector('#refresh-gold').addEventListener('click',async e=>{const btn=e.target;btn.disabled=true;try{const r=await api('/portfolio/quotes/gold/refresh',{method:'POST'});toast(r.updated+' harga emas diperbarui');if(panel.isConnected)await loadPortfolio();}catch(err){toast(err.message);}finally{btn.disabled=false;}});
  panel.querySelector('#refresh-quotes').addEventListener('click',async e=>{const btn=e.target;btn.disabled=true;try{const r=await api('/portfolio/quotes/refresh',{method:'POST'});toast(r.updated+' harga diperbarui');if(panel.isConnected)await loadPortfolio();}catch(err){toast(err.message);}finally{btn.disabled=false;}});
  const hf=panel.querySelector('#holding-form');
  function updateHolding(){
   const a=p.assets.find(x=>String(x.id)===hf.elements.asset_id.value);
   hf.elements.market_reference.value=a?.unit_price_idr==null?'Belum tersedia':fmt(Math.round(Number(a.unit_price_idr)))+' · '+(a.quote_at?new Date(a.quote_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'}):'');
   const units=Number(hf.elements.quantity.value),unitMode=hf.elements.purchase_mode.value==='unit';
   hf.elements.purchase_price.readOnly=!unitMode;hf.elements.purchase_price.required=unitMode;hf.elements.gross_idr.readOnly=unitMode;
   if(unitMode){const n=Number(hf.elements.purchase_price.value);hf.elements.gross_idr.value=units>0&&n>0?String(Math.round(units*n)):'';}
   else {const gross=Number(hf.elements.gross_idr.value);hf.elements.purchase_price.value=units>0&&gross>0?String(gross/units):'';}
   const gross=Number(hf.elements.gross_idr.value),fee=Number(hf.elements.fee_idr.value);
   panel.querySelector('#holding-cost-preview').textContent='Total modal termasuk biaya: '+fmt(gross+fee)+'. Isi sesuai bukti transaksi; harga pasar hanya referensi.';
  }
  hf.addEventListener('input',updateHolding);hf.addEventListener('change',updateHolding);updateHolding();
  let editingHolding=null;
  const holdingHistory=document.createElement('section');
  holdingHistory.className='receipt-import';
  holdingHistory.innerHTML='<h2>Riwayat Kepemilikan</h2><p class="muted">Koreksi catatan pembelian yang salah. Ini tidak membatalkan transaksi di aplikasi penyedia aset.</p><div id="holding-history-list">Memuat riwayat...</div>';
  hf.after(holdingHistory);
  const cancelEdit=document.createElement('button');cancelEdit.type='button';cancelEdit.className='btn ghost';cancelEdit.textContent='Batal edit';cancelEdit.hidden=true;hf.append(cancelEdit);
  const saveHolding=hf.querySelector('button');
  function resetEdit(){
   editingHolding=null;hf.reset();hf.elements.trade_date.value=jakarta();saveHolding.textContent='Simpan kepemilikan';cancelEdit.hidden=true;hf.elements.asset_id.disabled=false;updateHolding();
  }
  cancelEdit.onclick=resetEdit;
  async function showHoldingHistory(){
   const list=holdingHistory.querySelector('#holding-history-list');
   try{
    const data=await api('/portfolio/holdings');
    if(!holdingHistory.isConnected)return;
    list.replaceChildren();
    if(!data.holdings.length){list.textContent='Belum ada catatan aset.';return;}
    for(const t of data.holdings){
     const asset=p.assets.find(a=>Number(a.id)===Number(t.asset_id));
     const card=document.createElement('div');card.className='summary-strip';
     const details=document.createElement('div');
     const title=document.createElement('b');title.textContent=(asset?.name||'Aset')+' · '+(t.side==='sell'?'Keluar':'Masuk')+' · '+dateLabel(t.trade_date);details.append(title);
     for(const line of ['Jumlah: '+t.quantity,(t.side==='sell'?'Penerimaan bersih: '+fmt(Number(t.gross_idr)-Number(t.fee_idr||0)):'Modal: '+fmt(Number(t.gross_idr)+Number(t.fee_idr||0))),'Nominal per unit: '+fmt(Math.round(Number(t.purchase_unit_price_idr))),'Rekening: '+acct(t.account_id)+' · '+(t.affects_cash?(t.side==='sell'?'Saldo ditambah':'Saldo dikurangi'):'Tanpa perubahan saldo')]){
      const label=document.createElement('p');label.textContent=line;details.append(label);
     }
     card.append(details);
     if(t.side==='buy'&&!data.holdings.some(x=>x.asset_id===t.asset_id&&x.side==='sell')){
      const actions=document.createElement('div');actions.className='portfolio-actions';
      const edit=document.createElement('button');edit.type='button';edit.className='btn ghost';edit.textContent='Edit pembelian';
      edit.onclick=()=>{
       editingHolding=t.id;receiptKey=null;hf.elements.asset_id.value=String(t.asset_id);hf.elements.asset_id.disabled=true;
       hf.elements.account_id.value=String(t.account_id);hf.elements.purchase_mode.value='total';hf.elements.quantity.value=Number(t.quantity).toFixed(12).replace(/0+$/,'').replace(/\.$/,'');
       hf.elements.gross_idr.value=String(t.gross_idr);hf.elements.fee_idr.value=String(t.fee_idr||0);hf.elements.trade_date.value=t.trade_date;hf.elements.affects_cash.checked=t.affects_cash;
       saveHolding.textContent='Simpan perubahan';cancelEdit.hidden=false;updateHolding();switchPortfolioTab('record');hf.scrollIntoView({behavior:'smooth',block:'start'});
      };
      const del=document.createElement('button');del.type='button';del.className='btn ghost';del.textContent='Hapus pembelian';
      del.onclick=async()=>{
       if(!confirm('Hapus catatan '+(asset?.name||'aset')+' sebesar '+fmt(Number(t.gross_idr)+Number(t.fee_idr||0))+'? '+(t.affects_cash?'Saldo rekening akan dikembalikan.':'Saldo rekening tidak berubah.')))return;
       del.disabled=true;
       try{const r=await api('/portfolio/holdings/'+t.id,{method:'DELETE'});toast(r.restored_cash_idr?'Pembelian dihapus · saldo kembali '+fmt(r.restored_cash_idr):'Pembelian dihapus');await load();}
       catch(e){toast(e.message);del.disabled=false;}
      };
      actions.append(edit,del);card.append(actions);
     }
     list.append(card);
    }
   }catch(e){list.textContent=e.message;}
  }
  let receiptKey=null, receiptBusy=false;
  const receiptBox=document.createElement('section');
  receiptBox.className='receipt-import';
  receiptBox.innerHTML='<h2>Smart Import Bukti Transaksi</h2><p class="muted">Upload screenshot pembelian emas DANA/Treasury. Gambar diproses di browser; mesin OCR diunduh saat digunakan. Periksa hasil sebelum menyimpan.</p><label for="receipt-file">Pilih screenshot</label><input id="receipt-file" type="file" accept="image/png,image/jpeg,image/webp"><button type="button" class="btn primary" id="receipt-read">Baca bukti transaksi</button><p id="receipt-status" role="status"></p><details><summary>Teks hasil pembacaan / koreksi manual</summary><textarea id="receipt-text" rows="6" placeholder="Teks hasil OCR"></textarea><button type="button" class="btn ghost" id="receipt-parse">Isi formulir dari teks</button></details><div id="receipt-preview" aria-live="polite"></div>';
  hf.before(receiptBox);
  const status=receiptBox.querySelector('#receipt-status'), raw=receiptBox.querySelector('#receipt-text'), preview=receiptBox.querySelector('#receipt-preview');
  let fileKey=null;
  async function applyReceipt(){
   if(editingHolding!==null){status.textContent='Selesaikan atau batalkan edit pembelian dahulu.';return;}
   const parsed=window.ReceiptImport.parse(raw.value);
   preview.replaceChildren();
   if(!parsed.symbol){status.textContent=parsed.warnings.join(' ');return;}
   const asset=p.assets.find(a=>a.symbol===parsed.symbol&&a.kind==='gold');
   const account=d().accounts.find(a=>/dana/i.test(a.name)&&!a.archived);
   if(asset)hf.elements.asset_id.value=String(asset.id);
   if(account)hf.elements.account_id.value=String(account.id);
   else hf.elements.account_id.selectedIndex=-1;
   hf.elements.purchase_mode.value='total';
   hf.elements.quantity.value=parsed.quantity;
   hf.elements.gross_idr.value=parsed.gross;
   hf.elements.fee_idr.value='0';
   hf.elements.trade_date.value=parsed.date;
   hf.elements.affects_cash.checked=false;
   receiptKey=parsed.receiptId?await window.ReceiptImport.hash('DANA:'+parsed.receiptId):fileKey;
   updateHolding();
   for(const value of ['Platform: '+parsed.platform,'Harga beli pada struk: '+(parsed.price?fmt(Number(parsed.price))+'/gram':'Belum terbaca'),...parsed.warnings, ...(!asset?['Aset XAU belum terdaftar; pilih atau daftarkan aset yang sesuai.']:[]), ...(!account?['Rekening DANA belum ditemukan; pilih rekening secara manual.']:[])]){
    const row=document.createElement('p');row.textContent=value;preview.append(row);
   }
   if(!asset)hf.elements.asset_id.selectedIndex=-1;
   status.textContent='Hasil tersedia. Cocokkan jumlah, modal, tanggal dan rekening dengan struk sebelum menyimpan.';
  }
  receiptBox.querySelector('#receipt-file').addEventListener('change',()=>{receiptKey=null;fileKey=null;raw.value='';preview.replaceChildren();status.textContent='Screenshot dipilih.';});
  receiptBox.querySelector('#receipt-read').addEventListener('click',async()=>{
   if(receiptBusy)return;const button=receiptBox.querySelector('#receipt-read');receiptBusy=true;button.disabled=true;
   try{status.textContent='Menyiapkan OCR...';const result=await window.ReceiptImport.read(receiptBox.querySelector('#receipt-file').files[0],m=>{status.textContent=m;});if(!receiptBox.isConnected)return;raw.value=result.text;fileKey=result.fileKey;await applyReceipt();}
   catch(e){status.textContent=e.message+' — Formulir manual tetap tersedia.';}finally{receiptBusy=false;button.disabled=false;}
  });
  receiptBox.querySelector('#receipt-parse').addEventListener('click',async()=>{if(!receiptBusy)try{await applyReceipt();}catch(e){status.textContent=e.message;}});

  const sections={};
  const nav=document.createElement('nav');nav.className='portfolio-tabs';nav.setAttribute('aria-label','Menu portofolio');
  for(const [key,label] of [['overview','Ringkasan'],['record','Catat aset'],['history','Riwayat'],['settings','Kelola']]){
   const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent=label;b.dataset.portfolioTab=key;b.onclick=()=>switchPortfolioTab(key);nav.append(b);
   const section=document.createElement('section');section.className='portfolio-tab-panel';sections[key]=section;
  }
  const assetForm=panel.querySelector('#asset-form'),quoteForm=panel.querySelector('#quote-form');
  for(const form of [assetForm,quoteForm]){const heading=form.previousElementSibling;if(heading?.tagName==='H2')sections.settings.append(heading);sections.settings.append(form);}
  const holdingHeading=receiptBox.previousElementSibling;
  if(holdingHeading?.tagName==='H2')sections.record.append(holdingHeading);
  sections.record.append(receiptBox,hf);
  sections.history.append(holdingHistory);
  // Move quote controls and explanatory copy to settings, not the main overview.
  const quoteControls=panel.querySelector('#refresh-quotes')?.parentElement;
  const assetHeading=Array.from(panel.children).find(el=>el.tagName==='H2'&&el.textContent==='Kepemilikan aset');
  const valuationNode=panel.querySelector('#portfolio-valuation-summary');
  const heading=document.createElement('h2');heading.textContent='Sumber harga & pembaruan';
  sections.settings.prepend(heading);
  let after=heading;
  for(const child of Array.from(panel.children)){
   if(child===valuationNode||child===assetHeading||child.classList.contains('compact-asset-card'))continue;
   if(child===quoteControls||child===liveStatus||child.tagName==='P'){
    after.after(child);after=child;
   }
  }
  if(assetHeading){assetHeading.textContent='Aset saya';assetHeading.classList.add('pf-list-heading');}
  while(panel.firstChild)sections.overview.append(panel.firstChild);
  const addRecord=document.createElement('button');addRecord.type='button';addRecord.className='btn primary pf-record';addRecord.textContent='+ Catat kepemilikan';addRecord.onclick=()=>switchPortfolioTab('record');sections.overview.append(addRecord);
  panel.append(nav,...Object.values(sections));
  let historyRequested=false;
  function switchPortfolioTab(key){
   portfolioTab=key;
   for(const [name,section] of Object.entries(sections))section.hidden=name!==key;
   for(const b of nav.querySelectorAll('button')){const active=b.dataset.portfolioTab===key;b.classList.toggle('primary',active);b.classList.toggle('ghost',!active);b.setAttribute('aria-pressed',String(active));}
   if(key==='history'&&!historyRequested){historyRequested=true;void showHoldingHistory();}
  }
  switchPortfolioTab(portfolioTab);
  for(const [id,path] of [['asset-form','/portfolio/assets'],['holding-form','/portfolio/holdings'],['quote-form','/portfolio/assets']]){
   const form=panel.querySelector('#'+id);
   const requestKey=crypto.randomUUID();
   form.addEventListener('submit',async e=>{
    e.preventDefault();const data=Object.fromEntries(new FormData(form));const btn=form.querySelector('button');btn.disabled=true;
    try{if(id==='holding-form'){data.request_key=receiptKey||requestKey;data.affects_cash=form.elements.affects_cash.checked;delete data.purchase_mode;delete data.purchase_price;delete data.market_reference;}
     const isEdit=id==='holding-form'&&editingHolding!==null;
     if(isEdit){delete data.request_key;}
     await api(isEdit?path+'/'+editingHolding:id==='quote-form'?path+'/'+encodeURIComponent(data.asset_id)+'/quote':path,{method:isEdit||id==='quote-form'?'PUT':'POST',body:JSON.stringify(data)});
     toast('Data tersimpan');if(panel.isConnected)await load();
    }catch(err){toast(err.message)}finally{btn.disabled=false;}
   });
  }
 }catch(e){if(panel.isConnected)panel.textContent=e.message;}
}

/* V6.2 experience controls: no financial data stored in browser preferences. */
let lastAnimatedBalance=null;
function animateBalance(){
 const el=$('.home-balance h2'), value=Number(d().summary?.balance);
 if(!el||!Number.isSafeInteger(value))return;
 const previous=lastAnimatedBalance;lastAnimatedBalance=value;
 if(previous===value||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const from=previous===null?0:previous,start=performance.now();
 el.setAttribute('aria-label',fmt(value));
 function frame(now){
  if(!el.isConnected)return;
  const t=Math.min(1,(now-start)/450);
  el.textContent=fmt(Math.round(from+(value-from)*(1-Math.pow(1-t,3))));
  if(t<1)requestAnimationFrame(frame);else el.removeAttribute('aria-label');
 }
 requestAnimationFrame(frame);
}
function initExperience(){
 const root=document.documentElement,media=matchMedia('(prefers-color-scheme: dark)');
 let pref='system';try{pref=localStorage.getItem('km-theme')||'system';}catch(_){}
 if(!['system','light','dark'].includes(pref))pref='system';
 const buttons=[];
 function apply(){
  const dark=pref==='dark'||(pref==='system'&&media.matches);
  root.dataset.kmTheme=dark?'dark':'light';
  buttons.forEach(b=>{b.textContent=dark?'☀':'☾';b.setAttribute('aria-label',dark?'Gunakan tema terang':'Gunakan tema gelap');});
 }
 for(const host of [$('.v6-nav nav'),$('.topbar-actions')]){
  if(!host)continue;
  const b=document.createElement('button');b.type='button';b.className='km-tool km-theme';b.onclick=()=>{pref=root.dataset.kmTheme==='dark'?'light':'dark';try{localStorage.setItem('km-theme',pref);}catch(_){}apply();};host.prepend(b);buttons.push(b);
 }
 media.addEventListener?.('change',apply);apply();
 const dialog=document.createElement('dialog');dialog.id='km-command';dialog.className='km-command';dialog.setAttribute('aria-labelledby','km-command-title');
 dialog.innerHTML='<div class="km-command-head"><h2 id="km-command-title">Cari menu</h2><button type="button" class="km-tool" aria-label="Tutup pencarian">×</button></div><input type="search" aria-label="Cari fitur" placeholder="Cari transaksi, rekening, anggaran…" autocomplete="off"><div class="km-command-results"></div><small>↑ ↓ Pilih · Enter Buka · Esc Tutup</small>';
 document.body.append(dialog);
 const search=dialog.querySelector('input'),results=dialog.querySelector('.km-command-results');let selected=0;
 const entries=Object.entries(navNames);
 function paint(){
  const q=search.value.trim().toLowerCase();const matches=entries.filter(([key,name])=>(key+' '+name).toLowerCase().includes(q));
  results.replaceChildren();selected=0;
  for(const [key,name] of matches){const b=document.createElement('button');b.type='button';b.textContent=name;b.addEventListener('click',()=>{dialog.close();if(!st.csrf||!st.data)return;const nav=document.querySelector('#sidebar-nav [data-section="'+key+'"]')||document.querySelector('.sidebar [data-section="'+key+'"]');nav?.click();});results.append(b);}
  if(!matches.length)results.textContent='Tidak ada menu yang cocok.';
  mark();
 }
 function mark(){Array.from(results.querySelectorAll('button')).forEach((b,i)=>b.classList.toggle('km-selected',i===selected));}
 function open(){if(!st.csrf||!st.data||$('#workspace').classList.contains('hidden')||document.querySelector('dialog[open]'))return;search.value='';paint();dialog.showModal();search.focus();}
 search.addEventListener('input',paint);search.addEventListener('keydown',e=>{const items=results.querySelectorAll('button');if(!items.length)return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();selected=(selected+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;mark();items[selected].scrollIntoView({block:'nearest'});}else if(e.key==='Enter'){e.preventDefault();items[selected].click();}});
 dialog.querySelector('.km-command-head button').onclick=()=>dialog.close();
 dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}});
 const trigger=document.createElement('button');trigger.type='button';trigger.className='km-tool';trigger.textContent='⌕';trigger.setAttribute('aria-label','Cari menu (Ctrl atau Cmd K)');trigger.onclick=open;$('.topbar-actions').prepend(trigger);
 document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&st.csrf&&!$('#workspace').classList.contains('hidden')){e.preventDefault();open();}});
 const modal=$('#modal');const handle=document.createElement('button');handle.type='button';handle.className='km-sheet-handle';handle.setAttribute('aria-label','Tutup formulir');handle.onclick=()=>$('#modal-close').click();modal.prepend(handle);
 let startY=null;
 handle.addEventListener('pointerdown',e=>{if(e.pointerType==='touch'){startY=e.clientY;handle.setPointerCapture?.(e.pointerId);}});
 handle.addEventListener('pointerup',e=>{if(startY!==null&&e.clientY-startY>45)$('#modal-close').click();startY=null;});
 handle.addEventListener('pointercancel',()=>{startY=null;});
}

/* V6 beta UI: separate session and workspace; no fallback to owner endpoints. */
let betaEnabled=false, betaRegistration=false, betaGeneration=0, betaOffset=0;
async function betaApi(path,method='GET',body){
 const response=await fetch('/api/v6'+path,{method,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 let data;try{data=await response.json();}catch(_){throw new Error('Respons beta tidak valid.');}
 if(!response.ok){const err=new Error(typeof data.detail==='string'?data.detail:'Layanan beta belum tersedia.');err.status=response.status;throw err;}
 return data;
}
function betaMode(){
 const isBeta=$('#login-mode').value==='beta';
 $('#login-name-label').textContent=isBeta?'Email':'Username';
 $('#login-name').type=isBeta?'email':'text';
 $('#login-name').placeholder=isBeta?'nama@email.com':'Username owner';
 $('#login-error').textContent='';
 $('#login-form button[type="submit"]').disabled=isBeta&&!betaEnabled;
}
function betaTab(tab){
 const names={home:'Beranda',transactions:'Transaksi',accounts:'Rekening',reports:'Laporan',planning:'Rencana & kekayaan'};
 if(!Object.hasOwn(names,tab))return;
 document.querySelectorAll('[data-beta-panel]').forEach(el=>el.classList.toggle('hidden',el.dataset.betaPanel!==tab));
 document.querySelectorAll('[data-beta-tab]').forEach(el=>{el.classList.toggle('active',el.dataset.betaTab===tab);if(el.closest('nav'))el.setAttribute('aria-current',el.dataset.betaTab===tab?'page':'false');});
 $('#beta-tab-label').textContent=names[tab];window.scrollTo(0,0);if(tab==='planning')loadBetaPlanning();
}
function initBeta(){
 initBetaPlanning();
 document.querySelectorAll('[data-beta-tab]').forEach(el=>el.addEventListener('click',()=>betaTab(el.dataset.betaTab)));
 $('#beta-theme').onclick=()=>{const dark=document.documentElement.dataset.kmTheme!=='dark';document.documentElement.dataset.kmTheme=dark?'dark':'light';try{localStorage.setItem('km-theme',dark?'dark':'light');}catch(_){}};
 $('#beta-prev').onclick=()=>{betaOffset=Math.max(0,betaOffset-50);loadBeta();};
 $('#beta-next').onclick=()=>{betaOffset+=50;loadBeta();};
 const syncKind=()=>{const transfer=$('#beta-tx-kind').value==='transfer';$('#beta-destination-wrap').classList.toggle('hidden',!transfer);$('#beta-tx-destination').required=transfer;$('#beta-tx-category').disabled=transfer;};
 $('#beta-tx-kind').onchange=syncKind;$('#beta-tx-date').value=jakarta();
 $('#beta-tx-form').addEventListener('reset',()=>queueMicrotask(()=>{$('#beta-tx-date').value=jakarta();syncKind();}));
 const importer=$('#owner-import-form');
 importer.addEventListener('submit',async e=>{
  e.preventDefault();const b=importer.querySelector('button[type="submit"]'),result=$('#import-result');
  if(b.disabled)return;b.disabled=true;result.textContent='';
  const email=$('#import-email').value;
  try{
   const data=await betaApi('/owner/import','POST',{owner_username:$('#import-owner').value,owner_password:$('#import-old-password').value,display_name:$('#import-name').value,email,password:$('#import-password').value});
   importer.reset();$('#login-mode').value='beta';betaMode();$('#login-name').value=email;
   result.textContent='Impor berhasil: '+data.accounts+' rekening, '+data.transactions+' transaksi. Saldo cocok. Silakan masuk.';
  }catch(err){result.textContent=err.message;}finally{$('#import-old-password').value='';$('#import-password').value='';b.disabled=false;}
 });
 const mode=$('#login-mode');mode.addEventListener('change',()=>{ $('#login-name').value='';$('#login-password').value='';betaMode();});
 betaMode();
 $('#register-form').addEventListener('submit',async e=>{
  e.preventDefault();if(!betaRegistration)return;
  const form=e.currentTarget,button=form.querySelector('button[type="submit"]'),error=$('#register-error');
  if(button.disabled)return;error.textContent='';
  const password=$('#register-password').value,email=$('#register-email').value;
  if(password!==$('#register-confirm').value){error.textContent='Kata sandi tidak cocok.';return;}
  button.disabled=true;
  try{await betaApi('/auth/register','POST',{email,display_name:$('#register-name').value,password,invite:$('#register-invite').value});form.reset();mode.value='beta';betaMode();publicView('login');$('#login-name').value=email;$('#login-error').textContent='Akun dibuat. Silakan masuk.';}
  catch(err){error.textContent=err.message;}finally{button.disabled=!betaRegistration;}
 });
 $('#beta-refresh').onclick=()=>loadBeta();
 $('#beta-account-form').addEventListener('submit',async e=>{
  e.preventDefault();const form=e.currentTarget,b=form.querySelector('button[type="submit"]');if(b.disabled)return;
  b.disabled=true;$('#beta-error').textContent='';const generation=betaGeneration;
  try{await betaApi('/accounts','POST',{name:$('#beta-account-name').value,opening_balance:Number($('#beta-opening').value)});if(generation===betaGeneration&&!$('#beta-workspace').classList.contains('hidden')){form.reset();await loadBeta();}}
  catch(err){if(generation===betaGeneration){if(err.status===401)leaveBeta();else $('#beta-error').textContent=err.message;}}finally{b.disabled=false;}
 });
 let pendingTx=null;
 $('#beta-tx-form').addEventListener('submit',async e=>{
  e.preventDefault();const form=e.currentTarget,b=form.querySelector('button[type="submit"]');if(b.disabled)return;
  const body={account_id:$('#beta-tx-account').value,kind:$('#beta-tx-kind').value,amount:Number($('#beta-tx-amount').value),note:$('#beta-tx-note').value,tx_date:$('#beta-tx-date').value,category_name:$('#beta-tx-category').value,to_account_id:$('#beta-tx-kind').value==='transfer'?$('#beta-tx-destination').value:null};
  const key=JSON.stringify(body);if(!pendingTx||pendingTx.key!==key)pendingTx={key,id:crypto.randomUUID()};
  b.disabled=true;$('#beta-error').textContent='';const generation=betaGeneration;
  try{await betaApi('/transactions','POST',{...body,request_id:pendingTx.id});pendingTx=null;if(generation===betaGeneration&&!$('#beta-workspace').classList.contains('hidden')){form.reset();await loadBeta();}}
  catch(err){if(generation===betaGeneration){if(err.status===401)leaveBeta();else $('#beta-error').textContent=err.message;}}finally{b.disabled=false;}
 });
 $('#beta-workspace').addEventListener('beta:leave',()=>{pendingTx=null;$('#beta-tx-form').reset();$('#beta-account-form').reset();$('#beta-tx-account').replaceChildren();});
 $('#beta-logout').onclick=async()=>{const b=$('#beta-logout');b.disabled=true;try{await betaApi('/auth/logout','POST',{});leaveBeta();}catch(err){if(err.status===401)leaveBeta();else $('#beta-error').textContent=err.message;}finally{b.disabled=false;}};
}
async function restoreBeta(){
 try{const status=await betaApi('/status');betaEnabled=status.beta===true;betaRegistration=betaEnabled&&status.registration_mode==='invite';}catch(_){betaEnabled=false;betaRegistration=false;}
 $('#beta-status').textContent=betaEnabled?'Login beta tersedia.':'Beta tidak tersedia. Owner lama tetap tersedia.';
 $('#register-status').textContent=betaRegistration?'Pendaftaran terbatas untuk penguji dengan kode undangan.':'Pendaftaran beta ditutup oleh admin.';
 $('#register-form').querySelectorAll('input,button').forEach(el=>el.disabled=!betaRegistration);
 $('#register-form button[type="submit"]').textContent=betaRegistration?'Daftar akun beta →':'Daftar · belum aktif';
 betaMode();
 if(!betaEnabled)return false;
 try{const user=await betaApi('/auth/me');await enterBeta(user);return true;}catch(_){return false;}
}
async function betaLogin(form){
 const button=form.querySelector('button[type="submit"]');if(!betaEnabled||button.disabled)return;
 button.disabled=true;$('#login-error').textContent='';
 try{await betaApi('/auth/login','POST',{email:$('#login-name').value,password:$('#login-password').value});const user=await betaApi('/auth/me');$('#login-password').value='';await enterBeta(user);}
 catch(err){$('#login-error').textContent=err.message;}finally{button.disabled=!betaEnabled;}
}
async function enterBeta(user){
 st.csrf='';st.data=null;loadGeneration++;$('#content').replaceChildren();$('#workspace').classList.add('hidden');$('#auth-screen').classList.add('hidden');$('#beta-workspace').classList.remove('hidden');betaOffset=0;betaTab('home');$('#beta-profile').textContent=user.display_name+' · '+user.email;window.scrollTo(0,0);await loadBeta();
}
function leaveBeta(){
 clearBetaPlanning();
 betaGeneration++;betaOffset=0;for(const id of ['beta-home-accounts','beta-recent','beta-chart','beta-report'])$('#'+id).replaceChildren();$('#beta-tx-destination').replaceChildren();$('#beta-workspace').dispatchEvent(new Event('beta:leave'));$('#beta-income').textContent='—';$('#beta-expense').textContent='—';$('#beta-workspace').classList.add('hidden');$('#beta-profile').textContent='';$('#beta-balance').textContent='—';$('#beta-accounts').replaceChildren();$('#beta-transactions').replaceChildren();$('#beta-error').textContent='';$('#auth-screen').classList.remove('hidden');$('#login-mode').value='beta';betaMode();publicView('login');
}
async function loadBeta(){
 const generation=++betaGeneration,button=$('#beta-refresh');button.disabled=true;$('#beta-error').textContent='';
 try{
 const [a,t,summary,flow,recent]=await Promise.all([betaApi('/accounts'),betaApi('/transactions?limit=50&offset='+betaOffset),betaApi('/summary'),betaApi('/cashflow'),betaApi('/transactions?limit=5')]);
 if(generation!==betaGeneration)return;
 const accounts=a.accounts||[],tx=t.transactions||[],active=accounts.filter(a=>!a.archived);
 $('#beta-balance').textContent=fmt(summary.balance);$('#beta-income').textContent=fmt(summary.income);$('#beta-expense').textContent=fmt(summary.expense);
 for(const id of ['beta-tx-account','beta-tx-destination']){const select=$('#'+id),previous=select.value;select.replaceChildren();for(const account of active){const option=document.createElement('option');option.value=account.id;option.textContent=account.name;select.append(option);}if(active.some(a=>a.id===previous))select.value=previous;}
 $('#beta-tx-form button[type="submit"]').disabled=active.length===0;
 $('#beta-prev').disabled=betaOffset===0;$('#beta-next').disabled=!t.has_more;
 const names=new Map(accounts.map(a=>[a.id,a.name]));
 const row=(host,title,detail,amount,kind)=>{const item=document.createElement('div');item.className='beta-row';const info=document.createElement('div'),name=document.createElement('b'),desc=document.createElement('small'),value=document.createElement('strong');name.textContent=title;desc.textContent=detail;value.textContent=fmt(amount);value.className=kind==='income'?'positive':kind==='expense'?'negative':'';info.append(name,desc);item.append(info,value);host.append(item);};
 const accountList=(id,items)=>{const host=$('#'+id);host.replaceChildren();for(const x of items)row(host,x.name,(x.kind||'cash')+(x.archived?' · Diarsipkan':''),x.balance);if(!items.length)host.textContent='Belum ada rekening.';};
 const txList=(id,items)=>{const host=$('#'+id);host.replaceChildren();for(const x of items){const kind=x.kind==='income'?'Pemasukan':x.kind==='transfer'?'Transfer':'Pengeluaran';row(host,x.note||kind,[x.tx_date||String(x.created_at).slice(0,10),names.get(x.account_id),x.kind==='transfer'?names.get(x.to_account_id):x.category_name].filter(Boolean).join(' · '),x.amount,x.kind);}if(!items.length)host.textContent='Belum ada transaksi.';};
 accountList('beta-accounts',accounts);accountList('beta-home-accounts',accounts.slice(0,4));txList('beta-transactions',tx);txList('beta-recent',recent.transactions||[]);
 const months=[],current=jakarta().slice(0,7),[year,month]=current.split('-').map(Number);for(let i=5;i>=0;i--){const d=new Date(Date.UTC(year,month-1-i,1));const key=d.toISOString().slice(0,7),found=(flow.months||[]).find(x=>x.month===key);months.push({month:key,label:d.toLocaleDateString('id-ID',{month:'short',timeZone:'UTC'}),income:Number(found?.income||0),expense:Number(found?.expense||0)});}
 const max=Math.max(1,...months.flatMap(x=>[x.income,x.expense]));const chart=$('#beta-chart'),report=$('#beta-report');chart.replaceChildren();report.replaceChildren();
 for(const m of months){const group=document.createElement('div');group.className='beta-chart-group';const bars=document.createElement('div');bars.className='beta-chart-bars';for(const k of ['income','expense']){const meter=document.createElement('meter');meter.min=0;meter.max=max;meter.value=m[k];meter.className=k;meter.setAttribute('aria-label',m.label+' '+k+' '+fmt(m[k]));bars.append(meter);}const label=document.createElement('small');label.textContent=m.label;group.append(bars,label);chart.append(group);row(report,m.month,'Masuk '+fmt(m.income)+' · Keluar '+fmt(m.expense),m.income-m.expense);}
 }catch(err){if(generation!==betaGeneration)return;if(err.status===401)leaveBeta();else $('#beta-error').textContent=err.message;}
 finally{if(generation===betaGeneration)button.disabled=false;}
}

let planGeneration=0;
const planTables=['budgets','goals','assets','debts'];
function resetPlan(form){form.reset();delete form.dataset.editId;delete form.dataset.requestId;delete form.dataset.requestBody;form.querySelector('[data-plan-cancel]').classList.add('hidden');const month=form.elements.namedItem('month');if(month)month.value=initialMonth();}
function clearBetaPlanning(){planGeneration++;for(const t of planTables)$('#beta-'+t).replaceChildren();$('#beta-net-worth').textContent='—';$('#beta-wealth-detail').replaceChildren();$('#beta-plan-error').textContent='';document.querySelectorAll('[data-plan-form]').forEach(resetPlan);}
function initBetaPlanning(){
 document.querySelectorAll('[data-plan-form]').forEach(form=>{
 resetPlan(form);
 form.querySelector('[data-plan-cancel]').onclick=()=>resetPlan(form);
 form.addEventListener('submit',async e=>{
 e.preventDefault();const b=form.querySelector('button[type="submit"]');if(b.disabled)return;
 const generation=planGeneration,table=form.dataset.planForm,body=Object.fromEntries(new FormData(form));
 for(const k of ['amount','target','saved','cost','value','paid'])if(k in body)body[k]=Number(body[k]);
 const fingerprint=JSON.stringify(body);if(form.dataset.requestBody!==fingerprint){form.dataset.requestId=crypto.randomUUID();form.dataset.requestBody=fingerprint;}
 const edit=form.dataset.editId;b.disabled=true;$('#beta-plan-error').textContent='';
 try{await betaApi('/planning/'+table+(edit?'/'+encodeURIComponent(edit):''),edit?'PUT':'POST',{...body,request_id:form.dataset.requestId});if(generation===planGeneration){resetPlan(form);await loadBetaPlanning();}}
 catch(err){if(generation===planGeneration){if(err.status===401)leaveBeta();else $('#beta-plan-error').textContent=err.message;}}finally{b.disabled=false;}
 });
 });
}
async function loadBetaPlanning(){
 const generation=++planGeneration;$('#beta-plan-error').textContent='';
 try{const d=await betaApi('/planning');if(generation!==planGeneration||$('#beta-workspace').classList.contains('hidden'))return;
 $('#beta-net-worth').textContent=fmt(d.wealth.net);
 $('#beta-wealth-detail').textContent='Rekening '+fmt(d.wealth.liquid)+' · Aset '+fmt(d.wealth.assets)+' · Piutang dikurangi utang '+fmt(d.wealth.debt_net);
 for(const t of planTables){const host=$('#beta-'+t);host.replaceChildren();const rows=d[t]||[];if(!rows.length)host.textContent='Belum ada data.';
 for(const r of rows){const item=document.createElement('div'),info=document.createElement('div'),title=document.createElement('b'),desc=document.createElement('small'),edit=document.createElement('button');item.className='beta-row';edit.type='button';edit.className='btn ghost sm';edit.textContent='Edit';
 if(t==='budgets'){title.textContent=r.category+' · '+r.month;desc.textContent=fmt(r.spent)+' / '+fmt(r.amount)+' · Sisa '+fmt(Number(r.amount)-Number(r.spent));}
 if(t==='goals'){title.textContent=r.name;desc.textContent=fmt(r.saved)+' / '+fmt(r.target)+' · '+Math.round(Number(r.saved)*100/Number(r.target))+'%';}
 if(t==='assets'){title.textContent=r.name;desc.textContent=r.kind+' · Modal '+fmt(r.cost)+' · Nilai '+fmt(r.value);}
 if(t==='debts'){title.textContent=(r.kind==='debt'?'Utang':'Piutang')+' · '+r.person;desc.textContent='Sisa '+fmt(Number(r.amount)-Number(r.paid))+(r.due_date?' · '+r.due_date:'');}
 edit.onclick=()=>{const form=document.querySelector('[data-plan-form="'+t+'"]');resetPlan(form);for(const el of form.elements){if(el.name&&r[el.name]!=null)el.value=String(r[el.name]);}form.dataset.editId=r.id;form.querySelector('[data-plan-cancel]').classList.remove('hidden');form.closest('details').open=true;form.scrollIntoView({block:'start',behavior:'smooth'});};
 info.append(title,desc);item.append(info,edit);host.append(item);}
 }
 }catch(err){if(generation!==planGeneration)return;if(err.status===401)leaveBeta();else $('#beta-plan-error').textContent=err.message;}
}
