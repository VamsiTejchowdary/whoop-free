"use strict";
/* WhoopFree v2 — personal prototype, approximations labelled, never faked.
 Standard BLE HR 0x180D/0x2A37 (flags bit4 = RR intervals 1/1024s).
 Custom Whoop 4.0 service 61080001-8d6d-82b8-614a-1c8cb0f8dcc6 (community RE:
 whoop4-ble / whoomp): 61080002 write cmd, 03 cmd responses, 04 events, 05 data.
 Frame [0xAA][len u16 LE][crc8 poly0x07 over len][type][seq][cmd][data][crc32 LE]
 len = payload+4. Types: 0x23 cmd,0x24 resp,0x28 realtime,0x2B raw,0x2F historical,
 0x30 event,0x31 metadata,0x32 console. Cmds: 0x0A SET_CLOCK (5B: u32 ts+0x01),
 0x0B GET_CLOCK(1B),0x14 abort,0x16 SEND_HISTORICAL,0x17 ACK,0x60 ENTER_HIGH_FREQ_SYNC.
 Historical V24 record data: ts@4 u32, HR@14 u8, rr_count@15, RR u16 ms@16..,
 accel f32 xyz@33, skin_contact@48, spo2 raw@61/63, skin_temp_raw@65, resp_raw@73.
 Raw spo2/resp/temp fields have no verified calibration -> logged, not converted,
 except plausible float temp scan 25-42C at offsets 46/50/54 (whoop4-ble). */
const $=id=>document.getElementById(id);
const store={get(k,d){try{const v=localStorage.getItem("whoopfree:"+k);return v?JSON.parse(v):d}catch{return d}},
 set(k,v){localStorage.setItem("whoopfree:"+k,JSON.stringify(v))}};
const CUSTOM="61080001-8d6d-82b8-614a-1c8cb0f8dcc6";
const CH=n=>`6108000${n}-8d6d-82b8-614a-1c8cb0f8dcc6`;
let device=null,server=null,demoTimer=null,session=null,cmdChar=null,seq=0,rxBuf=[],workoutStartIdx=null,deviceType="whoop";
const DEVICE_LABELS={whoop:"Whoop 4.0","fitbit-air":"Fitbit Air",any:"BLE HR device"};
const hrSeries=[],rrSeries=[];let histRecords=store.get("history",[]);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const saneAge=()=>clamp(+($("age")?.value)||26,10,100);
const saneWeight=()=>clamp(+($("weight")?.value)||76,30,250);
// Local calendar date (never UTC): EST evening must not roll to tomorrow.
function localDate(d=new Date()){const p=n=>String(n).padStart(2,"0");
 return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;}
// Only samples from this session window count for duration-based metrics.
// Historical flash records carry old timestamps; mixing them with live
// samples made dt hugely negative -> negative zones/calories.
function sessionSeries(series=hrSeries){if(!session?.startedAt)return series;
 const start=new Date(session.startedAt).getTime()-5000,now=Date.now()+60000;
 const f=series.filter(x=>x.t>=start&&x.t<=now);return f.length?f:series;}
// dt minutes between samples, clamped 0..5s: out-of-order/historical
// timestamps contribute 0, gaps never inflate duration.
const dtMin=(a,b)=>clamp((b.t-a.t)/1000,0,5)/60;
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
function logPkt(s){const el=$("packetLog");if(el.textContent.startsWith("No custom"))el.textContent="";
 el.textContent=(new Date().toLocaleTimeString()+" "+s+"\n"+el.textContent).slice(0,6000);}
function setConn(on,text){$("connText").textContent=text;$("dot").classList.toggle("on",on);
 $("disconnectBtn").disabled=!on;$("connectBtn").disabled=on;
 $("syncBtn").disabled=!(on&&cmdChar&&deviceType==="whoop");$("clockBtn").disabled=!(on&&cmdChar&&deviceType==="whoop");}
/* ---- metrics ---- */
function rmssd(rr){if(rr.length<3)return null;let s=0,n=0;
 for(let i=1;i<rr.length;i++){const d=rr[i]-rr[i-1];if(Math.abs(d)<400){s+=d*d;n++}}
 return n?Math.sqrt(s/n):null;}
function percentile(a,p){if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);
 return s[Math.min(s.length-1,Math.floor(p*s.length))];}
const restingHR=()=>percentile(sessionSeries().map(x=>x.bpm),0.05);
const maxHR=()=>220-saneAge();
function zoneOf(bpm){const p=bpm/maxHR();return p<.5?0:p<.6?1:p<.7?2:p<.8?3:p<.9?4:5;}
function zoneMinutes(series){series=sessionSeries(series);const z=[0,0,0,0,0,0];
 for(let i=1;i<series.length;i++)z[zoneOf(series[i].bpm)]+=dtMin(series[i-1],series[i]);
 return z.map(v=>Math.max(0,v));}
function strainFrom(series){if(series.length<2)return null;const z=zoneMinutes(series);
 const load=z.reduce((s,m,i)=>s+m*i,0);return Math.min(21,21*(1-Math.exp(-load/90)));}
function calories(series){series=sessionSeries(series);
 const w=saneWeight(),age=saneAge();let kcal=0; // weight kg, age yrs
 for(let i=1;i<series.length;i++){const hr=clamp(series[i].bpm,25,230);
  // Keytel et al. male equation, kJ/min -> kcal/min
  kcal+=Math.max(0,(-55.0969+0.6309*hr+0.1988*w+0.2017*age)/4.184)*dtMin(series[i-1],series[i]);}
 return Math.max(0,kcal);}
