// Live OTP flow test with a throwaway member (alias of Victor's own address). Prints status/body only.
import fs from 'node:fs';
import { hashPassword } from '../functions/lib/auth.mjs';
const T=process.env.CLOUDFLARE_API_TOKEN,A=process.env.CLOUDFLARE_ACCOUNT_ID,DB='351aca36-14e4-4c6f-8e13-127caae5b72f';
const URL_='https://forgehouse50.pages.dev';
async function q(sql,params=[]){const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/d1/database/${DB}/query`,{method:'POST',headers:{Authorization:`Bearer ${T}`,'Content-Type':'application/json'},body:JSON.stringify({sql,params})});const d=await r.json();if(!d.success)throw new Error(JSON.stringify(d.errors));return d.result?.[0]?.results||[];}
const ID='otp-test-member',EMAIL='vjumbo264+otptest@gmail.com';
const out={};
try{
  await q('DELETE FROM profiles WHERE id=? OR email=?',[ID,EMAIL]);
  const cols=await q('PRAGMA table_info(profiles)');
  const hasSmoke=cols.some(c=>c.name==='is_smoke_test');
  await q(`INSERT INTO profiles (id,email,password_hash,name,surname,email_verified${hasSmoke?',is_smoke_test':''}) VALUES (?,?,?,?,?,1${hasSmoke?',1':''})`,[ID,EMAIL,await hashPassword('Throwaway-'+Math.random()),'OtpTest','Member']);
  for (const [label,email] of [['known_member',EMAIL],['unknown_email','nobody-xyz@forgehouse50.invalid']]) {
    const r=await fetch(URL_+'/api/auth/forgot_password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});
    let b=null;try{b=await r.json()}catch{}
    out[label]={status:r.status,body:b};
  }
  out.otp_row_exists=(await q("SELECT COUNT(*) n FROM otp_codes WHERE user_id=? AND purpose='password_reset'",[ID]))[0].n;
}catch(e){out.error=String(e.message||e).slice(0,300)}
finally{try{await q('DELETE FROM profiles WHERE id=?',[ID])}catch{}}
console.log(JSON.stringify(out,null,1));
fs.mkdirSync('docs',{recursive:true});fs.writeFileSync('docs/otp_live_test.json',JSON.stringify(out,null,1));
