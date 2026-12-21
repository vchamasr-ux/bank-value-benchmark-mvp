import { closeRedis, createRedis } from './_suite-sso.js';
import { MA_AUDIENCE, readAppToken, reserveDailyBrief, revokeAppToken } from '../../server/ai-quota.js';

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const token = String(req.headers.authorization || '').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) return res.status(401).json({ error: 'Sign-in required.' });
    const mode = req.body?.mode;
    if (!['check', 'reserve', 'revoke'].includes(mode)) return res.status(400).json({ error: 'Invalid allowance request.' });
    let redis;
    try {
        redis = createRedis();
        const user = await readAppToken(redis, token, MA_AUDIENCE);
        if (!user) return res.status(401).json({ error: 'Sign-in required.' });
        if (mode === 'revoke') {
            await revokeAppToken(redis, token);
            return res.status(200).json({ ok: true });
        }
        if (mode === 'check') return res.status(200).json({ ok: true, user });
        const result = await reserveDailyBrief(redis, user);
        if (!result.allowed) return res.status(429).json({ error: result.reason });
        return res.status(200).json({ ok: true });
    } catch {
        return res.status(503).json({ error: 'AI access temporarily unavailable.' });
    } finally { await closeRedis(redis); }
}
