/* Local receipt OCR and conservative DANA/Treasury receipt parser. */
(function(root){
 'use strict';
 function parse(text){
  const t=String(text||'').replace(/\r/g,'').replace(/\u00a0/g,' ');
  const flat=t.replace(/\s+/g,' ');
  const result={platform:'',symbol:'',quantity:'',gross:'',price:'',date:'',receiptId:'',warnings:[]};
  if(!/\b(?:beli\s+emas|pembelian\s+emas)\b/i.test(flat)||!/treasury|dana|eMAS/i.test(flat))return {...result,warnings:['Format belum dikenali. Isi formulir secara manual.']};
  result.platform='DANA / Treasury';result.symbol='XAU';
  const q=flat.match(/(?:beli|pembelian)\s+emas\s+(\d+[,.]\d+|\d+)\s*(?:gram|g\b)/i);
  if(q)result.quantity=q[1].replace(',','.');
  const money=s=>s?s.replace(/[.,\s]/g,''):'';
  const total=flat.match(/total\s+bayar\s*[:\-]?\s*Rp\s*([\d.,]+)/i);
  const price=flat.match(/harga\s+beli\s+emas\s*[:\-]?\s*Rp\s*([\d.,]+)/i);
  if(total)result.gross=money(total[1]);if(price)result.price=money(price[1]);
  const date=flat.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|Mei|May|Jun|Jul|Agu|Aug|Sep|Okt|Oct|Nov|Des|Dec)[a-z]*\s+(\d{4})\b/i);
  if(date){const m={jan:1,feb:2,mar:3,apr:4,mei:5,may:5,jun:6,jul:7,agu:8,aug:8,sep:9,okt:10,oct:10,nov:11,des:12,dec:12}[date[2].toLowerCase()];result.date=date[3]+'-'+String(m).padStart(2,'0')+'-'+date[1].padStart(2,'0');}
  const id=flat.match(/ID\s+Transaksi\s*[:\-]?\s*(\d{15,}(?:\s+\d{5,})?)/i);
  if(id)result.receiptId=id[1].replace(/\s/g,'');
  if(!/transaksi\s+berhasil/i.test(flat))result.warnings.push('Status transaksi belum terbaca; pastikan pembayaran berhasil.');
  if(!result.quantity||!result.gross||!result.price||!result.date)result.warnings.push('Ada kolom belum terbaca; periksa struk dan isi manual.');
  if(result.quantity&&result.gross&&result.price&&Math.abs(Number(result.quantity)*Number(result.price)-Number(result.gross))>Math.max(2,Number(result.gross)*0.002))result.warnings.push('Jumlah × harga beli berbeda dari total bayar. Periksa biaya atau pembulatan.');
  return result;
 }
 async function hash(value){const bytes=typeof value==='string'?new TextEncoder().encode(value):value;const digest=await crypto.subtle.digest('SHA-256',bytes);return 'receipt-'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');}
 let loader;
 function library(){
  if(root.Tesseract)return Promise.resolve(root.Tesseract);
  if(!loader)loader=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';script.onload=()=>root.Tesseract?resolve(root.Tesseract):reject(Error('OCR tidak tersedia'));script.onerror=()=>reject(Error('Gagal memuat mesin OCR'));document.head.append(script);}).catch(e=>{loader=null;throw e;});
  return loader;
 }
 async function read(file,progress){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>15*1024*1024)throw Error('Pilih PNG, JPG atau WebP maksimal 15 MB.');
  const url=URL.createObjectURL(file);let worker;
  try{
   const image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('Gambar tidak bisa dibaca'));img.src=url;});
   const scale=Math.min(1,1800/Math.max(image.width,image.height));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
   const T=await library();
   worker=await T.createWorker('eng',1,{workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',langPath:'https://tessdata.projectnaptha.com/4.0.0',logger:m=>progress(m.status==='recognizing text'?'Membaca teks '+Math.round(m.progress*100)+'%':'Menyiapkan OCR...')});
   const output=await worker.recognize(canvas);return {text:output.data.text,fileKey:await hash(await file.arrayBuffer())};
  }finally{URL.revokeObjectURL(url);if(worker)await worker.terminate();}
 }
 root.ReceiptImport={parse,read,hash};
 if(typeof module!=='undefined')module.exports={parse};
})(typeof window!=='undefined'?window:globalThis);
