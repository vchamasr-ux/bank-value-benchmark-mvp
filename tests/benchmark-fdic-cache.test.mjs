import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/benchmarks.js';

function response() {
    return { code: 0, body: null, headers: {},
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
        setHeader(key, value) { this.headers[key] = value; }
    };
}

test('public live FDIC benchmark works with no Redis; matches same-quarter history and caches success', async () => {
    const savedFetch = globalThis.fetch;
    const oldRedis = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    const calls = [];
    const peers = Array.from({length: 4}, (_, i) => ({ CERT: i+1, REPDTE: '20260930',
        NAME: 'Synthetic Bank ' + i, CITY: 'Test City', STNAME: 'Ohio', STALP: 'OH',
        ASSET: 1000000000, DEP: 700000000, NUMEMP: 5000, INTINC: 40000000, INTEXP: 10000000,
        NONII: 10000000, NONIX: 20000000, LNLSNET: 500000000, NETINC: 10000000,
        EQ: 100000000, NCLNLS: 1000000 }));
    globalThis.fetch = async (url) => {
        calls.push(String(url));
        const rows = calls.length === 1 ? [...peers, {...peers[0], CERT: 999, REPDTE: '20260630'}]
            : peers.map(x => ({ CERT: x.CERT, ASSET: x.ASSET/2, LNLSNET: x.LNLSNET/2, DEP: x.DEP/2 }));
        return {ok:true,json:async()=>({data: rows.map(data=>({data}))})};
    };
    try {
        const res=response();
        await handler({method:'GET',query:{assetSize:'1000000000',subjectState:'OH'}},res);
        assert.equal(res.code,200, JSON.stringify(res.body));
        assert.equal(res.body.sampleSize,4);
        assert.equal(res.body.reportDate,'20260930');
        assert.equal(res.body.priorDate,'20230930');
        assert.equal(res.body.peerBanks.length,4);
        assert.match(calls[1], /REPDTE:20230930/);
        assert.match(res.headers['Cache-Control'], /s-maxage=3600/);
        assert.ok(Number(res.body.assetGrowth3Y)>25 && Number(res.body.assetGrowth3Y)<27);
    } finally { globalThis.fetch=savedFetch; if(oldRedis!==undefined) process.env.REDIS_URL=oldRedis; }
});

test('invalid requests and FDIC errors are not cached', async () => {
    const result=response();
    await handler({method:'GET',query:{assetSize:'bad'}},result);
    assert.equal(result.code,400);assert.equal(result.headers['Cache-Control'],undefined);
    const savedFetch=globalThis.fetch;
    globalThis.fetch=async()=>({ok:false,status:503});
    try { const res=response();await handler({method:'GET',query:{assetSize:'1000000000'}},res);
        assert.equal(res.code,503);assert.equal(res.headers['Cache-Control'],undefined);
    } finally {globalThis.fetch=savedFetch;}
});
