"use strict";
/* WhoopFree — personal prototype.
   Standard BLE Heart Rate Service (0x180D), Heart Rate Measurement (0x2A37).
   Flags bit0: HR uint16; bit3: energy expended; bit4: RR intervals (1/1024 s units).
   Scores are documented approximations, NOT official Whoop scores. */
const $=id=>document.getElementById(id);
const store={
  get(k,d){try{const v=localStorage.getItem("whoopfree:"+k);return v?JSON.parse(v):d}catch{return d}},
  set(k,v){localStorage.setItem("whoopfree:"+k,JSON.stringify(v))}
};
let device=null,server=null,demoTimer=null,session=null;
const hrSeries=[]; // {t,bpm}
const rrSeries=[]; // ms

function setConn(on,text){$("connText").textContent=text;document.querySelector(".dot").classList.toggle("on",on);
  $("disconnectBtn").disabled=!on;$("connectBtn").disabled=on;}

function rmssd(rr){if(rr.length<3)return null;let s=0,n=0;
  for(let i=1;i<rr.length;i++){const d=rr[i]-rr[i-1];if(Math.abs(d)<400){s+=d*d;n++}} // drop artifacts
  return n?Math.sqrt(s/n):null;}
function percentile(a,p){if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*s.length))];}
function restingHR(){return percentile(hrSeries.map(x=>x.bpm),0.05);}
function maxHR(){const age=+$("age").value||26;return 220-age;}
/* Strain approximation: Edwards TRIMP-like zone minutes, log-scaled to 0-21.
   zones by %HRmax: <50:0 50-60:1 60-70:2 70-80:3 80-90:4 90+:5 weight/min */
function strain(){if(hrSeries.length<2)return null;const mx=maxHR();let load=0;
  for(let i=1;i<hrSeries.length;i++){const dt=Math.min(5,(hrSeries[i].t-hrSeries[i-1].t)/1000)/60;
    const pct=hrSeries[i].bpm/mx;const w=pct<.5?0:pct<.6?1:pct<.7?2:pct<.8?3:pct<.9?4:5;load+=w*dt;}
  return Math.min(21,21*(1-Math.exp(-load/90)));} // ~90 weighted-min -> ~13.3, saturating
/* Recovery approximation: 50 base, +/- HRV vs baseline (log ratio, capped),
   -/+ resting HR vs baseline. Needs baselines; auto-seeds from saved sessions. */
function recovery(){const h=rmssd(rrSeries),r=restingHR();if(!h||!r)return null;
  const bh=+$("baseHrv").value||autoBase("rmssd"),br=+$("baseRhr").value||autoBase("rhr");
  if(!bh||!br)return null;
  const score=50+55*Math.log(h/bh)-2.2*(r-br);
  return Math.max(1,Math.min(99,Math.round(score)));}
function autoBase(key){const s=store.get("sessions",[]).filter(x=>x[key]);if(s.length<2)return null;
  const vals=s.slice(-14).map(x=>x[key]);return vals.reduce((a,b)=>a+b,0)/vals.length;}
function sleepScore(){const s=store.get("sleep",null);if(!s)return null;
  return Math.max(0,Math.min(100,Math.round(100*s.hours/s.need)));}

function setRing(id,valId,pct,text){$(id).style.setProperty("--p",pct||0);$(valId).textContent=text;}
function render(){
  const last=hrSeries[hrSeries.length-1];
  $("bpm").textContent=last?last.bpm:"--";
  const h=rmssd(rrSeries),r=restingHR();
  $("rmssd").textContent=h?h.toFixed(0)+" ms":"-- ms";
  $("rhr").textContent=r?r+" bpm":"-- bpm";
  if(hrSeries.length){const a=hrSeries.map(x=>x.bpm);
    $("avgmax").textContent=Math.round(a.reduce((x,y)=>x+y,0)/a.length)+" / "+Math.max(...a);}
  $("samples").textContent=hrSeries.length;
  const rec=recovery(),st=strain(),sl=sleepScore();
  setRing("ringRecovery","recoveryVal",rec,rec??"--");
  if(rec!=null)$("recoveryNote").textContent=rec>=67?"Green — primed":rec>=34?"Yellow — moderate":"Red — take it easy";
  else if(h)$("recoveryNote").textContent="Save baselines (or 2+ sessions) to unlock";
  setRing("ringStrain","strainVal",st?st/21*100:0,st?st.toFixed(1):"--");
  setRing("ringSleep","sleepVal",sl,sl??"--");
  drawChart();
}
function drawChart(){const c=$("chart"),ctx=c.getContext("2d");ctx.clearRect(0,0,c.width,c.height);
  const data=hrSeries.slice(-180);if(data.length<2)return;
  const vals=data.map(x=>x.bpm),min=Math.min(...vals)-5,max=Math.max(...vals)+5;
  ctx.beginPath();ctx.strokeStyle="#2ee66b";ctx.lineWidth=3;ctx.lineJoin="round";
  data.forEach((x,i)=>{const px=i/(data.length-1)*c.width,py=c.height-(x.bpm-min)/(max-min)*c.height;
    i?ctx.lineTo(px,py):ctx.moveTo(px,py);});
  ctx.stroke();}

