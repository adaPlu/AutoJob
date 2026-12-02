// SPDX-License-Identifier: MIT
// Fail closed on non-postings. Search queries are hints, not evidence of job fit.
export const ROLE_PATTERN = /\b(software|back[ -]?end|front[ -]?end|full[ -]?stack|web|mobile|android|ios|java|python|react|typescript|machine learning|ml|ai|artificial intelligence|data|devops|cloud|platform|robotics|ros2?|embedded|firmware|application|developer|programmer|swe|sdet|qa automation)\b/i;
export const JOB_TITLE_PATTERN = /\b(engineer|developer|programmer|architect|scientist|intern|specialist|analyst|technologist|tester|automation)\b/i;
export const NON_JOB_TITLES = /^(?:jobs?|careers?|job search|job listings?|search results?|sign in|log in|create account|benefits|salary(?: and compensation)?|remote jobs?|the largest job board|apply now|view details)$/i;
export const EXCLUDE_TITLES = /\b(product manager|marketing|cinematograph|photograph|sales representative|account executive|recruiter|head of|vp|vice president|director|principal|staff|distinguished|general manager|revenue|human resources|customer support)\b/i;

export function plausibleRoleTitle(title, config={}) {
  const s=String(title||'').trim();
  if(s.length<7 || s.length>180 || NON_JOB_TITLES.test(s) || /\b\d[\d,]*\s+jobs\s+in\b/i.test(s)) return false;
  if(EXCLUDE_TITLES.test(s)) return false;
  if((config.skipTitleKeywords||[]).some(x=>new RegExp(`\\b${String(x).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,'i').test(s))) return false;
  return ROLE_PATTERN.test(s) && JOB_TITLE_PATTERN.test(s);
}

export function postingRemoteStatus(text='') {
  const s=String(text).slice(0,24000);
  const positive=/\b(fully remote|100% remote|remote[- ]first|work from anywhere|work from home|remote within (?:the )?(?:united states|us|usa)|remote\s*[-–|(/]\s*(?:us|usa|united states)|location\s*[:\-]\s*remote|remote\s+position|work remotely|\bremote\b)/i.test(s);
  const clearHybrid=/\b(hybrid|on[- ]site|onsite|office[- ]first|office[- ]based|in[- ]office (?:role|position|work)|must.{0,50}(?:relocate|commut|in[- ]office|onsite|on[- ]site)|[1-5]\s+days?\s+(?:per|a)\s+week\s+(?:in|at)\s+(?:the\s+)?office)\b/i.test(s);
  const remoteConditional=/\b(remote\s+(?:not available|not offered)|no remote|not remote|remote\s+ineligible|remote\s+(?:only (?:after|following)|subject to (?:approval|manager approval))|not (?:a )?fully remote (?:role|position|job))\b/i.test(s);
  return {eligible:positive&&!clearHybrid&&!remoteConditional,remote:positive,onsiteOrHybrid:clearHybrid};
}

export function classificationFromApplication(text='') {
  const s=String(text).slice(0,12000);
  if(/verify you are human|complete the captcha|security check required|unusual traffic|captcha/i.test(s)) return 'blocked';
  if(/\b(sign in|log in|create an account|sign up)\b/i.test(s) && /\b(password|email address|continue with google|continue with linkedin)\b/i.test(s)) return 'authentication-required';
  return '';
}


// Country eligibility describes the worker's permitted location, not the
// employer's headquarters, customers, or coworkers. Scope country matching
// to geographic labels and explicit residency requirements.
const US_GEO=/\b(?:united states(?: of america)?|u\.?s\.?a\.?|north america)\b/i;
const GLOBAL_GEO=/\b(?:worldwide|globally|global|anywhere in the world|work from anywhere)\b/i;
const FOREIGN_GEO=/\b(?:canada|mexico|united kingdom|uk|england|scotland|wales|ireland|europe|european union|eu|emea|apac|asia(?: pacific)?|latam|latin america|south america|central america|africa|middle east|india|pakistan|bangladesh|sri lanka|nepal|philippines|indonesia|malaysia|singapore|vietnam|thailand|china|taiwan|hong kong|japan|south korea|korea|australia|new zealand|germany|poland|portugal|spain|france|italy|netherlands|belgium|switzerland|austria|sweden|norway|denmark|finland|czechia|czech republic|slovakia|romania|hungary|bulgaria|greece|ukraine|turkey|israel|united arab emirates|uae|saudi arabia|egypt|south africa|nigeria|kenya|morocco|ecuador|brazil|argentina|colombia|chile|peru|uruguay|costa rica|panama|guatemala|dominican republic)\b/i;
const EXCLUDES_US=/\b(?:except|excluding|not (?:open|available) to|not eligible in)\s+(?:the\s+)?(?:united states|u\.?s\.?a?\.?)\b/i;
function geoLabel(value){
 const s=String(value||'').trim();if(!s)return {status:'unknown',reason:''};
 if(EXCLUDES_US.test(s)||/\boutside(?: of)?\s+(?:the\s+)?(?:united states|USA|US|U\.S\.)\b/i.test(s))return {status:'foreign',reason:s};
 if(US_GEO.test(s)||GLOBAL_GEO.test(s)||/\bUS\b|\bU\.S\./.test(s)||/^(?:US|USA)$/i.test(s))return {status:'eligible',reason:s};
 if(FOREIGN_GEO.test(s))return {status:'foreign',reason:s};
 return {status:'unknown',reason:''};
}
function structuredRegion(value){
 const s=String(value||'').trim();if(/^[A-Z]{2}$/.test(s)){
  if(s==='US')return {status:'eligible',reason:s};
  try{const name=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'}).of(s);if(name&&name!==s&&s!=='ZZ')return {status:'foreign',reason:name};}catch{}
 }
 return geoLabel(s);
}
export function workerRegionStatus(region){return geoLabel(region);}
export function usRemoteLocation(title='',text='',{region='',applicantLocations=[],jobLocations=[]}={}){
 const body=String(text).slice(0,24000),heading=String(title);
 if(EXCLUDES_US.test(body)||EXCLUDES_US.test(heading))return {status:'foreign',reason:'United States explicitly excluded'};
 const requirements=[...body.matchAll(/\b(?:must (?:currently )?(?:be (?:based|located)|live|reside)|only candidates (?:based|located)|applicants must (?:be (?:based|located)|live|reside)|candidates (?:must|should) (?:be (?:based|located)|live|reside))\s+in\s+([^\n.;]{1,120})/gi)].map(m=>m[1]);
 for(const value of requirements){const result=geoLabel(value);if(result.status==='foreign')return result;}
 const titleLabels=[...heading.matchAll(/\(([^()]{1,80})\)|\[([^\[\]]{1,80})\]/g)].map(m=>m[1]||m[2]);
 if(/\bremote\b/i.test(heading))titleLabels.push(heading.replace(/^.*?\bremote\b/i,''));
 const labels=[...titleLabels,...body.split(/\r?\n/).map(x=>x.trim()).filter(x=>/^(?:job location|location|work location|remote location|eligible locations?|candidate location|hiring location|country|region|remote(?:\s*[-:|,()]|\s+(?:in|from|within)\b))/i.test(x)&&x.length<=160).map(x=>x.replace(/^(?:job location|location|work location|remote location|eligible locations?|candidate location|hiring location|country|region)\s*[:\-]\s*/i,''))];
 const explicit=[...requirements,...labels].map(geoLabel);
 // Applicant-location requirements are stronger than office addresses.
 const structured=applicantLocations.map(structuredRegion).filter(x=>x.status!=='unknown');
 if(structured.length&&!structured.some(x=>x.status==='eligible'))return structured[0];
 const feed=geoLabel(region);if(feed.status==='foreign')return feed;
 const positive=explicit.find(x=>x.status==='eligible');
 const negative=explicit.find(x=>x.status==='foreign');
 if(negative&&!positive&&!structured.some(x=>x.status==='eligible'))return negative;
 if(positive||structured.some(x=>x.status==='eligible')||feed.status==='eligible')return positive||structured.find(x=>x.status==='eligible')||feed;
 const offices=jobLocations.map(structuredRegion).filter(x=>x.status!=='unknown');
 if(offices.length)return offices.find(x=>x.status==='eligible')||offices[0];
 if(/\b(?:remote|work remotely|work from home)\s+(?:from|in|within|across)\s+(?:anywhere in\s+)?(?:the\s+)?(?:united states|u\.?s\.?a?\.?)\b|\b(?:united states|u\.?s\.?a?\.?)\s*[- ]based\s+(?:applicants|candidates|employees|workers|remote)\b/i.test(body))return {status:'eligible',reason:'US remote eligibility'};
 return {status:'unknown',reason:''};
}
export function foreignLocationRestriction(title='',text='',profile={}){
 if(!/^(?:united states(?: of america)?|usa|us|u\.s\.?a?\.?)$/i.test(String(profile.country||'').trim()))return '';
 const result=usRemoteLocation(title,text);return result.status==='foreign'?(FOREIGN_GEO.exec(result.reason)?.[0]||result.reason):'';
}
