// Shared DeepSeek ("Depřík") client for the serverless API.
//
// DeepSeek exposes an OpenAI-compatible Chat Completions endpoint. Callers in
// this repo still build Gemini-style payloads (some of them predate the switch),
// so this module also carries the small translation helpers used by the proxy
// in api/gemini.js and the coach tool loop in api/chat.js.
const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
// deepseek-chat is the non-thinking alias of DeepSeek Flash and handles both
// vision and tool calling. The reasoning variant (deepseek-flash) burns
// output tokens on reasoning_content before writing JSON, which truncates
// short responses; DEEPSEEK_MODEL can still override this.
const DEFAULT_MODEL = 'deepseek-chat';

function apiKey() {
  return process.env.DEEPSEEK_API_KEY || process.env.COACH_API_KEY || '';
}

function modelName() {
  return process.env.DEEPSEEK_MODEL || DEFAULT_MODEL;
}

function isConfigured() {
  return !!apiKey();
}

// Gemini tool declarations type their JSON Schema with upper-case names
// (OBJECT, STRING, ...). OpenAI-compatible tool calling expects lower-case
// JSON Schema types, so walk the schema and normalise just those values.
function schemaToJsonSchema(node) {
  if (Array.isArray(node)) return node.map(schemaToJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' && typeof value === 'string') {
      out[key] = value.toLowerCase();
    } else if (key === 'properties' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([prop, schema]) => [prop, schemaToJsonSchema(schema)])
      );
    } else if (key === 'items') {
      out[key] = schemaToJsonSchema(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

// Accepts either Gemini-style declarations ({ name, description, parameters })
// or already-converted OpenAI tools.
function toolsToOpenAI(tools) {
  return (Array.isArray(tools) ? tools : []).map((tool) => {
    if (tool && tool.type === 'function' && tool.function) return tool;
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || '',
        parameters: schemaToJsonSchema(tool.parameters || { type: 'OBJECT', properties: {} })
      }
    };
  });
}

function inlineDataToImagePart(inlineData) {
  if (!inlineData || !inlineData.data) return null;
  const mimeType = inlineData.mimeType || 'image/jpeg';
  return {
    type: 'image_url',
    image_url: { url: `data:${mimeType};base64,${inlineData.data}` }
  };
}

// Translate a Gemini generateContent request (systemInstruction + contents)
// into OpenAI chat messages. Used by the food-analysis proxy.
function geminiContentsToMessages(systemInstruction, contents) {
  const messages = [];
  const sysParts = (systemInstruction && Array.isArray(systemInstruction.parts)) ? systemInstruction.parts : [];
  const sysText = sysParts.map((p) => (p && p.text) || '').filter(Boolean).join('\n');
  if (sysText) messages.push({ role: 'system', content: sysText });

  if (Array.isArray(contents)) {
    for (const content of contents) {
      if (!content || !Array.isArray(content.parts)) continue;
      const role = content.role === 'model' ? 'assistant' : 'user';
      const parts = [];
      for (const part of content.parts) {
        if (!part) continue;
        if (part.text) {
          parts.push({ type: 'text', text: part.text });
        } else if (part.inlineData) {
          const imagePart = inlineDataToImagePart(part.inlineData);
          if (imagePart) parts.push(imagePart);
        }
      }
      if (!parts.length) continue;
      messages.push({
        role,
        content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts
      });
    }
  }
  return messages;
}

function responseText(data) {
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  return (message && typeof message.content === 'string') ? message.content : '';
}

// Wrap a DeepSeek result in the Gemini response shape the existing frontend
// parses, so no client-side change is needed for the food-analysis flow.
function toGeminiResponse(data) {
  const choice = data && data.choices && data.choices[0];
  const text = (choice && choice.message && choice.message.content) || '';
  const finishReason = choice && choice.finish_reason === 'length' ? 'MAX_TOKENS' : 'STOP';
  return {
    candidates: [
      {
        content: { parts: [{ text }] },
        finishReason
      }
    ]
  };
}

function errorDetail(body) {
  try {
    const parsed = JSON.parse(body);
    return (parsed && parsed.error && parsed.error.message) || '';
  } catch (e) {
    return String(body || '').slice(0, 200);
  }
}

// One Chat Completions request. Resolves with the parsed response body or
// rejects with an Error carrying `status` and `detail` for the handler to map.
async function chatCompletion({
  messages,
  tools,
  responseFormat,
  temperature,
  maxTokens,
  timeoutMs = 25000,
  signal,
  model
}) {
  const key = apiKey();
  if (!key) {
    const err = new Error('Chybí DEEPSEEK_API_KEY');
    err.status = 500;
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const payload = {
    model: model || modelName(),
    messages,
    stream: false
  };
  if (Array.isArray(tools) && tools.length) payload.tools = tools;
  if (responseFormat === 'json_object') payload.response_format = { type: 'json_object' };
  if (temperature != null) payload.temperature = temperature;
  if (maxTokens) payload.max_tokens = maxTokens;

  try {
    const resp = await fetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const body = await resp.text();
    if (!resp.ok) {
      const detail = errorDetail(body);
      console.error('DeepSeek API error:', resp.status, detail.slice(0, 300));
      const err = new Error(detail ? `Depřík API chyba (${resp.status}): ${detail.slice(0, 200)}` : `Depřík API chyba (${resp.status})`);
      err.status = resp.status;
      err.detail = detail;
      throw err;
    }
    try {
      return JSON.parse(body);
    } catch (e) {
      const err = new Error('Depřík vrátil neplatnou odpověď.');
      err.status = 502;
      throw err;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('Depřík neodpověděl včas (timeout).');
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

module.exports = {
  apiKey,
  modelName,
  isConfigured,
  schemaToJsonSchema,
  toolsToOpenAI,
  inlineDataToImagePart,
  geminiContentsToMessages,
  responseText,
  toGeminiResponse,
  chatCompletion
};
