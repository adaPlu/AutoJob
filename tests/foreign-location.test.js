import test from 'node:test';
import assert from 'node:assert/strict';
import {foreignLocationRestriction} from '../src/eligibility.js';
test('explicit foreign requirements are excluded for US applicants without rejecting global remote jobs',()=>{
 const profile={country:'United States'};
 assert.equal(foreignLocationRestriction('Full-Stack Developer (Ecuador)','Remote',profile),'Ecuador');
 assert.equal(foreignLocationRestriction('Java Developer','This individual must be based in India full-time.',profile),'India');
 assert.equal(foreignLocationRestriction('Java Developer','Applicants must be located in Canada or the US.',profile),'');
 assert.equal(foreignLocationRestriction('Java Developer','Work remotely with colleagues in India.',profile),'');
 assert.equal(foreignLocationRestriction('Java Developer (India)','Remote',{country:'India'}),'');
});