function autoBase(key){const s=store.get("sessions",[]).filter(x=>x[key]);
 if(s.length<2)return null;return avg(s.slice(-14).map(x=>x[key]));}
function todayManual(){const m=store.get("manual",{});return m[localDate()]||{};}
function journalPenalty(){const j=todayManual().journal||{};
 return (j.alcohol?8:0)+(j.ill?10:0)+(j.caffeine?3:0)+(j.lateMeal?2:0)+(j.workout?3:0);}
let recoveryProvisional=false;
function recovery(){const h=rmssd(rrSeries),r=restingHR();if(!h||!r)return null;
 // No personal baseline yet: provisional vs population baseline for a
 // young adult (HRV RMSSD ~50ms, RHR ~60), labelled provisional in UI/payload.
 const bh=+$("baseHrv").value||autoBase("rmssd")||50;
 const br=+$("baseRhr").value||autoBase("rhr")||60;
 recoveryProvisional=!((+$("baseHrv").value||autoBase("rmssd"))&&(+$("baseRhr").value||autoBase("rhr")));
 let s=50+55*Math.log(h/bh)-2.2*(r-br);
 const sl=sleepDetail();if(sl)s+=(sl.performance-85)*0.25;
 const m=todayManual(),bResp=+$("baseResp").value||autoBase("resp"),bTemp=+$("baseTemp").value||autoBase("temp");
 if(m.resp&&bResp)s-=Math.max(0,(m.resp-bResp))*4;
 if(m.temp&&bTemp)s-=Math.max(0,Math.abs(m.temp-bTemp)-0.3)*10;
 if(m.spo2&&m.spo2<95)s-=(95-m.spo2)*3;
 return clamp(Math.round(s-journalPenalty()),1,99);}
function sleepLogs(){return store.get("sleepLogs",[]);}
function sleepDetail(){const logs=sleepLogs();if(!logs.length)return null;const s=logs[logs.length-1];
 const sufficiency=clamp(100*s.hours/s.need,0,110);
 const inBed=s.inBed||s.hours+(s.awakeMin||0)/60;
 const efficiency=inBed?clamp(100*s.hours/inBed,0,100):null;
 let consistency=null;
 if(logs.length>=2){const mins=t=>{const[h,m]=t.split(":").map(Number);return h*60+m;};
  const diffs=[];for(let i=1;i<logs.length;i++){let d=Math.abs(mins(logs[i].wake)-mins(logs[i-1].wake));
   d=Math.min(d,1440-d);diffs.push(d);}
  consistency=clamp(100-avg(diffs)/1.2,0,100);} // ~72min avg shift -> ~40%
 const performance=Math.round(clamp(0.6*sufficiency+0.2*(consistency??sufficiency)+0.2*(efficiency??sufficiency),0,100));
 const debt=logs.slice(-7).reduce((sum,x)=>sum+Math.max(0,x.need-x.hours),0);
 const needTonight=+(s.need+Math.min(1.5,debt*0.25)).toFixed(2);
 // estimated stage split (typical adult proportions, labelled estimated)
 const stages={deep:+(s.hours*0.18).toFixed(2),rem:+(s.hours*0.22).toFixed(2),
  light:+(s.hours*0.55).toFixed(2),awake:+(((s.awakeMin||0)/60)+s.hours*0.05).toFixed(2)};
 return{...s,sufficiency:Math.round(sufficiency),efficiency:efficiency&&Math.round(efficiency),
  consistency:consistency&&Math.round(consistency),performance,debt:+debt.toFixed(1),needTonight,stages};}
function healthspan(){const m=todayManual(),logs=sleepLogs(),sess=store.get("sessions",[]);
 const wk=sess.filter(s=>Date.now()-new Date(s.startedAt)<7*864e5);
 const zoneAt=(x,i)=>clamp(+((x.zones||[])[i])||0,0,10080); // ignore corrupt/negative legacy zones
 const z13=wk.reduce((s,x)=>s+zoneAt(x,1)+zoneAt(x,2)+zoneAt(x,3),0);
 const z45=wk.reduce((s,x)=>s+zoneAt(x,4)+zoneAt(x,5),0);
 const sd=sleepDetail();
 const inputs=[
  ["Sleep duration",sd?sd.hours:null,"7–9 h",v=>v>=7&&v<=9?0:v<7?(7-v)*1.5:(v-9)],
  ["Sleep consistency",sd?sd.consistency:null,"≥70%",v=>v>=70?0:(70-v)/15],
  ["Steps/day",m.steps||null,"~8,000",v=>v>=8000?0:(8000-v)/2000],
  ["Zones 1–3 min/wk",wk.length?Math.round(z13):null,"70–100",v=>v>=70?0:(70-v)/35],
  ["Zones 4–5 min/wk",wk.length?Math.round(z45):null,"7–10",v=>v>=7?0:(7-v)/3.5],
  ["Strength min/wk",m.strength??null,"≥40",v=>v>=40?0:(40-v)/20],
  ["VO₂ max",m.vo2||null,">44 (30M)",v=>v>=44?0:(44-v)/4],
  ["Resting HR",restingHR()||autoBase("rhr"),"<60 bpm (M)",v=>v<=60?0:(v-60)/5],
  ["Lean body mass %",m.lean||null,">80% (young M)",v=>v>=80?0:(80-v)/8]];
 const known=inputs.filter(i=>i[1]!=null);
 const age=saneAge();
 // Average penalty (not sum x9): a few bad inputs must not add 30 years.
 // Clamp to age-5 .. age+15 so estimate stays plausible.
 const wfAge=known.length>=3?+clamp(age+known.reduce((s,i)=>s+clamp(i[3](i[1]),-2,4),0)/known.length*3,age-5,age+15).toFixed(1):null;
 return{inputs,wfAge,known:known.length};}
