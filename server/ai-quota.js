import { createHash, randomBytes } from 'node:crypto';

const VISITOR_DAILY_LIMIT = 3;
const DEFAULT_GLOBAL_DAILY_LIMIT = 30;
const KEY_TTL_SECONDS = 172800;
const TOKEN_TTL_SECONDS = 7 * 86400;
export const MA_AUDIENCE = 'https://bank-ma-radar.vercel.app';

const hash = value => createHash('sha256').update(value).digest('hex');

export function dailyKeyDate(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const get = type => parts.find(part => part.type === type).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
}

export function globalLimit(env = process.env) {
    const raw = env.AI_DAILY_GLOBAL_LIMIT;
    if (raw === undefined || raw === '') return DEFAULT_GLOBAL_DAILY_LIMIT;
    const limit = Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error('Invalid AI_DAILY_GLOBAL_LIMIT configuration');
    }
    return limit;
}

// Both counters are checked and incremented together, without an interleaving race.
export const RESERVE_SCRIPT = `
local u = tonumber(redis.call('GET', KEYS[1]) or '0')
local g = tonumber(redis.call('GET', KEYS[2]) or '0')
if u >= tonumber(ARGV[1]) then return 1 end
if g >= tonumber(ARGV[2]) then return 2 end
redis.call('INCR', KEYS[1])
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
return 0
`;

export async function reserveDailyBrief(redis, user, now = new Date(), env = process.env) {
    if (!user?.sub || typeof user.sub !== 'string') throw new Error('Verified user required');
    const day = dailyKeyDate(now);
    // Preserve identity across providers when their verified email is available;
    // never use client-supplied or unverified profile fields for quota identity.
    const identity = user.email_verified === true && typeof user.email === 'string' && user.email
        ? `email:${user.email.trim().toLowerCase()}`
        : `subject:${user.provider || 'linkedin'}:${user.sub}`;
    const userKey = `suite:ai:quota:v1:${day}:user:${hash(identity)}`;
    const globalKey = `suite:ai:quota:v1:${day}:global`;
    const result = Number(await redis.eval(RESERVE_SCRIPT, 2, userKey, globalKey,
        VISITOR_DAILY_LIMIT, globalLimit(env), KEY_TTL_SECONDS));
    switch (result) {
        case 0: return { allowed: true };
        case 1: return { allowed: false, reason: 'Daily limit of three AI briefs reached.' };
        case 2: return { allowed: false, reason: 'The suite has reached its daily AI capacity.' };
        default: throw new Error('Unexpected quota result');
    }
}

export async function issueAppToken(redis, user, audience, sessionId) {
    if (!user?.sub || audience !== MA_AUDIENCE || !sessionId) throw new Error('Invalid app token request');
    const token = randomBytes(32).toString('base64url');
    await redis.set(`suite:ai:app-session:${hash(token)}`, JSON.stringify({user, audience, sessionId}), 'EX', TOKEN_TTL_SECONDS);
    return token;
}

export async function readAppToken(redis, token, audience) {
    if (audience !== MA_AUDIENCE || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const value = await redis.get(`suite:ai:app-session:${hash(token)}`);
    if (!value) return null;
    const session = JSON.parse(value);
    if (session.audience !== audience || !session.sessionId || !session.user?.sub) return null;
    const centralRaw = await redis.get(`suite:sso:session:${session.sessionId}`);
    if (!centralRaw) return null;
    const centralUser = JSON.parse(centralRaw);
    return centralUser.sub === session.user.sub ? centralUser : null;
}

export async function revokeAppToken(redis, token) {
    if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
        await redis.del(`suite:ai:app-session:${hash(token)}`);
    }
}
