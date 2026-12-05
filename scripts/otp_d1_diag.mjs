// Counts-only D1 diagnostics for the OTP incident (no addresses printed).
const T=process.env.CLOUDFLARE_API_TOKEN,A=process.env.CLOUDFLARE_ACCOUNT_ID,DB='351aca36-14e4-4c6f-8e13-127caae5b72f';
async function q(sql){const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/d1/database/${DB}/query`,{method:'POST',headers:{Authorization:`Bearer ${T}`,'Content-Type':'application/json'},body:JSON.stringify({sql})});const d=await r.json();if(!d.success)throw new Error(JSON.stringify(d.errors));return d.result?.[0]?.results||[];}
const out={};
out.total_profiles=(await q("SELECT COUNT(*) n FROM profiles"))[0].n;
out.email_not_normalized=(await q("SELECT COUNT(*) n FROM profiles WHERE email IS NOT NULL AND email <> lower(trim(email))"))[0].n;
out.email_with_uppercase=(await q("SELECT COUNT(*) n FROM profiles WHERE email <> lower(email)"))[0].n;
out.email_with_space=(await q("SELECT COUNT(*) n FROM profiles WHERE email <> trim(email)"))[0].n;
out.null_or_empty_email=(await q("SELECT COUNT(*) n FROM profiles WHERE email IS NULL OR email=''"))[0].n;
out.otp_rows=(await q("SELECT purpose, COUNT(*) n, MAX(created_at) last FROM otp_codes GROUP BY purpose"));
out.tables=(await q("SELECT name FROM sqlite_master WHERE type='table'")).map(x=>x.name);
console.log(JSON.stringify(out,null,1));
import fs from 'node:fs';fs.mkdirSync('docs',{recursive:true});fs.writeFileSync('docs/otp_d1_diag.json',JSON.stringify(out,null,1));
