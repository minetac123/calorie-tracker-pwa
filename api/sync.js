const { kvGet, kvPut } = require('./_lib/store');
const { extractUsername } = require('./_lib/auth');

// The Telegram bot is a second writer to this same document — it adds food
// via [[ACTION]], weight via /vaha, and its own chat messages, all straight
// to the cloud copy. If a device pushes its full local snapshot as a blind
// overwrite, anything Telegram wrote after that device's last pull is gone —
// silently, because the device has no idea it was ever there. So on every
// push, every field a second writer can touch gets merged against whatever is
// already stored instead of replaced outright. The plan layer keeps the simple
// "client wins" behavior, since only the app itself writes it.
function mergeLogsByDate(existing, incoming) {
  const out = Object.assign({}, incoming || {});
  const ex = existing || {};
  Object.keys(ex).forEach((date) => {
    const exItems = Array.isArray(ex[date]) ? ex[date] : [];
    const inItems = Array.isArray(out[date]) ? out[date] : [];
    const seen = new Set(inItems.filter(Boolean).map((i) => i.id).filter(Boolean));
    out[date] = inItems.concat(exItems.filter((i) => i && i.id && !seen.has(i.id)));
  });
  return out;
}

function mergeDatedEntries(existing, incoming) {
  const byDate = new Map();
  // Incoming (this device's copy) is applied second so it wins when both
  // sides logged the same date — the more common case is the device editing
  // today's entry after having already pulled it.
  (Array.isArray(existing) ? existing : []).forEach((l) => { if (l && l.date) byDate.set(l.date, l); });
  (Array.isArray(incoming) ? incoming : []).forEach((l) => { if (l && l.date) byDate.set(l.date, l); });
  return Array.from(byDate.values()).sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

function mergeExerciseLogs(existing, incoming) {
  const out = {};
  const ex = (existing && typeof existing === 'object') ? existing : {};
  const inc = (incoming && typeof incoming === 'object') ? incoming : {};
  const keys = new Set([...Object.keys(ex), ...Object.keys(inc)]);
  keys.forEach((k) => {
    const a = ex[k] && typeof ex[k] === 'object' ? ex[k] : null;
    const b = inc[k] && typeof inc[k] === 'object' ? inc[k] : null;
    if (!a && !b) return;
    const byDate = new Map();
    (a && Array.isArray(a.sessions) ? a.sessions : []).forEach((s) => {
      if (s && s.date && Array.isArray(s.sets) && s.sets.length) byDate.set(s.date, s);
    });
    (b && Array.isArray(b.sessions) ? b.sessions : []).forEach((s) => {
      if (s && s.date && Array.isArray(s.sets) && s.sets.length) byDate.set(s.date, s);
    });
    const sessions = Array.from(byDate.values())
      .sort((x, y) => String(x.date).localeCompare(String(y.date)))
      .slice(-200);
    out[k] = {
      name: (b && b.name) || (a && a.name) || k,
      sessions
    };
  });
  return out;
}

function mergeCoachChats(existing, incoming) {
  const out = (Array.isArray(incoming) ? incoming : []).map((c) => Object.assign({}, c));
  const byId = new Map(out.filter((c) => c && c.id).map((c) => [c.id, c]));
  (Array.isArray(existing) ? existing : []).forEach((exChat) => {
    if (!exChat || !exChat.id) return;
    const inChat = byId.get(exChat.id);
    if (!inChat) { out.push(exChat); return; }
    const seen = new Set((inChat.messages || []).map((m) => m && `${m.ts}|${m.role}|${m.text}`));
    const newMsgs = (exChat.messages || []).filter((m) => m && !seen.has(`${m.ts}|${m.role}|${m.text}`));
    if (newMsgs.length) {
      inChat.messages = (inChat.messages || []).concat(newMsgs).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      if ((exChat.updatedAt || 0) > (inChat.updatedAt || 0)) inChat.updatedAt = exChat.updatedAt;
    }
  });
  return out;
}

// Pole, která klient (syncToCloud v app.js) a MCP klient skutečně posílají.
// Cokoli jiného se zahodí — hlavně žádné `apiKey`, hesla ani `__proto__`.
// Pole navíc (collapsedCats, coachHistory, mealLocks…) jsou tu proto, aby
// starší klient, který je někdy poslal, o ně nepřišel.
const SYNC_OBJECT_FIELDS = new Set([
  'goals', 'logs', 'water', 'collapsedCats', 'profile', 'targets', 'calorieMode',
  'workoutPlan', 'mealPlan', 'workoutLogs', 'mealChecks', 'exerciseLogs',
  'dayNotes', 'steps'
]);
const SYNC_ARRAY_FIELDS = new Set([
  'weightLogs', 'favorites', 'coachChats', 'coachHistory', 'coachMemories',
  'coachLog', 'coachSummaries', 'sessionHistory', 'miniApps', 'measurements',
  'cardioLogs', 'sleepLogs', 'moodLogs', 'injuries', 'mealLocks',
  'shoppingBought', 'onboardingChat'
]);
const SYNC_NUMBER_FIELDS = new Set(['weight', 'weightTarget', 'planSavedAt']);
const SYNC_BOOL_FIELDS = new Set(['coachMemoryEnabled', 'onboardingDone']);
const MAX_SYNC_BYTES = 2 * 1024 * 1024;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function fieldTypeOk(key, value) {
  if (SYNC_OBJECT_FIELDS.has(key)) return value === null || isPlainObject(value);
  if (SYNC_ARRAY_FIELDS.has(key)) return Array.isArray(value);
  if (SYNC_NUMBER_FIELDS.has(key)) return typeof value === 'number' && Number.isFinite(value);
  if (SYNC_BOOL_FIELDS.has(key)) return typeof value === 'boolean';
  return false;
}

// Z payloadu nechá jen whitelistovaná pole se správným typem. Pole se špatným
// typem nahradí hodnotou z cloudu (když existuje), jinak se zahodí — merge
// logika níže pak chybějící pole doplní z existujícího záznamu místo aby
// přepsala cloud neplatným typem.
function sanitizeSyncPayload(appData, existing) {
  const clean = {};
  const allowed = new Set([...SYNC_OBJECT_FIELDS, ...SYNC_ARRAY_FIELDS, ...SYNC_NUMBER_FIELDS, ...SYNC_BOOL_FIELDS]);
  allowed.forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(appData, key)) return;
    if (fieldTypeOk(key, appData[key])) {
      clean[key] = appData[key];
    } else if (existing && Object.prototype.hasOwnProperty.call(existing, key) && fieldTypeOk(key, existing[key])) {
      clean[key] = existing[key];
    }
  });
  return clean;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const username = await extractUsername(req.headers.authorization);
  if (!username) {
    return res.status(401).json({ error: 'Nepřihlášen' });
  }

  const blobPath = `data/${username}.json`;

  try {
    // SAVE data to cloud
    if (req.method === 'POST') {
      let appData = req.body;

      if (!isPlainObject(appData)) {
        return res.status(400).json({ error: 'Žádná data k uložení' });
      }

      if (JSON.stringify(appData).length > MAX_SYNC_BYTES) {
        return res.status(413).json({ error: 'Data jsou příliš velká' });
      }

      const existing = await kvGet(blobPath);
      appData = sanitizeSyncPayload(appData, existing);
      if (existing) {
        appData.logs = mergeLogsByDate(existing.logs, appData.logs);
        appData.weightLogs = mergeDatedEntries(existing.weightLogs, appData.weightLogs);
        appData.coachChats = mergeCoachChats(existing.coachChats, appData.coachChats);

        // Health logs the coach's tools write. Same reasoning as weightLogs:
        // the Telegram bot and the app are both writers, so a blind overwrite
        // would drop whatever the other one added since this device last read.
        ['measurements', 'sleepLogs', 'moodLogs'].forEach((k) => {
          appData[k] = mergeDatedEntries(existing[k], appData[k]);
        });
        ['cardioLogs', 'injuries', 'sessionHistory'].forEach((k) => {
          const out = Array.isArray(appData[k]) ? appData[k].slice() : [];
          const seen = new Set(out.map((x) => x && x.id).filter(Boolean));
          (Array.isArray(existing[k]) ? existing[k] : []).forEach((x) => {
            if (x && x.id && !seen.has(x.id)) out.push(x);
          });
          appData[k] = k === 'sessionHistory'
            ? out.sort((a, b) => String((b && b.date) || '').localeCompare(String((a && a.date) || ''))).slice(0, 60)
            : out;
        });
        appData.exerciseLogs = mergeExerciseLogs(existing.exerciseLogs, appData.exerciseLogs);
        ['dayNotes', 'steps', 'water', 'workoutLogs'].forEach((k) => {
          appData[k] = Object.assign({}, existing[k] || {}, appData[k] || {});
        });
        // Keep the scalar "current weight" pointed at whichever entry ended
        // up newest after the merge, so a /vaha logged on another surface
        // isn't shadowed by this device's older value.
        if (appData.weightLogs.length) appData.weight = appData.weightLogs[0].weight;
      }

      await kvPut(blobPath, appData);

      return res.status(200).json({ success: true, message: 'Data uložena' });
    }

    // LOAD data from cloud
    if (req.method === 'GET') {
      const appData = await kvGet(blobPath);
      return res.status(200).json({ success: true, appData: appData || null });
    }

    return res.status(405).json({ error: 'Metoda není povolena' });

  } catch (error) {
    console.error('Sync error:', error);
    return res.status(500).json({ error: 'Chyba serveru' });
  }
};
