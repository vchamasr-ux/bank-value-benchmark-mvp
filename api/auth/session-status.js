import { CENTRAL_ORIGIN, closeRedis, createRedis, isAllowedSuiteOrigin, readSession } from './_suite-sso.js';

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    if (req.query?.providers === '1') {
        const origin = req.headers.origin;
        if (origin && isAllowedSuiteOrigin(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
        }
        const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
            && process.env.GOOGLE_REDIRECT_URI?.trim() === `${CENTRAL_ORIGIN}/api/auth/google`);
        return res.status(200).json({ googleEnabled });
    }
    let redis;
    try {
        redis = createRedis();
        const session = await readSession(req, redis);
        return res.status(200).json({ user: session?.user || null });
    } catch {
        return res.status(503).json({ error: 'Sign-in temporarily unavailable.' });
    } finally { await closeRedis(redis); }
}
