import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyKeyDate, globalLimit, reserveDailyBrief, issueAppToken, readAppToken, revokeAppToken, MA_AUDIENCE, RESERVE_SCRIPT } from '../server/ai-quota.js';
import { generateBrief, validateBody, GEMINI_MODEL, MAX_OUTPUT_TOKENS, MAX_PROMPT_CHARS } from '../server/gemini.js';

class FakeRedis {
    values = new Map();
    async get(k) { return this.values.get(k); }
    async set(k,v) { this.values.set(k,v); return 'OK'; }
    async del(k) { this.values.delete(k); }
    async eval(script, count, user, global, userLimit, totalLimit) {
        assert.equal(script, RESERVE_SCRIPT);
        assert.equal(count, 2);
        const u = this.values.get(user) || 0, g = this.values.get(global) || 0;
        if (u >= userLimit) return 1;
        if (g >= totalLimit) return 2;
        this.values.set(user, u+1); this.values.set(global, g+1); return 0;
    }
}
const when = new Date('2026-12-21T20:00:00Z');
test('Miami calendar day and bounded configurable total', () => {
    assert.equal(dailyKeyDate(new Date('2026-12-22T03:59:00Z')), '2026-12-21');
    assert.equal(dailyKeyDate(new Date('2026-12-22T05:01:00Z')), '2026-12-22');
    assert.equal(globalLimit({}), 30);
    assert.throws(() => globalLimit({ AI_DAILY_GLOBAL_LIMIT: '9999' }));
});
test('third request is allowed, fourth rejected; distinct identities share global cap', async () => {
    const r = new FakeRedis();
    const env = { AI_DAILY_GLOBAL_LIMIT: '4' };
    const u = { sub: 'example-one' };
    const result = await Promise.all(Array.from({length: 4}, () => reserveDailyBrief(r, u, when, env)));
    assert.equal(result.filter(x=>x.allowed).length, 3);
    assert.equal((await reserveDailyBrief(r, { sub:'example-two' }, when, env)).allowed, true);
    const denied = await reserveDailyBrief(r, {sub:'example-three'}, when, env);
    assert.equal(denied.allowed, false); assert.match(denied.reason, /suite/);
});
test('verified same email across Google and LinkedIn shares allowance', async () => {
    const r=new FakeRedis();
    const a = {sub:'a',provider:'google',email:'person@example.test',email_verified:true};
    const b = {sub:'b',provider:'linkedin',email:'PERSON@example.test',email_verified:true};
    for (let i=0;i<3;i++) assert.equal((await reserveDailyBrief(r,a,when,{})).allowed,true);
    assert.equal((await reserveDailyBrief(r,b,when,{})).allowed,false);
});
test('malformed identity and storage failure cannot authorize a brief', async () => {
    await assert.rejects(reserveDailyBrief(new FakeRedis(),{},when,{}),/Verified user/);
    await assert.rejects(reserveDailyBrief({eval: async()=>{throw new Error('unavailable');}},{sub:'abc'},when,{}),/unavailable/);
});
test('app session restricted to audience and revoked with central session', async () => {
    const r=new FakeRedis(), user={sub:'example-id'};
    await r.set('suite:sso:session:central',JSON.stringify(user));
    const token=await issueAppToken(r,user,MA_AUDIENCE,'central');
    assert.equal(token.length,43);
    assert.equal(await readAppToken(r,token,'https://another.example'),null);
    assert.deepEqual(await readAppToken(r,token,MA_AUDIENCE),user);
    await r.del('suite:sso:session:central');
    assert.equal(await readAppToken(r,token,MA_AUDIENCE),null);
    await revokeAppToken(r,token);
});
test('Gemini adapter uses current model, key only in header, bounded output, structured JSON', async () => {
    const fake = async (url,options) => {
        assert.equal(url,`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`);
        assert.equal(options.headers['x-goog-api-key'],'test-only');
        assert.ok(!url.includes('test-only'));
        const body=JSON.parse(options.body);
        assert.equal(body.generationConfig.maxOutputTokens,MAX_OUTPUT_TOKENS);
        assert.equal(body.generationConfig.responseMimeType,'application/json');
        assert.ok(!('temperature' in body.generationConfig));
        return {ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:'not output',thought:true},{text:'{"ok":true}'}]}}]})};
    };
    const result=await generateBrief('Public FDIC data',{type:'OBJECT'},{apiKey:'test-only',fetchImpl:fake});
    assert.deepEqual(JSON.parse(result),{ok:true});
});
test('oversized, unconfigured, rate-limited, incomplete and empty inputs fail safely', async () => {
    let calls=0;const fake=async()=>{calls++;return {ok:false,status:429};};
    assert.throws(()=>validateBody(null),/Invalid/);
    assert.throws(()=>validateBody({data:'x'.repeat(256001)}),/size/);
    await assert.rejects(generateBrief('x'.repeat(MAX_PROMPT_CHARS+1),null,{apiKey:'test-only',fetchImpl:fake}),e=>e.statusCode===413);
    await assert.rejects(generateBrief('ok',null,{apiKey:'',fetchImpl:fake}),e=>e.statusCode===503);
    assert.equal(calls,0);
    await assert.rejects(generateBrief('ok',null,{apiKey:'test-only',fetchImpl:fake}),e=>e.statusCode===429);
    await assert.rejects(generateBrief('ok',null,{apiKey:'test-only',fetchImpl:async()=>({ok:true,json:async()=>({candidates:[{finishReason:'MAX_TOKENS'}]})})}),/finish/);
    await assert.rejects(generateBrief('ok',null,{apiKey:'test-only',fetchImpl:async()=>({ok:true,json:async()=>({candidates:[]})})}),/empty/);
});

test('Only the verified free-tier environment key is used; no fallback to legacy key', async () => {
    const previousFree = process.env.GEMINI_FREE_TIER_API_KEY;
    const previousLegacy = process.env.GEMINI_API_KEY;
    try {
        delete process.env.GEMINI_FREE_TIER_API_KEY;
        process.env.GEMINI_API_KEY = 'legacy-test-only';
        await assert.rejects(generateBrief('Synthetic test', true, {fetchImpl: async () => {
            throw new Error('Legacy key must not be used');
        }}), /not configured/);
        process.env.GEMINI_FREE_TIER_API_KEY = 'verified-test-only';
        const result = await generateBrief('Synthetic test', true, {fetchImpl: async (url, opts) => {
            assert.equal(opts.headers['x-goog-api-key'], 'verified-test-only');
            return {ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:'{}'}]}}]})};
        }});
        assert.equal(result, '{}');
    } finally {
        if (previousFree === undefined) delete process.env.GEMINI_FREE_TIER_API_KEY;
        else process.env.GEMINI_FREE_TIER_API_KEY = previousFree;
        if (previousLegacy === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previousLegacy;
    }
});