/* ---- render ---- */
function setRing(id,valId,pct,text){$(id).style.setProperty("--p",pct||0);$(valId).textContent=text;}
function render(){const last=hrSeries[hrSeries.length-1];
 $("bpm").textContent=last?last.bpm:"--";
 const h=rmssd(rrSeries),r=restingHR(),m=todayManual();
 $("rmssd").textContent=h?h.toFixed(0)+" ms":"-- ms";
 $("rhr").textContent=r?r+" bpm":"-- bpm";
 if(hrSeries.length){const a=hrSeries.map(x=>x.bpm);
  $("avgmax").textContent=Math.round(avg(a))+" / "+Math.max(...a);}
 $("samples").textContent=hrSeries.length+" / "+rrSeries.length;
 $("rrNote").textContent=rrSeries.length?`RR intervals flowing ✓ (${rrSeries.length}) — HRV RMSSD is live${session?" · "+session.source:""}`
  :deviceType==="fitbit-air"?"RR intervals: none yet — enable Share heart rate in Google Health, wear snug, sit still"
  :"RR intervals: none yet — HRV needs them (sit still / sync history)";
 $("respVal").textContent=m.resp?m.resp+" /min · manual":"-- /min · manual/sync";
 $("spo2Val").textContent=m.spo2?m.spo2+" % · manual":"-- % · manual/sync";
 $("tempVal").textContent=m.temp?m.temp+" °C · manual":"-- °C · manual/sync";
 $("calVal").textContent=hrSeries.length>1?Math.round(calories(hrSeries))+" kcal · est":"-- kcal";
 const z=zoneMinutes(hrSeries);
 $("zones").innerHTML=z.map((min,i)=>`<div class="zone z${i}"><small>Zone ${i}</small><b>${min.toFixed(1)}m</b></div>`).join("");
 const rec=recovery(),st=strainFrom(hrSeries),sd=sleepDetail();
 setRing("ringRecovery","recoveryVal",rec,rec??"--");
 $("ringRecovery").style.setProperty("--c",rec>=67?"#2ee66b":rec>=34?"#ffcf3f":"#ff5c5c");
 if(rec!=null)$("recoveryNote").textContent=(rec>=67?"Green — primed":rec>=34?"Yellow — moderate":"Red — take it easy")+` · journal −${journalPenalty()}`+(recoveryProvisional?" · provisional (population baseline, builds personal baseline over 3–7 mornings)":"");
 else if(h)$("recoveryNote").textContent="Need HRV + resting HR — sit still 2–5 min";
 setRing("ringStrain","strainVal",st?st/21*100:0,st?st.toFixed(1):"--");
 if(st!=null)$("strainNote").textContent=st<10?"Light":st<14?"Moderate":st<18?"High":"All out";
 setRing("ringSleep","sleepVal",sd?sd.performance:0,sd?sd.performance:"--");
 if(sd){$("sleepNote").textContent=`${sd.hours}h of ${sd.need}h need · debt ${sd.debt}h`;
  $("sleepDetail").innerHTML=`Sufficiency <b>${sd.sufficiency}%</b> · Consistency <b>${sd.consistency??"--"}%</b> · Efficiency <b>${sd.efficiency??"--"}%</b><br>
  Stages est: deep ${sd.stages.deep}h · REM ${sd.stages.rem}h · light ${sd.stages.light}h · awake ${sd.stages.awake}h<br>
  Sleep debt (7d) <b>${sd.debt}h</b> · Need tonight <b>${sd.needTonight}h</b>`;}
 const hs=healthspan();
 $("ageVal").textContent=hs.wfAge?hs.wfAge+" yrs · est":"-- (need 3+ inputs)";
 $("paceVal").textContent=hs.wfAge?clamp(1+(hs.wfAge-saneAge())*0.15,-1,3).toFixed(2)+"× · est":"--×";
 $("stepsVal").textContent=m.steps?m.steps.toLocaleString()+" · manual":"-- · manual";
 $("vo2Val").textContent=m.vo2?m.vo2+" · manual":"-- · manual";
 $("healthspanList").innerHTML=hs.inputs.map(([n,v,t])=>
  `<div class="hs-row"><span>${n}</span><b>${v??"--"}</b><small>target ${t}</small></div>`).join("");
 renderTrends();drawChart();}
function renderTrends(){const sess=store.get("sessions",[]),logs=sleepLogs();
 const within=(arr,d)=>arr.filter(x=>Date.now()-new Date(x.startedAt||x.at)<d*864e5);
 const line=(label,arr,key)=>{const v=arr.map(x=>x[key]).filter(x=>x!=null);
  return v.length?`${label} ${avg(v).toFixed(1)} (n=${v.length})`:null;};
 const parts=[line("HRV 7d",within(sess,7),"rmssd"),line("HRV 30d",within(sess,30),"rmssd"),
  line("RHR 7d",within(sess,7),"rhr"),line("Strain 7d",within(sess,7),"strain"),
  line("Recovery 7d",within(sess,7),"recovery"),line("Sleep h 7d",within(logs,7),"hours"),
  histRecords.length?`History records synced: ${histRecords.length}`:null].filter(Boolean);
 $("trends").innerHTML=parts.length?parts.join(" · "):"Save sessions + sleep to see 7-day / 30-day averages.";}
