import {
    CENTRAL_ORIGIN, closeRedis, consumeOAuthState, createRedis, createSession,
    createSuiteTicket, normalizeReturnTo, recordFirstSuiteLogin,
} from './_suite-sso.js';

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const { code, state, error } = req.query;
    if (error || typeof code !== 'string' || typeof state !== 'string') {
        return res.status(400).json({ error: 'Google sign-in was not completed.' });
    }
    let redis;
    try {
        const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
        const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
        const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();
        if (!clientId || !clientSecret || redirectUri !== `${CENTRAL_ORIGIN}/api/auth/google`) {
            return res.status(503).json({ error: 'Google sign-in is not configured.' });
        }
        redis = createRedis();
        const pending = await consumeOAuthState(req, res, redis, state);
        if (pending.provider !== 'google' || !pending.verifier) throw new Error('Invalid OAuth state');
        const tokens = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri,
                client_id: clientId, client_secret: clientSecret, code_verifier: pending.verifier }),
            signal: AbortSignal.timeout(15000),
        });
        if (!tokens.ok) throw new Error('Token exchange failed');
        const token = (await tokens.json()).access_token;
        if (!token) throw new Error('Missing access token');
        // Request identity directly from Google's OIDC UserInfo endpoint with
        // the access token from this state- and PKCE-bound authorization code.
        const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
            headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error('UserInfo failed');
        const profile = await response.json();
        if (typeof profile.sub !== 'string' || !profile.sub || profile.email_verified !== true || !profile.email) {
            throw new Error('Verified Google identity required');
        }
        const user = { sub: `google:${profile.sub}`, provider: 'google',
            name: profile.name || 'Google member', email: profile.email,
            email_verified: true, picture: profile.picture || null };
        const sessionId = await createSession(res, redis, user);
        const returnTo = normalizeReturnTo(pending.returnTo, CENTRAL_ORIGIN);
        if (pending.consent) {
            try { await recordFirstSuiteLogin(redis, user, returnTo); } catch { console.warn('Suite sign-in notification unavailable'); }
        }
        return res.redirect(302, await createSuiteTicket(redis, user, returnTo, sessionId));
    } catch {
        return res.status(400).json({ error: 'Google sign-in could not be completed. Please restart sign-in.' });
    } finally { await closeRedis(redis); }
}
