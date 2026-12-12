"use strict";
const $=id=>document.getElementById(id), area=$('paper');
const model=new FlickUSB.Editor(area), hid=navigator.hid;
let current=null, busy=false, composing=false, generation=0, toastTimer;
let suspended=false;
const count=()=>{
  $('count').textContent=Array.from(area.value).length.toLocaleString('ja-JP');
  $('copy').disabled=$('clear').disabled=!area.value;
  $('mode').textContent=model.live?'変換中':'';
};
const message=t=>{$('note').textContent=t};
function toast(text){
  $('toast').textContent=text;clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').textContent='',2400);
}
function status(kind,label,note){
  document.body.dataset.state=kind;$('state').textContent=label;message(note||'');
  $('connect').textContent=current?'切断':'USBで接続';
}
function focusPaper(){
  if(!document.hidden&&!$('confirm').open&&document.activeElement===document.body)area.focus({preventScroll:true});
}
window.addEventListener('focus',focusPaper);
window.addEventListener('pageshow',focusPaper);
document.addEventListener('visibilitychange',focusPaper);
document.addEventListener('selectionchange',()=>{if(document.activeElement===area)selection()});
// Only one document from this origin may own a device at a time.
async function claim(){
  if(!navigator.locks)return ()=>{};
  return new Promise((resolve,reject)=>{
    navigator.locks.request('flick-kana-usb',{ifAvailable:true},lock=>{
      if(!lock){reject(Error('別のタブで接続中です。そちらで切断してください。'));return}
      return new Promise(release=>resolve(release));
    }).catch(reject);
  });
}
function active(){
  return !suspended && !document.hidden && document.hasFocus() && document.activeElement===area &&
    !composing && area.selectionStart===area.selectionEnd;
}
function reset(){
  model.reset();generation++;count();
  if(current){current.seen=0;current.link.invalidate()}
}
area.addEventListener('input',()=>{reset()});
area.addEventListener('compositionstart',()=>{composing=true;generation++});
area.addEventListener('compositionend',()=>{composing=false;reset()});
function selection(){
  if(model.live && !model.matches(model.live.after)) {
    // A moved caret must never turn an old preview into a second insertion.
    reset();message('カーソルを移動しました。端末の下書きを確認してください。');
  }
}
area.addEventListener('selectionchange',selection);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function receive(session){
  const {link}=session;
  let missed=0,page=0,paused=false;
  while(current===session){
    const start=performance.now();
    if(!active()){
      if(!paused){
        paused=true;await link.release();
        if(current!==session)return;
        status('paused','一時停止','本文をクリックすると再開します。');
      }
      await wait(35); continue;
    }
    paused=false;
    selection();
    const g=generation,owner=model.owner,before=model.snapshot();
    const ready=()=>current===session && g===generation && active();
    const r=await link.poll(owner,session.seen);
    if(!ready()||!model.matches(before))continue;
    if(!r){
      if(++missed>=3){
        link.invalidate();
        if(missed===3)status('sleep','端末待ち','端末をタップしてキー画面を開いてください。');
      }
      await wait(missed>2?55:10);continue;
    }
    missed=0;
    if(document.body.dataset.state!=='ready')status('ready','接続済み');
    if(r.seq){
      const ok=model.apply(r.word,r.draft,r.seq);
      if(ok)session.seen=r.draft?r.seq:0;
      if(!r.draft)await link.reply(owner,r.seq,ok);
      if(!ok){reset();message('入力位置が変わりました。端末の下書きを確認してください。');continue}
      count();page=0;
    }else if(r.page!==undefined)page=r.page;
    if(ready()){
      const base=model.live?.base||model.snapshot();
      const key=JSON.stringify([owner,base.start,base.value.slice(Math.max(0,base.start-1500),base.start+64),page]);
      await link.mirror(key,()=>FlickUSB.draw(base,owner,page),ready);
    }
    await wait(Math.max(0,(link.pending?1:6)-(performance.now()-start)));
  }
}
async function closeLink(note){
  const prev=current;
  current=null;reset();
  busy=true;$('connect').disabled=true;
  // A pending WebHID read can outlive a cable pull. It must not lock the UI.
  const finish=job=>Promise.race([Promise.resolve().then(job).catch(()=>{}),wait(180)]);
  try{
    if(prev){
      await finish(()=>prev.task);
      if(prev.device.opened){
        await finish(()=>prev.link.release());
        await finish(()=>prev.device.close());
      }
    }
  }finally{
    prev?.unlock();
    document.body.classList.remove('connected');
    status('idle','未接続',note);
    busy=false;$('connect').disabled=false;
  }
}
async function connect(){
  if(busy)return;
  if(current){await closeLink();return}
  if(!hid||!isSecureContext){message('USB接続にはPC版Chromeでこのページを開いてください。');return}
  busy=true;$('connect').disabled=true;
  let device,unlock;
  try{
    status('choosing','選択中','「Flick Kana USB」を選択してください。');
    const list=await hid.requestDevice({filters:FlickUSB.filters});
    const editors=list.filter(FlickUSB.isEditor);
    if(!list.length){status('idle','未接続','端末が見つからない場合は、データ通信対応のUSBケーブルを確認してください。');return}
    if(editors.length!==1)throw Error('本文用の接続先が見つかりません。Flick Kana USBを1台だけつないでください。');
    status('connecting','接続中');
    unlock=await claim();
    device=editors[0];
    await device.open();
    const link=new FlickUSB.Link(device);
    await link.handshake();
    reset();
    const session={device,link,seen:0,unlock};
    current=session;suspended=false;
    document.body.classList.add('connected');
    status('sleep','接続中');
    area.focus({preventScroll:true});
    session.task=receive(session);
    session.task.catch(()=>{if(current===session)closeLink('USB通信が中断されました。接続し直してください。')});
  }catch(err){
    if(device?.opened)await device.close().catch(()=>{});
    unlock?.();
    status('idle','未接続',err.name==='NotAllowedError'?'接続が許可されませんでした。':
      err.name==='Error'?err.message:'USB接続に失敗しました（'+err.name+'）。端末をつなぎ直してください。');
  }finally{busy=false;$('connect').disabled=false}
}
$('connect').onclick=connect;
hid?.addEventListener('disconnect',e=>{if(current?.device===e.device)closeLink('USBが外れました。本文はそのままです。')});
window.addEventListener('pagehide',()=>{if(current)closeLink()});
function pause(){
  suspended=true;generation++;
  if(current)current.link.invalidate();
}
window.addEventListener('blur',pause);
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
area.addEventListener('pointerdown',()=>{suspended=false});
area.addEventListener('focus',()=>{if(document.hasFocus())suspended=false});
$('confirm').addEventListener('close',()=>area.focus());
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(area.value);toast('コピーしました')}
  catch{toast('コピーできませんでした。本文を選択してコピーしてください。')}
  area.focus();
};
$('clear').onclick=()=>{
  if(model.live){toast('端末の ↑ で確定してから消去してください。');area.focus();return}
  $('confirm').showModal();
};
$('erase').onclick=()=>{
  if(!model.live){area.value='';reset()}
  $('confirm').close();area.focus();
};
count();focusPaper();
if(!hid||!isSecureContext)message('USB接続にはPC版ChromeとHTTPSまたはlocalhostが必要です。');