function drawChart(){const c=$("chart"),ctx=c.getContext("2d");ctx.clearRect(0,0,c.width,c.height);
 const data=hrSeries.slice(-240);if(data.length<2)return;
 const vals=data.map(x=>x.bpm),min=Math.min(...vals)-5,max=Math.max(...vals)+5;
 ctx.beginPath();ctx.strokeStyle="#2ee66b";ctx.lineWidth=3;ctx.lineJoin="round";
 data.forEach((x,i)=>{const px=i/(data.length-1)*c.width,py=c.height-(x.bpm-min)/(max-min)*c.height;
  i?ctx.lineTo(px,py):ctx.moveTo(px,py);});ctx.stroke();}
/* ---- samples ---- */
function onSample(bpm,rrMs,t){if(bpm<25||bpm>230)return;
 hrSeries.push({t:t||Date.now(),bpm});
 (rrMs||[]).forEach(v=>{if(v>300&&v<2000)rrSeries.push(v);});
 if(hrSeries.length>40000)hrSeries.splice(0,2000);
 if(rrSeries.length>40000)rrSeries.splice(0,2000);
 render();}
let lastContact=null;
function parseHRMeasurement(dv){const flags=dv.getUint8(0);let off=1,bpm;
 lastContact=(flags>>1)&3; // 0/1 unsupported, 2 no contact, 3 contact
 if(flags&1){bpm=dv.getUint16(off,true);off+=2;}else{bpm=dv.getUint8(off);off+=1;}
 if(flags&8)off+=2;const rr=[];
 if(flags&16){while(off+1<dv.byteLength){rr.push(dv.getUint16(off,true)/1024*1000);off+=2;}}
 onSample(bpm,rr);}
/* ---- custom protocol ---- */
function crc8(bytes){let crc=0;for(const b of bytes){crc^=b;
 for(let i=0;i<8;i++)crc=(crc&0x80)?((crc<<1)^0x07)&0xff:(crc<<1)&0xff;}return crc;}
const CRC_TABLE=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;
 for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(bytes){let c=0xFFFFFFFF;for(const b of bytes)c=CRC_TABLE[(c^b)&0xff]^(c>>>8);
 return (c^0xFFFFFFFF)>>>0;}
function buildFrame(type,cmd,data){const payload=[type,seq++&0xff,cmd,...data];
 const len=payload.length+4,lenBytes=[len&0xff,(len>>8)&0xff];
 const crc=crc32(payload);
 return new Uint8Array([0xAA,...lenBytes,crc8(lenBytes),...payload,
  crc&0xff,(crc>>8)&0xff,(crc>>16)&0xff,(crc>>24)&0xff]);}
async function sendCmd(cmd,data,label){if(!cmdChar)throw new Error("custom service not connected");
 const frame=buildFrame(0x23,cmd,data);
 try{await cmdChar.writeValueWithResponse(frame);}
 catch{await cmdChar.writeValueWithoutResponse(frame);}
 logPkt(`→ ${label||("cmd 0x"+cmd.toString(16))} (${frame.length}B)`);}
async function setClock(){const ts=Math.floor(Date.now()/1000);
 await sendCmd(0x0A,[ts&0xff,(ts>>8)&0xff,(ts>>16)&0xff,(ts>>24)&0xff,0x01],"SET_CLOCK 5-byte");
 $("protoStatus").textContent="SET_CLOCK sent (fire-and-forget, no ack expected). Fixes RTC after deep discharge so flash logging resumes.";}
async function syncHistory(){if(!cmdChar)return;
 $("protoStatus").textContent="History sync started — keep strap worn + page open. Multi-day drain can take a long time; records merge as they arrive.";
 try{await setClock();
  await sendCmd(0x60,[],"ENTER_HIGH_FREQ_SYNC (96)");
  await sendCmd(0x16,[0x00],"SEND_HISTORICAL_DATA");
 }catch(e){logPkt("sync error: "+e.message);
  $("protoStatus").textContent="Sync failed: "+e.message+" — standard HR still works. Custom service may need bonded link: forget strap everywhere, reconnect, accept pairing prompt.";}}
