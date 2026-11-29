import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {sessionState,getPageSessionEvidence,applicationGate} from '../src/session.js';
const url='https://example.test/jobs';
test('account menu evidence and site-specific navigation recognize sessions without logout',()=>{
 assert.equal(sessionState(url,{accountMenuVisible:true}),'likely-authenticated');
 assert.equal(sessionState(url,{authenticatedNavigation:true}),'likely-authenticated');
 assert.equal(sessionState(url,{signInVisible:true}),'authentication-unverified');
 assert.equal(sessionState('https://www.linkedin.com/feed/',{}),'authentication-unverified');
});
test('actual auth gates override account navigation, signup is a login gate, callback is not',()=>{
 assert.equal(sessionState(url,{accountMenuVisible:true,passwordVisible:true}),'login-required');
 assert.equal(sessionState(url,{accountMenuVisible:true,challenge:true}),'human-verification');
 assert.equal(sessionState(url,{accountMenuVisible:true,mfaVisible:true}),'human-verification');
 assert.equal(sessionState('https://example.test/sign-up',{}),'login-required');
 assert.equal(sessionState('https://example.test/auth/callback',{}),'authentication-unverified');
 assert.equal(sessionState('about:blank',{}),'page-unavailable');
});
test('real DOM distinguishes hidden CAPTCHA/password, public sign-in and active gates',{skip:process.env.RUN_BROWSER_TESTS!=='1'},async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{
 const page=await browser.newPage();
 await page.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<html><body></body></html>'}));
 await page.goto(url);
 await page.setContent('<button aria-label="Account menu">Avatar</button><a href="/login">Sign in</a><div style="visibility:hidden"><input type="password"><div class="g-recaptcha" style="width:200px;height:100px"></div></div><footer>Protected by reCAPTCHA. Privacy and terms. Sign in to manage your password.</footer>');
 assert.equal((await getPageSessionEvidence(page)).state,'likely-authenticated');
 assert.equal(await applicationGate(page),'');
 await page.setContent('<a href="/login">Sign in</a><footer>Protected by reCAPTCHA</footer>');
 assert.equal((await getPageSessionEvidence(page)).state,'authentication-unverified');
 await page.setContent('<form><input type="email"><button>Continue with email</button></form>');
 assert.equal(await applicationGate(page),'authentication-required');
 await page.setContent('<button aria-label="Account menu">Avatar</button><input autocomplete="one-time-code">');
 assert.equal(await applicationGate(page),'blocked');
 await page.setContent('<h1>Verify you are human</h1>');
 assert.equal(await applicationGate(page),'blocked');
 await page.setContent('<div>Please complete the CAPTCHA</div>');
 assert.equal(await applicationGate(page),'blocked');
 }finally{await browser.close();}
});
