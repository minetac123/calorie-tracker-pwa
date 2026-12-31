// DeepSeek ("Depřík") proxy for the food-analysis flow. Keeps the API key server-side
// (set DEEPSEEK_API_KEY, COACH_API_KEY, or GEMINI_API_KEY in Vercel).
// Translates incoming Google Gemini format requests from the client into OpenAI-compatible
// DeepSeek Chat Completions format, calls deepseek-flash, and translates the response back
// to Gemini format so the frontend requires zero changes.
const { extractUsername } = require('./_lib/auth');

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || process.env.COACH_API_KEY || process.env.GEMINI_API_KEY || '';
const DEEPSEEK_MODEL = 'deepseek-flash';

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

  if (!DEEPSEEK_API_KEY) {
    return res.status(500).json({ error: { message: 'AI není nakonfigurováno (chybí DEEPSEEK_API_KEY).' } });
  }

  const payload = req.body;
  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({ error: { message: 'Chybí data požadavku' } });
  }

  delete payload.__model;

  // Translate Gemini payload format to DeepSeek (OpenAI) messages format
  const messages = [];

  if (payload.systemInstruction && payload.systemInstruction.parts) {
    const sysText = payload.systemInstruction.parts.map(p => p.text).filter(Boolean).join('\n');
    if (sysText) {
      messages.push({ role: 'system', content: sysText });
    }
  }

  if (payload.contents && Array.isArray(payload.contents)) {
    for (const content of payload.contents) {
      const role = content.role === 'model' ? 'assistant' : 'user';
      const contentParts = [];
      if (content.parts && Array.isArray(content.parts)) {
        for (const part of content.parts) {
          if (part.text) {
            contentParts.push({ type: 'text', text: part.text });
          } else if (part.inlineData) {
            const { mimeType, data } = part.inlineData;
            contentParts.push({
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${data}` }
            });
          }
        }
      }
      if (contentParts.length > 0) {
        messages.push({
          role,
          content: contentParts.length === 1 && contentParts[0].type === 'text' ? contentParts[0].text : contentParts
        });
      }
    }
  }

  const dsPayload = {
    model: DEEPSEEK_MODEL,
    messages: messages,
    response_format: { type: 'json_object' }
  };

  const deadline = Date.now() + 27000;
  const ctrl = new AbortController();
  const timeoutMs = Math.min(25000, deadline - Date.now());
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`
      },
      body: JSON.stringify(dsPayload),
      signal: ctrl.signal
    });
    clearTimeout(timer);

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      console.error('DeepSeek API error:', resp.status, errText.slice(0, 300));
      return res.status(resp.status).json({ error: { message: `DeepSeek chyba: ${resp.status}` } });
    }

    const dsData = await resp.json();
    const resultText = dsData.choices?.[0]?.message?.content || '';

    // Wrap back into Google Gemini response structure so client app.js parsing remains untouched
    const geminiResponse = {
      candidates: [
        {
          content: {
            parts: [
              { text: resultText }
            ]
          }
        }
      ]
    };

    return res.status(200).json(geminiResponse);
  } catch (error) {
    clearTimeout(timer);
    console.error('DeepSeek proxy error:', error);
    return res.status(502).json({ error: { message: 'Depřík služba nedostupná: ' + error.message } });
  }
};