function parseCustomPacket(bytes){ // bytes: full frame
 if(bytes.length<8||bytes[0]!==0xAA)return;
 const type=bytes[4],seqB=bytes[5],cmd=bytes[6];
 const data=bytes.slice(7,bytes.length-4);
 const dv=new DataView(new Uint8Array(data).buffer);
 if(type===0x2F&&data.length>=24){ // historical V24
  const ts=dv.getUint32(4,true),bpm=data[14],rrCount=Math.min(data[15],4),rr=[];
  for(let i=0;i<rrCount;i++){const v=dv.getUint16(16+i*2,true);if(v>300&&v<2000)rr.push(v);}
  let temp=null;for(const off of[46,50,54]){if(data.length>=off+4){
   const f=dv.getFloat32(off,true);if(f>25&&f<42){temp=+f.toFixed(1);break;}}}
  const accel=data.length>=45?[dv.getFloat32(33,true),dv.getFloat32(37,true),dv.getFloat32(41,true)]
   .map(v=>+v.toFixed(3)):null;
  const rec={ts,bpm,rr,temp,accel,
   spo2Raw:data.length>=65?[dv.getUint16(61,true),dv.getUint16(63,true)]:null,
   tempRaw:data.length>=67?dv.getUint16(65,true):null,
   respRaw:data.length>=75?dv.getUint16(73,true):null};
  if(ts>1577836800&&bpm>=25&&bpm<=230){
   if(!histRecords.some(r=>r.ts===ts)){histRecords.push(rec);}
   onSample(bpm,rr,ts*1000);
   if(histRecords.length%50===0){store.set("history",histRecords.slice(-20000));render();}
  }
  if(histRecords.length%100===1)logPkt(`← HISTORICAL ts=${new Date(ts*1000).toISOString()} bpm=${bpm} rr=[${rr}] temp=${temp??"raw "+rec.tempRaw} spo2Raw=${rec.spo2Raw} respRaw=${rec.respRaw} total=${histRecords.length}`);
 }else if(type===0x28&&data.length>=16){ // realtime: HR header at 14/15 (community decode)
  const bpm=data[14],rrCount=Math.min(data[15]||0,4),rr=[];
  for(let i=0;i<rrCount&&16+i*2+1<data.length;i++){const v=dv.getUint16(16+i*2,true);
   if(v>300&&v<2000)rr.push(v);}
  if(bpm>=25&&bpm<=230)onSample(bpm,rr);
 }else if(type===0x31){ // metadata: subtype in cmd/seq area; HISTORY_END carries trim@10
  const sub=cmd;
  logPkt(`← METADATA sub=${sub} len=${data.length}`);
  if(sub===2&&data.length>=18){ // HISTORY_END -> ACK [0x01]+data[10:18]
   sendCmd(0x17,[0x01,...data.slice(10,18)],"HISTORICAL_DATA_RESULT ACK").catch(e=>logPkt("ACK error "+e.message));}
  if(sub===3){store.set("history",histRecords.slice(-20000));
   $("protoStatus").textContent=`History sync complete: ${histRecords.length} records stored. HRV/trends updated from flash RR intervals.`;
   logPkt("← HISTORY_COMPLETE");render();}
 }else if(type===0x32){const txt=new TextDecoder().decode(new Uint8Array(data));
  logPkt("← CONSOLE "+txt.slice(0,160));
  if(txt.includes("RTC timestamp")&&txt.includes("invalid"))
   $("protoStatus").textContent="Strap RTC invalid (deep discharge) — SET_CLOCK sent automatically on sync; wear strap and sync again so flash logging resumes.";
 }else if(type===0x24){logPkt(`← CMD_RESPONSE cmd=0x${cmd.toString(16)} data=${[...data].map(b=>b.toString(16).padStart(2,"0")).join("")}`);
 }else if(type===0x30){logPkt(`← EVENT cmd=0x${cmd.toString(16)} len=${data.length} (temp/battery/wrist events live here)`);}
}
function onCustomNotify(e){const chunk=[...new Uint8Array(e.target.value.buffer)];
 rxBuf.push(...chunk);
 while(rxBuf.length>=4){const start=rxBuf.indexOf(0xAA);
  if(start<0){rxBuf=[];break;} if(start>0)rxBuf=rxBuf.slice(start);
  if(rxBuf.length<4)break;
  const len=rxBuf[1]|(rxBuf[2]<<8),total=4+len;
  if(len<4||len>4096){rxBuf=rxBuf.slice(1);continue;}
  if(rxBuf.length<total)break;
  parseCustomPacket(rxBuf.slice(0,total));rxBuf=rxBuf.slice(total);}}
async function tryCustom(){try{
  const svc=await server.getPrimaryService(CUSTOM);
  cmdChar=await svc.getCharacteristic(CH(2));
  for(const n of[3,4,5]){try{const c=await svc.getCharacteristic(CH(n));
   await c.startNotifications();c.addEventListener("characteristicvaluechanged",onCustomNotify);
   logPkt(`custom notify on 6108000${n} ✓`);}catch(e){logPkt(`6108000${n} unavailable: ${e.message}`);}}
  $("protoStatus").textContent="Custom protocol connected ✓ — SET_CLOCK + Sync history enabled. Standard HR still streaming as fallback.";
  await setClock().catch(e=>logPkt("SET_CLOCK error "+e.message));
 }catch(e){cmdChar=null;
  $("protoStatus").textContent="Custom service not reachable ("+e.message+"). Standard HR only — HRV depends on RR in standard channel. Forget strap in official app/phone, reconnect, accept any pairing prompt for bonded custom link.";
  logPkt("custom service failed: "+e.message);}
 setConn(true,"Connected · "+(device.name||"strap"));}
