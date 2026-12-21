
import {
    CENTRAL_ORIGIN,
    closeRedis,
    consumeOAuthState,
    createRedis,
    createSession,
    createSuiteTicket,
    recordFirstSuiteLogin,
} from './_suite-sso.js';

export default async function handler(req, res) {
    const { code, state } = req.query;

    if (!code || !state) {
        return res.status(400).json({ error: 'Missing code or state' });
    }

    const clientId = process.env.LINKEDIN_CLIENT_ID;
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET;
    const redirectUri = process.env.LINKEDIN_REDIRECT_URI;

    if (!clientId || !clientSecret || !redirectUri) {
        console.error("CRITICAL: LinkedIn configuration missing");
        return res.status(500).json({ error: "Server configuration error: LinkedIn keys missing" });
    }

    let redis;
    try {
        redis = createRedis();
        const oauthRequest = await consumeOAuthState(req, res, redis, state);
        if (oauthRequest.provider && oauthRequest.provider !== 'linkedin') throw new Error('OAuth provider mismatch');
        // 1. Exchange code for access token
        const tokenResponse = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uri: redirectUri,
            }),
        });

        if (!tokenResponse.ok) {
            throw new Error(`LinkedIn token exchange failed: ${tokenResponse.status}`);
        }

        const tokenData = await tokenResponse.json();
        if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);

        // 2. Get user info (Basic Profile + Email via OpenID Connect)
        // Endpoint: https://api.linkedin.com/v2/userinfo
        const userInfoResponse = await fetch('https://api.linkedin.com/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });

        if (!userInfoResponse.ok) {
            throw new Error(`LinkedIn user info failed: ${userInfoResponse.status}`);
        }

        const userInfo = await userInfoResponse.json();
        const { sub, name, given_name, family_name, picture, email } = userInfo;

        // Note: LinkedIn OIDC doesn't provide the vanitiy profile URL directly.
        // We'll return what we have and let the frontend handle fallback/UI.

        const user = {
            sub,
            name: name || `${given_name} ${family_name}`,
            picture,
            email,
            email_verified: userInfo.email_verified === true,
            provider: 'linkedin',
        };
        const sessionId = await createSession(res, redis, user);

        const returnTo = oauthRequest.returnTo || `${CENTRAL_ORIGIN}/`;
        try {
            await recordFirstSuiteLogin(redis, user, returnTo);
        } catch (notificationError) {
            // Monitoring must never turn a successful LinkedIn login into an
            // authentication failure.
            console.warn('FDIC_SUITE_LOGIN_MONITOR_FAILED', {
                message: notificationError.message,
            });
        }
        const continueUrl = new URL(returnTo).origin === CENTRAL_ORIGIN
            ? returnTo
            : await createSuiteTicket(redis, user, returnTo, sessionId);

        return res.status(200).json({ ...user, consent: oauthRequest.consent, continueUrl });

    } catch (error) {
        console.error('LinkedIn sign-in could not be completed');
        // Fail loudly by returning a 500 with the error message
        return res.status(500).json({
            error: "Authentication process failed. Restart sign-in."
        });
    } finally {
        await closeRedis(redis);
    }
}


