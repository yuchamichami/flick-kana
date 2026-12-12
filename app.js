"use strict";
const $=id=>document.getElementById(id), area=$('paper');
const model=new FlickUSB.Editor(area), hid=navigator.hid;
let current=null, busy=false, composing=false, generation=0, toastTimer;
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
  document.body.dataset.state=kind;$('state').textContent=label;message(note);
}
function active(){
  return !document.hidden && document.hasFocus() && document.activeElement===area &&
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
        paused=true;link.invalidate();await link.send(FlickUSB.packet(0xf1));
        await link.poll(0,0);
      }
      status('paused','一時停止','入力欄にカーソルを置くと再開します。');
      await wait(90); continue;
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
        status('sleep','端末待ち','端末をタップしてキー画面を開いてください。Macの受信アプリは終了してください。');
      }
      await wait(missed>2?130:14);continue;
    }
    missed=0;
    if(document.body.dataset.state!=='ready')status('ready','USB 接続中','入力中の文字がここに映ります。端末の ↑ で確定できます。');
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
    await wait(Math.max(0,(link.pending?1:14)-(performance.now()-start)));
  }
}
async function closeLink(note){
  const prev=current;
  current=null;reset();
  busy=true;$('connect').disabled=true;
  if(prev){
    try{await prev.task}catch{}
    if(prev.device.opened){
      try{await prev.link.send(FlickUSB.packet(0xf1));await prev.link.poll(0,0)}catch{}
      try{await prev.device.close()}catch{}
    }
  }
  document.body.classList.remove('connected');
  status('idle','未接続',note||'端末をつながず、PCのキーボードでも試せます。');
  busy=false;$('connect').disabled=false;
}
async function connect(){
  if(busy)return;
  if(current){await closeLink('接続を解除しました。入力した文章はこのページに残っています。');return}
  if(!hid||!isSecureContext){message('PC版Chromeで、HTTPSまたはlocalhostのページを開いてください。');$('help').showModal();return}
  busy=true;$('connect').disabled=true;
  let device;
  try{
    const list=await hid.requestDevice({filters:FlickUSB.filters});
    const editors=list.filter(d=>d.vendorId===0x303a && d.productId===0x4005 &&
      d.collections.some(c=>c.usagePage===0xff00 && c.usage===1 &&
        c.outputReports.some(r=>r.reportId===3) && c.featureReports.some(r=>r.reportId===4)));
    if(!list.length){message('接続をキャンセルしました。');return}
    if(editors.length!==1)throw Error('Flick Kana USB の本文用インターフェースを1台だけ選んでください。');
    device=editors[0];
    await device.open();
    const link=new FlickUSB.Link(device);
    await link.handshake();
    reset();
    const session={device,link,seen:0};
    current=session;
    document.body.classList.add('connected');
    status('sleep','接続を確認中','端末を起こしてキー画面を開いてください。');
    area.focus({preventScroll:true});
    session.task=receive(session);
    session.task.catch(()=>{if(current===session)closeLink('USB通信が中断されました。接続し直してください。')});
  }catch(err){
    if(device?.opened)await device.close().catch(()=>{});
    status('idle','未接続',err.name==='NotAllowedError'?'接続が許可されませんでした。':
      err.name==='Error'?err.message:'接続できませんでした。PC版Chromeで受信アプリを終了し、再度お試しください。');
  }finally{busy=false;$('connect').disabled=false}
}
$('connect').onclick=connect;
hid?.addEventListener('disconnect',e=>{if(current?.device===e.device)closeLink('USBが外れました。本文はそのままです。')});
window.addEventListener('pagehide',()=>{if(current)closeLink()});
window.addEventListener('blur',()=>{generation++;if(current)current.link.invalidate()});
document.addEventListener('visibilitychange',()=>{generation++;if(current)current.link.invalidate()});
$('guide').onclick=()=>$('help').showModal();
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
count();
if(!hid||!isSecureContext)message('USB接続にはPC版ChromeとHTTPSまたはlocalhostが必要です。');