/* ---- connect / demo ---- */
async function connect(){if(!navigator.bluetooth){
  alert("Web Bluetooth not supported here. Use Chrome on laptop/desktop or Android, or Bluefy browser on iPhone. iOS Safari cannot connect — install the PWA for dashboard, sync in Chrome/Bluefy.");return;}
 deviceType=document.querySelector('input[name="deviceType"]:checked')?.value||"whoop";
 const label=DEVICE_LABELS[deviceType];
 try{
  // Air/Any: standard HR service only. Whoop: standard HR + optional custom protocol service.
  const optional=deviceType==="whoop"
   ?["battery_service","device_information",CUSTOM]
   :["battery_service","device_information"];
  device=await navigator.bluetooth.requestDevice({filters:[{services:["heart_rate"]}],
   optionalServices:optional});
  device.addEventListener("gattserverdisconnected",()=>{saveSession();cmdChar=null;setConn(false,"Disconnected");});
  server=await device.gatt.connect();
  const svc=await server.getPrimaryService("heart_rate");
  const ch=await svc.getCharacteristic("heart_rate_measurement");
  await ch.startNotifications();
  ch.addEventListener("characteristicvaluechanged",e=>parseHRMeasurement(e.target.value));
  try{const bs=await server.getPrimaryService("battery_service");
   const bc=await bs.getCharacteristic("battery_level");
   const v=await bc.readValue();$("battery").textContent="🔋 "+v.getUint8(0)+"%";
   await bc.startNotifications();
   bc.addEventListener("characteristicvaluechanged",e=>$("battery").textContent="🔋 "+e.target.value.getUint8(0)+"%");
  }catch{$("battery").textContent="🔋 n/a";}
  session={startedAt:new Date().toISOString(),deviceType,
   source:(device.name||label)+" · "+label};
  setConn(true,"Connected · "+(device.name||label));
  if(deviceType==="whoop"){tryCustom();}
  else{cmdChar=null;
   $("protoStatus").textContent=label+": standard HR service connected. RR intervals feed HRV RMSSD directly — watch RR count climb. No custom protocol / history sync for this device; steps/sleep/SpO₂ need Google Health API (future) or manual log.";
   logPkt(label+" connected via standard HR 0x180D/0x2A37 (no custom protocol)");}
 }catch(e){setConn(false,"Not connected");
  if(e.name!=="NotFoundError")alert("Connect failed: "+e.message+"\n\n"+(deviceType==="fitbit-air"
   ?"Check: Share heart rate ON in Google Health (Connections → Air → Share heart rate), sharing session open, Air worn snug + charged, Chrome or Bluefy (not Safari)."
   :"Check: charged, worn snug, forgotten from official Whoop app + phone Bluetooth, Chrome or Bluefy (not Safari)."));}}
function startDemo(){stopDemo();session={startedAt:new Date().toISOString(),source:"Demo (simulated)"};
 setConn(true,"Demo mode — simulated strap, NOT real data");let bpm=62;
 demoTimer=setInterval(()=>{bpm=clamp(bpm+(Math.random()-0.46)*6,52,150);
  onSample(Math.round(bpm),[60000/bpm+(Math.random()-0.5)*70,60000/bpm+(Math.random()-0.5)*70]);},1000);}
function stopDemo(){if(demoTimer){clearInterval(demoTimer);demoTimer=null;}}
function disconnect(){stopDemo();saveSession();
 if(device&&device.gatt.connected)device.gatt.disconnect();
 cmdChar=null;setConn(false,"Not connected");}
function saveSession(){if(!session||hrSeries.length<10){session=null;return;}
 const a=hrSeries.map(x=>x.bpm),m=todayManual();
 const rec={...session,endedAt:new Date().toISOString(),samples:a.length,rrCount:rrSeries.length,
  avg:Math.round(avg(a)),max:Math.max(...a),rhr:restingHR(),
  rmssd:rmssd(rrSeries)?+rmssd(rrSeries).toFixed(1):null,
  strain:strainFrom(hrSeries)?+strainFrom(hrSeries).toFixed(1):null,
  calories:Math.max(0,Math.round(calories(hrSeries))),
  zones:zoneMinutes(hrSeries).map(v=>+Math.max(0,v).toFixed(1)),
  recovery:recovery(),recoveryProvisional,resp:m.resp||null,temp:m.temp||null,spo2:m.spo2||null};
 const all=store.get("sessions",[]);all.push(rec);store.set("sessions",all.slice(-365));
 session=null;renderSessions();render();pushCloud();}
function renderSessions(){const all=store.get("sessions",[]).slice().reverse();
 $("sessions").innerHTML=all.length?all.map(s=>`<div class="session">
  <span><b>${new Date(s.startedAt).toLocaleString()}</b> · ${s.source}</span>
  <span>avg ${s.avg} · max ${s.max} · RHR ${s.rhr??"--"} · HRV ${s.rmssd??"--"}ms · strain ${s.strain??"--"} · ${s.calories??"--"}kcal · recovery ${s.recovery??"--"}</span></div>`).join("")
  :'<p class="hint">No sessions yet. Connect the strap or run Demo mode — a session saves when you disconnect.</p>';}

/* ---- cloud sync (Supabase daily_metrics, sync-code gated) ---- */
async function sha256hex(text){const buf=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
 return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,"0")).join("");}
function cloudCfg(){return store.get("cloud",null);}
function cloudStatus(t){const el=$("cloudStatus");if(el)el.textContent=t;}
async function cloudConfig(){ // local settings first, else Vercel env via /api/config
 const c=cloudCfg();if(c&&c.code)return c;return null;}
async function cloudHeaders(cfg){const hash=await sha256hex(cfg.code);
 return{hash,headers:{apikey:cfg.anonKey,Authorization:"Bearer "+cfg.anonKey,
  "Content-Type":"application/json","x-sync-hash":hash}};}
function buildDailyRow(hash){const sess=store.get("sessions",[]);
 const today=localDate();
 const last=[...sess].reverse().find(x=>!String(x.source||"").startsWith("Demo"));
 const sd=sleepDetail(),m=todayManual(),hs=healthspan();
 return{sync_code_hash:hash,metric_date:today,
  device:(last&&last.deviceType)||deviceType||"whoop",
  recovery:(()=>{const v=(last&&last.recovery)??recovery();return v==null?null:clamp(Math.round(v),1,99);})(),hrv_rmssd_ms:(last&&last.rmssd)??(rmssd(rrSeries)?+rmssd(rrSeries).toFixed(1):null),
  resting_hr:(last&&last.rhr)??restingHR(),strain:(last&&last.strain)??(strainFrom(hrSeries)?+strainFrom(hrSeries).toFixed(1):null),
  sleep_performance:sd?sd.performance:null,sleep_hours:sd?sd.hours:null,sleep_need:sd?sd.need:null,
  sleep_stages:sd?sd.stages:null,respiratory_rate:m.resp||null,spo2:m.spo2||null,
  skin_temp_c:m.temp||null,steps:m.steps||null,journal:m.journal||{},
  payload:{source:last?last.source:null,avg:last?last.avg:null,max:last?last.max:null,
   calories:last?Math.max(0,+last.calories||0):null,
   zones:last?(last.zones||[]).map(v=>clamp(+v||0,0,10080)):null,
   recovery_provisional:!!((last&&last.recoveryProvisional)||recoveryProvisional),
   whoopfree_age:hs.wfAge==null?null:clamp(hs.wfAge,saneAge()-5,saneAge()+15),sleep_debt:sd?sd.debt:null,need_tonight:sd?sd.needTonight:null},
  updated_at:new Date().toISOString()};}
