// WhoopFree cloud metrics: private Vercel Blob, AES-256-GCM encrypted with
// key derived from sync code. GET ?code=&days=30 | POST {code,metric} | DELETE {code,metric_date,device}
const crypto=require("crypto");
const {put,get,list}=require("@vercel/blob");
const sha=s=>crypto.createHash("sha256").update(s).digest();
const hashHex=s=>sha(s).toString("hex");
function enc(code,obj){const iv=crypto.randomBytes(12);const c=crypto.createCipheriv("aes-256-gcm",sha(code),iv);
 const data=Buffer.concat([c.update(JSON.stringify(obj),"utf8"),c.final()]);
 return JSON.stringify({v:1,iv:iv.toString("base64"),tag:c.getAuthTag().toString("base64"),data:data.toString("base64")});}
function dec(code,text){const j=JSON.parse(text);const d=crypto.createDecipheriv("aes-256-gcm",sha(code),Buffer.from(j.iv,"base64"));
 d.setAuthTag(Buffer.from(j.tag,"base64"));return JSON.parse(Buffer.concat([d.update(Buffer.from(j.data,"base64")),d.final()]).toString("utf8"));}
async function readAll(code){const path=`metrics/${hashHex(code)}.json`;
 try{const r=await get(path,{access:"private",useCache:false});
  if(!r||!r.stream)return[];const text=await new Response(r.stream).text();return dec(code,text);}
 catch{return[];}}
async function writeAll(code,rows){await put(`metrics/${hashHex(code)}.json`,enc(code,rows),
 {access:"private",contentType:"application/json",addRandomSuffix:false,allowOverwrite:true,cacheControlMaxAge:0});}
module.exports=async(req,res)=>{res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Cache-Control","no-store");
 if(!process.env.BLOB_READ_WRITE_TOKEN&&!process.env.VERCEL_OIDC_TOKEN)return res.status(501).json({error:"cloud_not_configured"});
 let body=req.body;if(typeof body==="string"){try{body=JSON.parse(body)}catch{body={}}}
 const code=(req.query&&req.query.code)||(body&&body.code)||"";
 if(!code||code.length<12)return res.status(400).json({error:"sync_code_required_min_12_chars"});
 try{let rows=await readAll(code);
  if(req.method==="POST"){const m=body.metric;if(!m||!m.metric_date)return res.status(400).json({error:"metric_required"});
   // Sanitize corrupt client values (legacy negative calories/zones etc.)
   const cl=(v,a,b)=>v==null||isNaN(+v)?null:Math.max(a,Math.min(b,+v));
   m.recovery=cl(m.recovery,1,99);m.hrv_rmssd_ms=cl(m.hrv_rmssd_ms,0,500);
   m.resting_hr=cl(m.resting_hr,25,230);m.strain=cl(m.strain,0,21);
   m.sleep_hours=cl(m.sleep_hours,0,24);m.sleep_performance=cl(m.sleep_performance,0,100);
   m.payload=m.payload||{};
   if(m.payload.calories!=null)m.payload.calories=Math.max(0,+m.payload.calories||0);
   if(Array.isArray(m.payload.zones))m.payload.zones=m.payload.zones.map(v=>Math.max(0,Math.min(10080,+v||0)));
   if(m.payload.whoopfree_age!=null)m.payload.whoopfree_age=cl(m.payload.whoopfree_age,10,100);
   m.device=m.device||"whoop";m.updated_at=new Date().toISOString();delete m.sync_code_hash;
   rows=rows.filter(r=>!(r.metric_date===m.metric_date&&r.device===m.device));rows.push(m);
   rows.sort((a,b)=>b.metric_date.localeCompare(a.metric_date));await writeAll(code,rows);
   return res.status(200).json({ok:true,count:rows.length,latest:rows[0]});}
  if(req.method==="DELETE"){rows=rows.filter(r=>!(r.metric_date===body.metric_date&&r.device===(body.device||"whoop")));
   await writeAll(code,rows);return res.status(200).json({ok:true,count:rows.length});}
  const days=Math.min(365,Math.max(1,parseInt((req.query||{}).days||"30",10)||30));
  const since=new Date(Date.now()-days*864e5).toISOString().slice(0,10);
  const out=rows.filter(r=>r.metric_date>=since);
  return res.status(200).json({days,count:out.length,latest:out[0]||null,metrics:out,store:"vercel-blob-encrypted"});
 }catch(e){return res.status(502).json({error:"cloud_error",detail:String(e.message||e)});}};
