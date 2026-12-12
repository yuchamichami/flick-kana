// Wire format shared with main/candidate_wire.h. No OS keyboard collection is opened.
"use strict";
const FlickUSB=(()=>{
  const outId=3, metaId=4, textId=6, POLL=0xf7, ACK=0xf8, QUERY=0xf4;
  const PREVIEW=0xb4, COMMIT=0xb3, META=255, INLINE=8112-12, NAV=INLINE-8;
  const filters=[{vendorId:0x303a,productId:0x4005}];
  const WEB=0x57, WEB_CHUNK=0xfb;
  function isEditor(d){
    return d.vendorId===0x303a && d.productId===0x4005 &&
      d.collections.some(c=>c.usagePage===0xff00 && c.usage===1 &&
        c.outputReports?.some(r=>r.reportId===outId) && c.featureReports?.some(r=>r.reportId===metaId));
  }
  const rand=()=>crypto.getRandomValues(new Uint32Array(1))[0]||1;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const u16=(p,i)=>p[i]|(p[i+1]<<8);
  function put(p,i,n,len=4){for(let k=0;k<len;++k)p[i+k]=n>>>(8*k)}
  function packet(code,owner=0,seq=0){
    const p=new Uint8Array(15);
    p[0]=code;put(p,1,owner);put(p,5,seq,2);return p;
  }
  function report(view,id,length){
    let b=new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
    if(b.length>length && b[0]===id)b=b.subarray(1,1+length);
    if(b.length!==length)throw Error('USBレポートの長さが一致しません。');
    return b;
  }
  function crc(bytes){
    let c=65535;
    for(const value of bytes){c^=value<<8; for(let n=0;n<8;n++)c=((c<<1)^((c&32768)?0x1021:0))&65535}
    return c;
  }
  function compress(bits){
    const bytes=[];
    const run=i=>{let j=i+1;while(j<bits.length && j-i<128 && bits[j]===bits[i])++j;return j-i};
    for(let i=0;i<bits.length;){
      const n=run(i);
      if(n>=3){bytes.push(257-n,bits[i]);i+=n;continue}
      const start=i++;
      while(i<bits.length && i-start<128 && run(i)<3)++i;
      bytes.push(i-start-1,...bits.subarray(start,i));
    }
    return new Uint8Array(bytes);
  }
  function columns(bits){
    const b=new Uint8Array(bits.length);
    for(let i=0;i<bits.length;i++)b[(i%78)*104+Math.floor(i/78)]=bits[i];
    let lo=0,hi=b.length;
    while(lo<hi&&!b[lo])lo++;
    while(hi>lo&&!b[hi-1])hi--;
    const packed=compress(b.subarray(lo,hi)),data=new Uint8Array(packed.length+4);
    put(data,0,lo,2);put(data,2,hi-lo,2);data.set(packed,4);
    return data;
  }
  function frame(bits,id,token){
    const a=compress(bits), b=columns(bits);
    const data=b.length<a.length?b:a;
    const p=packet(0xf3); p[1]=id;p[2]=data===b?3:1;
    put(p,3,data.length,2);put(p,5,crc(bits),2);put(p,7,token);
    const packets=[p];
    for(let i=0;i<data.length;i+=13){
      const part=packet((i/13)%240);part[1]=id;part.set(data.subarray(i,i+13),2);packets.push(part);
    }
    return packets;
  }
  // Reproduce the device's 624 x 40 context. The ESP draws the current draft.
  function draw(context,owner,wanted){
    const canvas=document.createElement('canvas'); canvas.width=624;canvas.height=40;
    const g=canvas.getContext('2d',{willReadFrequently:true});
    g.font='30px "Hiragino Sans","Yu Gothic","Noto Sans JP",sans-serif';
    g.fillStyle='#fff';
    const bits=new Uint8Array(8112);
    const left=context.value.slice(0,context.start).slice(-1500).split('\n');
    const prefix=left.pop(), suffix=context.value.slice(context.start,context.start+64).split('\n')[0];
    const pages=[];
    function append(line,current){
      const chars=Array.from(line);
      for(let end=chars.length;;end-=16){
        if(!current)pages.push(chars.slice(Math.max(0,end-20),end).join(''));
        if(end<=20)break;
        current=false;
      }
    }
    append(prefix,true);
    for(let i=left.length-1;i>=0 && pages.length<255;i--)append(left[i],false);
    const page=Math.min(wanted,pages.length,255);
    function paint(line,tail,offset,caret){
      g.clearRect(0,0,624,40);
      const text=Array.from(line).slice(-48).join('').replaceAll('\t',' ');
      const after=tail.replaceAll('\t',' ');
      const w=g.measureText(text).width,total=g.measureText(text+after).width;
      const x=6-Math.round(Math.min(Math.max(0,w-304),Math.max(0,total-610)));
      const cx=Math.round(x+w);
      g.fillText(text+after,x,30);
      if(caret){g.clearRect(cx-1,2,4,36);g.fillRect(cx,2,2,36)}
      const rgba=g.getImageData(0,0,624,40).data;
      for(let i=0;i<624*40;i++)if(rgba[4*i+3]>=100)bits[offset+(i>>3)]|=128>>(i&7);
      return Math.max(1,Math.min(621,cx));
    }
    const cx=paint(prefix,suffix,0,true);
    bits.set([70,75,76,49],INLINE);put(bits,INLINE+4,owner);put(bits,INLINE+8,cx,2);
    bits.set([78,65,86,50,Math.min(255,pages.length),page,page?1:0],NAV);
    if(page)paint(pages[page-1],'',3120,false);
    return bits;
  }

  class Editor {
    constructor(area){this.area=area;this.live=null;this.last=0;this.owner=rand()}
    snapshot(){
      const a=this.area;
      return {value:a.value,start:a.selectionStart,end:a.selectionEnd};
    }
    matches(s){
      const v=this.snapshot();
      return s.value===v.value && s.start===v.start && s.end===v.end;
    }
    reset(){
      this.live=null;this.owner=rand();this.last=0;
    }
    apply(word,draft,seq){
      if(!draft && seq===this.last)return true; // An ACK can be lost on unplug.
      const initial=this.live?.base||this.snapshot();
      if(this.live && !this.matches(this.live.after))return false;
      if(initial.start!==initial.end)return false;
      const a=this.area;
      if(!this.live||this.live.word!==word){
        a.setRangeText(word,initial.start,this.live?.after.end??initial.end,'end');
        if(a.selectionEnd===a.value.length)a.scrollTop=a.scrollHeight;
      }
      this.live=draft && word ? {base:initial,word,after:this.snapshot()} : null;
      if(!draft)this.last=seq;
      return true;
    }
  }

  class Link{
    constructor(device){
      this.device=device;
      this.fast=device.collections.some(c=>c.usagePage===0xff01 && c.featureReports?.some(r=>r.reportId===textId));
      this.id=0; this.sent=''; this.pending=null;this.keep=0; this.synced=false;
    }
    send(p){
      if(this.priority){
        p=p.slice();
        if(p[0]<240){p[1]=p[0];p[0]=WEB_CHUNK}
        else p[14]=WEB;
      }
      return this.device.sendReport(outId,p);
    }
    async release(){
      this.invalidate();
      if(this.priority){
        const p=packet(POLL);p[7]=META;await this.send(p);
      }else{
        await this.send(packet(0xf1));await this.poll(0,0);
      }
    }
    async read(id=metaId){return report(await this.device.receiveFeatureReport(id),id,id===metaId?8:63)}
    async exchange(p,match){
      await this.send(p);
      for(let i=0;i<3;i++){
        const r=await this.read();
        if(match(r))return r;
        await sleep(2);
      }
      return null;
    }
    async handshake(){
      const p=packet(QUERY,rand());
      p[14]=WEB;
      const match=b=>b[7]===0xb1 && b.slice(0,4).every((v,i)=>v===p[1+i]);
      const r=await this.exchange(p,match)||await this.exchange(p,match);
      if(!r || (r[4]&48)!==48)throw Error('端末から応答がありません。USBをつなぎ直してください。');
      this.priority=r[5]===WEB;
    }
    async poll(owner,seen){
      const p=packet(POLL,owner,seen);p[7]=META;put(p,8,rand(),3);p[11]=0x71;p[12]=owner?0x72:0;
      const b=await this.exchange(p,r=>(r[7]===COMMIT || r[7]===PREVIEW) && r[2]===META &&
          r[4]===p[8] && r[5]===p[9] && r[6]===p[10]);
      if(!b)return null;
      const seq=u16(b,0);
      if(!seq)return {page:b[3]};
      const len=b[3],draft=b[7]===PREVIEW;
      if(!owner||len>240||(!len&&!draft))return {};
      const bytes=new Uint8Array(len);
      if(this.fast){
        for(let off=0;off<len;off+=55){
          const req=packet(0xf9,owner,seq);req[7]=off;req[8]=draft?0x72:0;
          await this.send(req);
          let chunk;
          try{chunk=await this.read(textId)}
          catch(e){
            if(this.device.opened===false)throw e;
            this.fast=false;return this.poll(owner,seen);
          }
          if(!req.slice(1,8).every((v,i)=>v===chunk[i]) || chunk[7]!==Math.min(55,len-off))return {};
          bytes.set(chunk.subarray(8,8+chunk[7]),off);
        }
      }else{
        // Windows can present the text feature as a separate top-level collection.
        for(let off=0;off<len;off+=4){
          const req=packet(POLL,owner,seq);req[7]=off/4;req[12]=draft?0x72:0;
          const chunk=await this.exchange(req,r=>r[7]===b[7] && u16(r,0)===seq && r[2]===off/4);
          if(!chunk)return {};
          bytes.set(chunk.subarray(3,3+Math.min(4,len-off)),off);
        }
      }
      return {word:new TextDecoder('utf-8',{fatal:true}).decode(bytes),seq,draft};
    }
    async reply(owner,seq,ok){await this.send(packet(ok?ACK:0xfa,owner,seq))}
    invalidate(){this.pending=null;this.sent='';this.synced=false}
    async mirror(key,make,active){
      if(key!==this.sent && key!==this.pending?.key){
        const bits=make(),id=(++this.id)&255,token=rand();
        this.pending={key,id,token,crc:crc(bits),parts:frame(bits,id,token),index:0};
      }else if(key===this.sent)this.pending=null;
      if(this.synced && performance.now()-this.keep>700){
        const keep=packet(0xf2);keep[1]=this.current;
        await this.send(keep);this.keep=performance.now();
        if(!await this.confirm(this.currentFrame))this.invalidate();
      }
      const job=this.pending;
      if(!job)return;
      // Bound each batch so a long line never monopolizes the text poll.
      const until=performance.now()+3.5;
      do{
        if(!active())return;
        await this.send(job.parts[job.index++]);
      }while(job.index<job.parts.length && performance.now()<until);
      if(job.index===job.parts.length){
        if(await this.confirm(job)){
          this.sent=job.key;this.current=job.id;this.currentFrame=job;this.synced=true;this.keep=performance.now();
        }
        this.pending=null;
      }
    }
    async confirm(job){
      return !!(await this.exchange(packet(0xf5),r=>r[7]===0xb2 && r[6] &&
          r.slice(0,4).every((v,i)=>v===((job.token>>>(8*i))&255)) && u16(r,4)===job.crc));
    }
  }
  return {Link,Editor,draw,filters,isEditor,packet,crc,compress,frame};
})();