function onSample(bpm,rrMs){
  if(bpm<25||bpm>230)return;
  hrSeries.push({t:Date.now(),bpm});
  (rrMs||[]).forEach(v=>{if(v>300&&v<2000)rrSeries.push(v);});
  if(hrSeries.length>20000)hrSeries.splice(0,1000);
  if(rrSeries.length>20000)rrSeries.splice(0,1000);
  render();
}
function parseHRMeasurement(dv){
  const flags=dv.getUint8(0);let off=1,bpm;
  if(flags&1){bpm=dv.getUint16(off,true);off+=2;}else{bpm=dv.getUint8(off);off+=1;}
  if(flags&8)off+=2; // energy expended
  const rr=[];
  if(flags&16){while(off+1<dv.byteLength){rr.push(dv.getUint16(off,true)/1024*1000);off+=2;}}
  onSample(bpm,rr);
}

async function connect(){
  if(!navigator.bluetooth){alert("Web Bluetooth not supported here. Use Chrome on laptop/desktop or Android. iOS Safari cannot connect.");return;}
  try{
    device=await navigator.bluetooth.requestDevice({
      filters:[{services:["heart_rate"]}],
      optionalServices:["battery_service","device_information"]
    });
    device.addEventListener("gattserverdisconnected",()=>{saveSession();setConn(false,"Disconnected");});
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
    }catch(e){$("battery").textContent="🔋 n/a";}
    session={startedAt:new Date().toISOString(),source:device.name||"Whoop 4.0"};
    setConn(true,"Connected · "+(device.name||"strap"));
  }catch(e){setConn(false,"Not connected");
    if(e.name!=="NotFoundError")alert("Connect failed: "+e.message+"\n\nCheck: strap charged, worn snug, forgotten from official Whoop app + phone Bluetooth, Chrome (not Safari).");}
}
function startDemo(){
  stopDemo();session={startedAt:new Date().toISOString(),source:"Demo"};
  setConn(true,"Demo mode — simulated strap");
  let bpm=62;
  demoTimer=setInterval(()=>{bpm=Math.max(52,Math.min(150,bpm+(Math.random()-0.46)*6));
    const rr=[60000/bpm+(Math.random()-0.5)*70,60000/bpm+(Math.random()-0.5)*70];
    onSample(Math.round(bpm),rr);},1000);
}
function stopDemo(){if(demoTimer){clearInterval(demoTimer);demoTimer=null;}}
function disconnect(){stopDemo();saveSession();
  if(device&&device.gatt.connected)device.gatt.disconnect();
  setConn(false,"Not connected");}
function saveSession(){
  if(!session||hrSeries.length<10){session=null;return;}
  const a=hrSeries.map(x=>x.bpm);
  const rec={...session,endedAt:new Date().toISOString(),samples:a.length,
    avg:Math.round(a.reduce((x,y)=>x+y,0)/a.length),max:Math.max(...a),
    rhr:restingHR(),rmssd:rmssd(rrSeries)?+rmssd(rrSeries).toFixed(1):null,
    strain:strain()?+strain().toFixed(1):null,recovery:recovery()};
  const all=store.get("sessions",[]);all.push(rec);store.set("sessions",all.slice(-200));
  session=null;renderSessions();
}
function renderSessions(){
  const all=store.get("sessions",[]).slice().reverse();
  $("sessions").innerHTML=all.length?all.map(s=>`<div class="session">
    <span><b>${new Date(s.startedAt).toLocaleString()}</b> · ${s.source}</span>
    <span>avg ${s.avg} · max ${s.max} · RHR ${s.rhr??"--"} · HRV ${s.rmssd??"--"} ms · strain ${s.strain??"--"} · recovery ${s.recovery??"--"}</span></div>`).join("")
    :'<p class="hint">No sessions yet. Connect the strap or run Demo mode — a session saves when you disconnect.</p>';
}

$("connectBtn").onclick=connect;
$("demoBtn").onclick=startDemo;
$("disconnectBtn").onclick=disconnect;
$("saveSleep").onclick=()=>{const hours=+$("sleepHours").value,need=+$("sleepNeed").value||8;
  if(!hours)return alert("Enter hours slept");store.set("sleep",{hours,need,at:new Date().toISOString()});render();};
$("saveBase").onclick=()=>{store.set("baselines",{age:$("age").value,baseHrv:$("baseHrv").value,baseRhr:$("baseRhr").value});render();};
$("exportBtn").onclick=()=>{const blob=new Blob([JSON.stringify({sessions:store.get("sessions",[]),sleep:store.get("sleep",null)},null,2)],{type:"application/json"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="whoopfree-export.json";a.click();};
$("clearBtn").onclick=()=>{if(confirm("Clear saved sessions in this browser?")){store.set("sessions",[]);renderSessions();}};

(function init(){
  const b=store.get("baselines",null);
  if(b){$("age").value=b.age||26;$("baseHrv").value=b.baseHrv||"";$("baseRhr").value=b.baseRhr||"";}
  const s=store.get("sleep",null);if(s){$("sleepHours").value=s.hours;$("sleepNeed").value=s.need;}
  $("supportHint").textContent=navigator.bluetooth
    ?"Web Bluetooth available in this browser ✓ — Chrome + charged, unpaired strap and you're in."
    :"⚠️ Web Bluetooth NOT available in this browser. Open this page in Chrome on laptop/desktop (iOS Safari can't connect). Demo mode still works.";
  renderSessions();render();
})();