async function pushCloud(){const cfg=await cloudConfig();
 if(!cfg){cloudStatus("Cloud: enter your sync code below once — everything else is pre-configured.");return false;}
 try{const row=buildDailyRow("");delete row.sync_code_hash;
  const r=await fetch("/api/metrics",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:cfg.code,metric:row})});
  if(!r.ok)throw new Error("HTTP "+r.status+" "+(await r.text()).slice(0,160));
  cloudStatus("☁️ Synced "+row.metric_date+" ("+row.device+") at "+new Date().toLocaleTimeString()+" — view in Muse dashboard / any device with same sync code.");
  return true;}catch(e){cloudStatus("☁️ Sync failed: "+e.message);return false;}}
async function pullCloud(){const cfg=await cloudConfig();
 if(!cfg){cloudStatus("Cloud: enter your sync code below once — everything else is pre-configured.");return;}
 try{const r=await fetch("/api/metrics?days=30&code="+encodeURIComponent(cfg.code));
  if(!r.ok)throw new Error("HTTP "+r.status+" "+(await r.text()).slice(0,160));
  const rows=(await r.json()).metrics||[];store.set("cloudDaily",rows);renderCloud(rows);
  cloudStatus("☁️ Pulled "+rows.length+" day(s) from cloud (last 30d). Latest: "+(rows[0]?rows[0].metric_date+" recovery "+(rows[0].recovery??"--"):"none yet — save a session/sleep to push first day."));
 }catch(e){cloudStatus("☁️ Pull failed: "+e.message);}}
function renderCloud(rows){rows=rows||store.get("cloudDaily",[]);const el=$("cloudList");if(!el)return;
 el.innerHTML=rows.length?rows.slice(0,14).map(r=>`<div class="session"><span><b>${r.metric_date}</b> · ${r.device}</span>
  <span>recovery ${r.recovery??"--"} · HRV ${r.hrv_rmssd_ms??"--"}ms · RHR ${r.resting_hr??"--"} · strain ${r.strain??"--"} · sleep ${r.sleep_hours??"--"}h (${r.sleep_performance??"--"}%)</span></div>`).join("")
  :'<p class="hint">No cloud days yet. Configure below, save a session/sleep/journal, it pushes automatically.</p>';}

/* ---- wiring ---- */
document.querySelectorAll('input[name="deviceType"]').forEach(r=>r.addEventListener("change",()=>{
 deviceType=r.value;$("connectBtn").textContent="⌁ Connect "+DEVICE_LABELS[deviceType];
 $("airCard").style.borderColor=deviceType==="fitbit-air"?"#2ee66b":"";
 $("protoStatus").textContent=deviceType==="whoop"
  ?"Whoop: standard HR connects first; custom service is tried automatically after."
  :DEVICE_LABELS[deviceType]+": standard HR + RR intervals only. "+(deviceType==="fitbit-air"?"Enable Share heart rate in Google Health first.":"");
 render();}));
$("connectBtn").onclick=connect;$("demoBtn").onclick=startDemo;$("disconnectBtn").onclick=disconnect;
$("syncBtn").onclick=()=>syncHistory();$("clockBtn").onclick=()=>setClock().catch(e=>alert(e.message));
$("saveSleep").onclick=()=>{const hours=+$("sleepHours").value;if(!hours)return alert("Enter hours slept");
 const logs=sleepLogs();const[ bh,bm]=$("bedTime").value.split(":").map(Number);
 const[wh,wm]=$("wakeTime").value.split(":").map(Number);
 let inBed=(wh*60+wm)-(bh*60+bm);if(inBed<=0)inBed+=1440;inBed/=60;
 logs.push({at:new Date().toISOString(),bed:$("bedTime").value,wake:$("wakeTime").value,
  hours,need:+$("sleepNeed").value||8,awakeMin:+$("awakeMin").value||0,inBed:+inBed.toFixed(2)});
 store.set("sleepLogs",logs.slice(-365));store.set("sleep",{hours,need:+$("sleepNeed").value||8});render();pushCloud();};
$("saveBase").onclick=()=>{store.set("baselines",{age:$("age").value,weight:$("weight").value,
 baseHrv:$("baseHrv").value,baseRhr:$("baseRhr").value,baseResp:$("baseResp").value,baseTemp:$("baseTemp").value});render();};
$("saveManual").onclick=()=>{const all=store.get("manual",{});
 all[localDate()]={spo2:+$("manSpo2").value||null,temp:+$("manTemp").value||null,
  resp:+$("manResp").value||null,steps:+$("manSteps").value||null,strength:+$("manStrength").value||null,
  vo2:+$("manVo2").value||null,lean:+$("manLean").value||null,
  journal:{alcohol:$("jAlcohol").checked,caffeine:$("jCaffeine").checked,workout:$("jWorkout").checked,
   ill:$("jIll").checked,lateMeal:$("jLateMeal").checked}};
 store.set("manual",all);render();pushCloud();alert("Saved today ✓ Recovery/Healthspan updated.");};
