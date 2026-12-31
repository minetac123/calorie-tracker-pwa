// DeepSeek ("Depřík") proxy for the food-analysis flow. Keeps the API key server-side
// (set DEEPSEEK_API_KEY — or COACH_API_KEY pointing at a DeepSeek key — in Vercel).
// Translates incoming Google Gemini format requests from the client into OpenAI-compatible
// DeepSeek Chat Completions format, calls deepseek-flash, and translates the response back
// to Gemini format so the frontend requires zero changes.
//
// The one exception is the photo-editing path ("nano banana"): DeepSeek cannot
// generate images, so an explicit __model of gemini-2.5-flash-image is forwarded
// to Google when GEMINI_API_KEY is configured.
const { extractUsername } = require('./_lib/auth');
const {
  isConfigured,
  geminiContentsToMessages,
  toGeminiResponse,
  chatCompletion
} = require('./_lib/deepseek');

const GEMINI_IMAGE_MODEL = 'gemini-2.5-flash-image';

function messageText(messages) {
  return messages.map((m) => {
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) return m.content.map((p) => p.text || '').join('\n');
    return '';
  }).join('\n');
}

async function forwardGeminiImageRequest(payload) {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) {
    const err = new Error('Generování upravené fotky vyžaduje Gemini; focení jídla ale běží na Depříkovi.');
    err.status = 503;
    throw err;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 48000);
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent?key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      }
    );
    const body = await resp.text();
    if (!resp.ok) {
      const err = new Error(`Gemini obrázek selhal (${resp.status})`);
      err.status = resp.status;
      throw err;
    }
    try {
      return JSON.parse(body);
    } catch (e) {
      const err = new Error('Gemini vrátil neplatnou odpověď.');
      err.status = 502;
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method !== 'POST') {
    return res.status(405).json({ error: { message: 'Metoda není povolena' } });
  }

  const username = await extractUsername(req.headers.authorization);
  if (!username) {
    return res.status(401).json({ error: { message: 'Nepřihlášen' } });
  }

  const payload = req.body;
  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({ error: { message: 'Chybí data požadavku' } });
  }

  const requestedModel = payload.__model;
  delete payload.__model;

  if (requestedModel) {
    if (requestedModel !== GEMINI_IMAGE_MODEL) {
      return res.status(400).json({ error: { message: 'Nepodporovaný model' } });
    }
    try {
      const data = await forwardGeminiImageRequest(payload);
      return res.status(200).json(data);
    } catch (err) {
      console.error('Gemini image proxy error:', err.message);
      return res.status(err.status === 503 ? 503 : 502).json({ error: { message: err.message } });
    }
  }

  if (!isConfigured()) {
    return res.status(500).json({ error: { message: 'AI není nakonfigurováno (chybí DEEPSEEK_API_KEY).' } });
  }

  const messages = geminiContentsToMessages(payload.systemInstruction, payload.contents);
  if (!messages.length) {
    return res.status(400).json({ error: { message: 'Chybí obsah požadavku' } });
  }

  const gen = payload.generationConfig || {};
  const wantsJson = gen.response_mime_type === 'application/json' ||
    gen.responseMimeType === 'application/json' ||
    /\bjson\b/i.test(messageText(messages));

  // DeepSeek refuses response_format json_object unless the prompt itself
  // mentions "json". All current callers want JSON but one of the meal-check
  // prompts only describes the shape, so make that contract explicit here.
  if (wantsJson && !/\bjson\b/i.test(messageText(messages))) {
    const note = 'Odpověz pouze validním JSON objektem.';
    const sys = messages.find((m) => m.role === 'system');
    if (sys) sys.content = `${sys.content}\n\n${note}`;
    else messages.unshift({ role: 'system', content: note });
  }

  try {
    const data = await chatCompletion({
      messages,
      responseFormat: wantsJson ? 'json_object' : undefined,
      temperature: typeof gen.temperature === 'number' ? gen.temperature : undefined,
      maxTokens: gen.maxOutputTokens || gen.max_output_tokens || 4096,
      timeoutMs: 25000
    });
    return res.status(200).json(toGeminiResponse(data));
  } catch (error) {
    console.error('DeepSeek proxy error:', error.message);
    const status = error.status === 500 ? 500 : 502;
    return res.status(status).json({ error: { message: error.message || 'Depřík služba nedostupná' } });
  }
};
