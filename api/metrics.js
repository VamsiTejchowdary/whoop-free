// WhoopFree cloud metrics. Primary store: private Vercel Blob, AES-256-GCM
// encrypted with key derived from sync code (server never stores code/plaintext at rest).
// GET /api/metrics?code=...&days=30  POST /api/metrics {code, metric}  DELETE {code, metric_date, device}
const crypto=require("crypto");
const BLOB="https://blob.vercel-storage.com";
const sha=s=>crypto.createHash("sha256").update(s).digest();
const hashHex=s=>sha(s).toString("hex");
function enc(code,obj){const iv=crypto.randomBytes(12);const c=crypto.createCipheriv("aes-256-gcm",sha(code),iv);
 const data=Buffer.concat([c.update(JSON.stringify(obj),"utf8"),c.final()]);
 return JSON.stringify({v:1,iv:iv.toString("base64"),tag:c.getAuthTag().toString("base64"),data:data.toString("base64")});}
function dec(code,text){const j=JSON.parse(text);const d=crypto.createDecipheriv("aes-256-gcm",sha(code),Buffer.from(j.iv,"base64"));
 d.setAuthTag(Buffer.from(j.tag,"base64"));return JSON.parse(Buffer.concat([d.update(Buffer.from(j.data,"base64")),d.final()]).toString("utf8"));}
async function blobList(token,prefix){const r=await fetch(`${BLOB}?prefix=${encodeURIComponent(prefix)}`,{headers:{authorization:`Bearer ${token}`}});
 if(!r.ok)throw new Error("blob_list_"+r.status);return (await r.json()).blobs||[];}
async function readAll(token,code){const path=`metrics/${hashHex(code)}.json`;const blobs=await blobList(token,path);
 const b=blobs.find(x=>x.pathname===path);if(!b)return[];
 const r=await fetch(b.downloadUrl||b.url,{headers:{authorization:`Bearer ${token}`}});
 if(!r.ok)return[];try{return dec(code,await r.text());}catch{return[];}}
async function writeAll(token,code,rows){const path=`metrics/${hashHex(code)}.json`;
 const r=await fetch(`${BLOB}/${path}`,{method:"PUT",headers:{authorization:`Bearer ${token}`,"x-api-version":"7",
 "x-content-type":"application/json","x-add-random-suffix":"0","x-access":"private","x-allow-overwrite":"1"},body:enc(code,rows)});
 if(!r.ok)throw new Error("blob_put_"+r.status+" "+(await r.text()).slice(0,200));}
module.exports=async(req,res)=>{res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Cache-Control","no-store");
 const token=process.env.BLOB_READ_WRITE_TOKEN;
 if(!token)return res.status(501).json({error:"cloud_not_configured"});
 let body=req.body;if(typeof body==="string"){try{body=JSON.parse(body)}catch{body={}}}
 const code=(req.query&&req.query.code)||(body&&body.code)||"";
 if(!code||code.length<12)return res.status(400).json({error:"sync_code_required_min_12_chars"});
 try{let rows=await readAll(token,code);
  if(req.method==="POST"){const m=body.metric;if(!m||!m.metric_date)return res.status(400).json({error:"metric_required"});
   m.device=m.device||"whoop";m.updated_at=new Date().toISOString();delete m.sync_code_hash;
   rows=rows.filter(r=>!(r.metric_date===m.metric_date&&r.device===m.device));rows.push(m);
   rows.sort((a,b)=>b.metric_date.localeCompare(a.metric_date));await writeAll(token,code,rows);
   return res.status(200).json({ok:true,count:rows.length,latest:rows[0]});}
  if(req.method==="DELETE"){rows=rows.filter(r=>!(r.metric_date===body.metric_date&&r.device===(body.device||"whoop")));
   await writeAll(token,code,rows);return res.status(200).json({ok:true,count:rows.length});}
  const days=Math.min(365,Math.max(1,parseInt((req.query||{}).days||"30",10)||30));
  const since=new Date(Date.now()-days*864e5).toISOString().slice(0,10);
  const out=rows.filter(r=>r.metric_date>=since);
  return res.status(200).json({days,count:out.length,latest:out[0]||null,metrics:out,store:"vercel-blob-encrypted"});
 }catch(e){return res.status(502).json({error:"cloud_error",detail:String(e.message||e)});}};