$("workoutStart").onclick=()=>{workoutStartIdx=hrSeries.length;
 $("workoutStart").disabled=true;$("workoutEnd").disabled=false;
 $("workoutDetail").textContent="Workout recording… stay connected, End when done.";};
$("workoutEnd").onclick=()=>{const seg=hrSeries.slice(workoutStartIdx||0);
 $("workoutStart").disabled=false;$("workoutEnd").disabled=true;
 if(seg.length<2){$("workoutDetail").textContent="No HR samples in workout window.";return;}
 const a=seg.map(x=>x.bpm);
 $("workoutDetail").innerHTML=`Workout strain <b>${strainFrom(seg).toFixed(1)}/21</b> · avg ${Math.round(avg(a))} · max ${Math.max(...a)} · ${Math.round(calories(seg))} kcal · zones ${zoneMinutes(seg).map(v=>v.toFixed(0)+"m").join(" / ")}`;};
function download(name,text,type){const a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();}
$("exportJson").onclick=()=>download("whoopfree-export.json",JSON.stringify(
 {sessions:store.get("sessions",[]),sleepLogs:sleepLogs(),manual:store.get("manual",{}),
  history:histRecords,baselines:store.get("baselines",null)},null,2),"application/json");
$("exportCsv").onclick=()=>{const rows=[["startedAt","source","avg","max","rhr","rmssd","strain","calories","recovery"],
 ...store.get("sessions",[]).map(s=>[s.startedAt,s.source,s.avg,s.max,s.rhr,s.rmssd,s.strain,s.calories,s.recovery])];
 download("whoopfree-sessions.csv",rows.map(r=>r.map(v=>v??"").join(",")).join("\n"),"text/csv");};
$("clearBtn").onclick=()=>{if(confirm("Clear saved sessions/sleep/history in this browser?")){
 store.set("sessions",[]);store.set("sleepLogs",[]);store.set("history",[]);histRecords=[];
 renderSessions();render();}};
$("saveCloud").onclick=async()=>{let url=$("cloudUrl").value.trim(),anonKey=$("cloudAnon").value.trim();const code=$("cloudCode").value.trim();
 if(!url||!anonKey){try{const j=await(await fetch("/api/config")).json();url=j.supabaseUrl||url;anonKey=j.anonKey||anonKey;$("cloudUrl").value=url;$("cloudAnon").value=anonKey;}catch{}}
 if(code.length<16)return alert("Sync code must be at least 16 random characters — it is the password to your metrics. Same code on every device + Muse dashboard.");
 if(url&&!url.startsWith("https://"))return alert("Supabase URL must start https://");
 store.set("cloud",{url,anonKey,code});cloudStatus("Cloud settings saved in this browser only (never in repo). Pulling…");await pullCloud();await pushCloud();};
$("syncNow").onclick=async()=>{await pushCloud();await pullCloud();};
$("clearCloud").onclick=()=>{store.set("cloud",null);store.set("cloudDaily",[]);
 $("cloudUrl").value="";$("cloudAnon").value="";$("cloudCode").value="";renderCloud([]);
 cloudStatus("Cloud settings cleared from this browser.");};
let deferredInstall=null;
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;$("installBtn").hidden=false;});
$("installBtn").onclick=async()=>{if(deferredInstall){deferredInstall.prompt();await deferredInstall.userChoice;}
 else alert("iPhone: Safari Share → Add to Home Screen. Android/desktop Chrome: ⋮ → Install app.");};
if("serviceWorker" in navigator)navigator.serviceWorker.register("sw.js").catch(()=>{});
(function init(){const b=store.get("baselines",null);
 if(b){$("age").value=clamp(+b.age||26,10,100);$("weight").value=b.weight||"";$("baseHrv").value=b.baseHrv||"";
  $("baseRhr").value=b.baseRhr||"";$("baseResp").value=b.baseResp||"";$("baseTemp").value=b.baseTemp||"";}
 const m=todayManual();
 if(m.spo2)$("manSpo2").value=m.spo2;if(m.temp)$("manTemp").value=m.temp;
 if(m.resp)$("manResp").value=m.resp;if(m.steps)$("manSteps").value=m.steps;
 if(m.strength)$("manStrength").value=m.strength;if(m.vo2)$("manVo2").value=m.vo2;
 if(m.lean)$("manLean").value=m.lean;
 $("supportHint").textContent=navigator.bluetooth
  ?"Web Bluetooth available ✓ — Chrome + charged, unpaired strap. Install as app for dashboard; sync here."
  :"⚠️ No Web Bluetooth in this browser (iOS Safari). Dashboard/PWA works here; connect Whoop/Fitbit Air in laptop/Android Chrome or iPhone Bluefy.";
 const cc=cloudCfg();if(cc){$("cloudUrl").value=cc.url||"";$("cloudAnon").value=cc.anonKey||"";$("cloudCode").value=cc.code||"";}
 fetch("/api/config").then(r=>r.json()).then(j=>{if(j.configured){if(!$("cloudUrl").value)$("cloudUrl").value=j.supabaseUrl;if(!$("cloudAnon").value)$("cloudAnon").value=j.anonKey;}}).catch(()=>{});
 renderCloud();renderSessions();render();pullCloud();})();
