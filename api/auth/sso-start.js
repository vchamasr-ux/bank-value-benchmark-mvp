import { createHash } from 'node:crypto';
import {
    CENTRAL_ORIGIN,
    closeRedis,
    createOAuthState,
    createRedis,
    createSuiteTicket,
    normalizeReturnTo,
    readSession,
    randomToken,
} from './_suite-sso.js';

export default async function handler(req, res) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    let redis;
    try {
        const returnTo = normalizeReturnTo(req.query.return_to, `${CENTRAL_ORIGIN}/`);
        redis = createRedis();
        const provider = req.query.provider || 'linkedin';
        if (!['google', 'linkedin'].includes(provider)) return res.status(400).json({ error: 'Unsupported sign-in provider' });
        const session = await readSession(req, redis);
        if (session && (session.user.provider || 'linkedin') === provider) {
            return res.redirect(302, await createSuiteTicket(redis, session.user, returnTo, session.sessionId));
        }

        if (provider === 'google') {
            const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
            const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
            const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();
            if (!clientId || !clientSecret || redirectUri !== `${CENTRAL_ORIGIN}/api/auth/google`) {
                return res.status(503).json({ error: 'Google sign-in is not yet configured. Use LinkedIn.' });
            }
            const verifier = randomToken(32);
            const state = await createOAuthState(res, redis, {
                returnTo, consent: req.query.consent === '1', provider, verifier,
            });
            const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
            url.search = new URLSearchParams({
                response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
                state, scope: 'openid email profile', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
                code_challenge_method: 'S256', prompt: 'select_account',
            }).toString();
            return res.redirect(302, url.toString());
        }

        const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
        const redirectUri = process.env.LINKEDIN_REDIRECT_URI?.trim();
        if (!clientId || !redirectUri) throw new Error('LinkedIn is not configured');

        const state = await createOAuthState(res, redis, {
            returnTo,
            consent: req.query.consent === '1',
            provider: 'linkedin',
        });
        const authUrl = new URL('https://www.linkedin.com/oauth/v2/authorization');
        authUrl.search = new URLSearchParams({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: redirectUri,
            state,
            scope: 'openid profile email',
        }).toString();
        return res.redirect(302, authUrl.toString());
    } catch (error) {
        console.error('Suite SSO start failed:', error);
        return res.status(400).json({ error: 'Unable to start suite sign-in', details: error.message });
    } finally {
        await closeRedis(redis);
    }
}

