'use strict';
const $=id=>document.getElementById(id);
let page=1, generation=0, busy=false;
async function api(path,method='GET',body){
 const r=await fetch('/api/v6/admin'+path,{method,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 let data;try{data=await r.json();}catch(_){throw new Error('Respons server tidak valid.');}
 if(!r.ok){const e=new Error(typeof data.detail==='string'?data.detail:'Layanan admin tidak tersedia.');e.status=r.status;throw e;}return data;
}
function clear(){
 generation++;$('invite-result').textContent='';$('panel').classList.add('hidden');$('logout').classList.add('hidden');$('login').classList.remove('hidden');$('users').replaceChildren();$('audit').replaceChildren();for(const id of ['total','active','new_week','signed_in'])$(id).textContent='—';$('password').value='';$('error').textContent='';page=1;
}
function node(tag,txt){const el=document.createElement(tag);el.textContent=txt;return el;}
function date(value){return new Date(value).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'});}
async function load(){
 const current=++generation;
 try{
 const [summary,users,audit,settings]=await Promise.all([api('/overview'),api('/users?page='+page),api('/audit'),api('/settings')]);
 if(current!==generation)return;
 $('login').classList.add('hidden');$('panel').classList.remove('hidden');$('logout').classList.remove('hidden');$('error').textContent='';
 $('registration-mode').value=settings.registration_mode;$('maintenance').checked=settings.maintenance;
 for(const id of ['total','active','new_week','signed_in'])$(id).textContent=String(summary[id]);
 $('users').replaceChildren();
 for(const u of users.users){const article=document.createElement('article');article.append(node('h3',u.display_name),node('p',(u.active?'Aktif':'Nonaktif')+' · '+date(u.created_at)),node('small','ID: '+u.id));const b=node('button',u.active?'Nonaktifkan':'Aktifkan');b.type='button';b.className='btn ghost';b.addEventListener('click',async()=>{if(busy||!confirm((u.active?'Nonaktifkan':'Aktifkan')+' akun ini?'))return;busy=true;b.disabled=true;const g=generation;try{await api('/users/'+encodeURIComponent(u.id),'PATCH',{active:!u.active});if(g===generation)await load();}catch(e){if(g===generation){if(e.status===401)clear();else $('error').textContent=e.message;}}finally{busy=false;b.disabled=false;}});article.append(b);$('users').append(article);}
 if(!users.users.length)$('users').textContent='Belum ada akun pada halaman ini.';
 $('page').textContent=String(page);$('prev').disabled=page<=1;$('next').disabled=users.users.length<50;
 $('audit').replaceChildren();for(const e of audit.events)$('audit').append(node('p',date(e.created_at)+' · '+e.actor+' · '+e.action+(e.target_id?' · '+e.target_id:'')));if(!audit.events.length)$('audit').textContent='Belum ada aktivitas.';
 }catch(e){if(current!==generation)return;if(e.status===401){clear();return;}if($('panel').classList.contains('hidden'))$('login-error').textContent=e.message;else $('error').textContent=e.message;}
}
document.addEventListener('DOMContentLoaded',()=>{
 $('admin-login').addEventListener('submit',async e=>{e.preventDefault();if(busy)return;busy=true;const b=e.currentTarget.querySelector('button[type="submit"]');b.disabled=true;$('login-error').textContent='';try{await api('/login','POST',{username:$('username').value,password:$('password').value});$('password').value='';await load();}catch(err){$('login-error').textContent=err.message;}finally{busy=false;b.disabled=false;}});
 $('logout').onclick=async()=>{if(busy)return;busy=true;try{await api('/logout','POST',{});clear();}catch(e){if(e.status===401)clear();else $('error').textContent=e.message;}finally{busy=false;}};
 $('bootstrap-form').addEventListener('submit',async e=>{e.preventDefault();if(busy)return;busy=true;const b=e.currentTarget.querySelector('button');b.disabled=true;try{await api('/bootstrap','POST',{owner_username:$('owner-name').value,owner_password:$('owner-password').value,username:$('new-admin').value,password:$('new-password').value});$('username').value=$('new-admin').value;e.currentTarget.reset();$('login-error').textContent='Admin dibuat. Silakan masuk.';}catch(err){$('login-error').textContent=err.message;}finally{$('owner-password').value='';$('new-password').value='';busy=false;b.disabled=false;}});
 $('settings-form').addEventListener('submit',async e=>{e.preventDefault();if(busy)return;busy=true;const b=e.currentTarget.querySelector('button');b.disabled=true;try{await api('/settings','PATCH',{registration_mode:$('registration-mode').value,maintenance:$('maintenance').checked});await load();$('error').textContent='Pengaturan tersimpan.';}catch(err){if(err.status===401)clear();else $('error').textContent=err.message;}finally{busy=false;b.disabled=false;}});
 $('invite-create').onclick=async()=>{if(busy)return;busy=true;const b=$('invite-create');b.disabled=true;try{const result=await api('/invites','POST',{});$('invite-result').textContent=result.code;}catch(err){if(err.status===401)clear();else $('error').textContent=err.message;}finally{busy=false;b.disabled=false;}};
 $('refresh').onclick=()=>load();$('prev').onclick=()=>{if(page>1){page--;load();}};$('next').onclick=()=>{page++;load();};load();
});
