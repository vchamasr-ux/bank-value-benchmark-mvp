export const GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const MAX_PROMPT_CHARS = 90_000;
export const MAX_BODY_BYTES = 256_000;
export const MAX_OUTPUT_TOKENS = 6144;

export class BriefError extends Error {
    constructor(message, statusCode = 503) {
        super(message);
        this.statusCode = statusCode;
    }
}

export function validateBody(body) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new BriefError('Invalid brief request.', 400);
    }
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BODY_BYTES) {
        throw new BriefError('Brief request exceeds the size limit.', 413);
    }
}

// A single bounded request. No API key in the URL, no client-provided model,
// no grounding or arbitrary tools, no raw upstream errors returned to clients.
export async function generateBrief(prompt, schema, { fetchImpl = fetch, apiKey = process.env.GEMINI_FREE_TIER_API_KEY } = {}) {
    if (!apiKey?.trim()) throw new BriefError('AI service is not configured.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new BriefError('Missing brief data.', 400);
    if (prompt.length > MAX_PROMPT_CHARS) throw new BriefError('Brief exceeds the size limit.', 413);
    const generationConfig = { maxOutputTokens: MAX_OUTPUT_TOKENS };
    if (schema) {
        generationConfig.responseMimeType = 'application/json';
        if (schema !== true) generationConfig.responseSchema = schema;
    }
    let response;
    try {
        response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig }),
            signal: AbortSignal.timeout(45_000),
        });
    } catch {
        throw new BriefError('AI service is temporarily unavailable.');
    }
    if (!response.ok) throw new BriefError(
        response.status === 429 ? 'AI capacity is temporarily exhausted. Try again later.' : 'AI service is temporarily unavailable.',
        response.status === 429 ? 429 : 503,
    );
    let candidate;
    try { candidate = (await response.json()).candidates?.[0]; } catch { throw new BriefError('AI returned an invalid response.'); }
    if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
        throw new BriefError('AI could not finish this brief. Try a smaller analysis.');
    }
    const text = candidate?.content?.parts?.filter(part => !part.thought && typeof part.text === 'string')
        .map(part => part.text).join('').trim();
    if (!text) throw new BriefError('AI returned an empty brief.');
    return text;
}
