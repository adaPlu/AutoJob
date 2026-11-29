// SPDX-License-Identifier: MIT
// Browser-visible evidence only. Never read cookies, tokens, passwords or account identities.
export function sessionState(url='',signals={}){
 let u;try{u=new URL(url);}catch{return 'unverified';}
 if(!['http:','https:'].includes(u.protocol))return 'page-unavailable';
 const p=u.pathname;
 const authPath=/(^|\/)(login|signin|sign-in|signup|sign-up|authenticate|auth|sso|register)(\/|$)/i.test(p)&&!/(?:callback|complete|success)(?:\/|$)/i.test(p);
 if(signals.challenge||signals.mfaVisible||/(?:\/checkpoint\/challenge|\/challenge\/|\/mfa\/|\/two-factor\/)/i.test(p))return 'human-verification';
 if(signals.passwordVisible||signals.loginFormVisible||signals.loginRequiredMessage)return 'login-required';
 if(signals.signOutVisible)return 'likely-authenticated';
 if(authPath)return 'login-required';
 if(signals.accountMenuVisible||signals.authenticatedNavigation)return 'likely-authenticated';
 // A public Sign In link alone, or a protected-looking URL alone, is not proof.
 return 'authentication-unverified';
}
export async function getPageSessionEvidence(page){
 if(!page||page.isClosed())return {state:'page-unavailable',signals:{}};
 try{
  const signals=await page.evaluate(()=>{
   const visible=e=>{
    if(!e||!e.getClientRects().length)return false;
    const r=e.getBoundingClientRect();
    if(r.width<1||r.height<1)return false;
    for(let n=e;n&&n.nodeType===1;n=n.parentElement){
     const s=getComputedStyle(n);
     if(n.hidden||n.getAttribute('aria-hidden')==='true'||s.visibility==='hidden'||s.visibility==='collapse'||s.display==='none'||Number(s.opacity)===0)return false;
    }
    return true;
   };
   const all=s=>Array.from(document.querySelectorAll(s)).filter(visible);
   const els=all('a,button,[role="button"],input[type="submit"]');
   const labels=e=>[e.getAttribute('aria-label'),e.innerText,e.getAttribute('value'),e.getAttribute('title')].filter(Boolean).map(s=>s.trim().replace(/\s+/g,' '));
   const has=re=>els.some(e=>labels(e).some(x=>re.test(x)));
   const route=re=>all('a[href]').some(e=>{try{const u=new URL(e.href);return u.hostname===location.hostname&&re.test(u.pathname);}catch{return false;}});
   const signInVisible=has(/^(?:log[ -]?in|sign[ -]?in|continue with email|create account|register|sign up)$/i);
   const signOutVisible=has(/^(?:log[ -]?out|sign[ -]?out)$/i);
   const passwordVisible=all('input[type="password"]').length>0;
   const loginFormVisible=all('form,[role="dialog"],[role="alertdialog"]').some(e=>{
    const controls=Array.from(e.querySelectorAll('button,input[type="submit"],[role="button"]')).filter(visible);
    const action=controls.some(c=>labels(c).some(x=>/^(?:sign[ -]?in|log[ -]?in|create (?:an )?account|register|sign up|continue with (?:google|linkedin|email))$/i.test(x)));
    return action&&Array.from(e.querySelectorAll('input[type="email"],input[autocomplete="username"],input[autocomplete="email"]')).some(visible);
   });
   const accountMenuVisible=all('button,[role="button"],a').some(e=>labels(e).some(x=>/^(?:my account|account menu|user menu|profile menu|open (?:account|profile|user) menu)$/i.test(x)))||
    all('.global-nav__primary-link-me-menu,[class*="rosetta-nav-account-menu__avatar-button"],[class*="index_user-avatar-link__"]').length>0;
   const h=location.hostname.toLowerCase();
   // Site-specific combinations observed in real browser sessions, not generic
   // "Profile" text or a URL that might be publicly accessible.
   const authenticatedNavigation=
    (/(^|\.)wellfound\.com$/.test(h)&&route(/^\/profile\/edit(?:\/|$)/)&&has(/^messages$/i)&&has(/^notifications$/i))||
    (/(^|\.)linkedin\.com$/.test(h)&&has(/^me$/i)&&route(/^\/feed(?:\/|$)/))||
    (/(^|\.)indeed\.com$/.test(h)&&has(/^my jobs$/i)&&!signInVisible)||
    (/(^|\.)jobright\.ai$/.test(h)&&has(/^profile$/i)&&has(/^settings$/i)&&route(/^\/jobs\/recommend(?:\/|$)/)&&!signInVisible);
   const challengeTitle=/^(?:just a moment|verify (?:that )?you are human|security check|access denied|robot check)(?:[.!?\s-]|$)/i.test(document.title.trim());
   const challengeHeading=all('h1,h2,[role="heading"],[role="alert"],[role="dialog"]').some(e=>/^(?:please )?(?:verify (?:that )?you are human|complete (?:the )?captcha|solve (?:the )?captcha|security check required|unusual traffic detected|robot check|access denied)(?:[.!:\s]|$)/i.test((e.innerText||'').trim().slice(0,180)));
   // Invisible reCAPTCHA and badges are common on valid signed-in pages.
   // Require a visible challenge frame/widget, not merely its presence in DOM.
   const challengeWidget=all('iframe[src*="captcha"],iframe[src*="challenges.cloudflare"],.g-recaptcha').some(e=>{
    const r=e.getBoundingClientRect(),src=e.getAttribute('src')||'';
    return r.width>=100&&r.height>=45&&!/recaptcha\/api2\/anchor.*size=invisible|recaptcha\/enterprise\/anchor.*size=invisible/i.test(src)&&!e.closest('.grecaptcha-badge');
   });
   // Standalone gate messages can be rendered as plain divs. Match explicit
   // instructions, not mentions of passwords/CAPTCHA in a footer or job ad.
   const lines=(document.body?.innerText||'').split(/\n/).map(x=>x.trim()).filter(Boolean);
   const challengeMessage=lines.some(x=>/^(?:please )?(?:verify (?:that )?you are human|complete (?:the )?captcha|solve (?:the )?captcha|security check required|unusual traffic detected|robot check|access denied)[.!]?$/i.test(x));
   const loginRequiredMessage=lines.some(x=>/^(?:please )?(?:(?:sign|log) in to (?:continue|apply|access your account)|you must (?:sign|log) in to (?:continue|apply)|(?:sign|log) in required)[.!]?$/i.test(x));
   const mfaVisible=all('input[autocomplete="one-time-code"]').length>0;
   return {signInVisible,signOutVisible,passwordVisible,loginFormVisible,loginRequiredMessage,accountMenuVisible,authenticatedNavigation,challenge:challengeTitle||challengeHeading||challengeWidget||challengeMessage,mfaVisible};
  });
  return {state:sessionState(page.url(),signals),signals};
 }catch{return {state:'unverified',signals:{}};}
}
export async function getPageSessionState(page){return (await getPageSessionEvidence(page)).state;}
export async function applicationGate(page){
 const state=await getPageSessionState(page);
 return state==='human-verification'?'blocked':state==='login-required'?'authentication-required':'';
}
