// Daily proactive check-in sent to all Telegram-linked users.
// Triggered by Vercel Cron (see vercel.json). Vercel passes
// Authorization: Bearer <CRON_SECRET> automatically when CRON_SECRET is set.
//
// This used to send a generic line every single morning. A message that arrives
// whether or not anything happened is noise, and noise gets muted. Now the data
// is checked for something actually worth saying, and when nothing scores, the
// user hears nothing at all — which is most days, by design.
const { kvGet } = require('./_lib/store');
const { getTelegramIndex, sendMessage } = require('./_lib/telegram');
const { detectSignals } = require('./_lib/signals');
const { timingSafeEqualStr } = require('./_lib/auth');
const { isConfigured, chatCompletion, responseText } = require('./_lib/deepseek');
// Trimmed because a mobile paste into the Vercel dashboard can pick up a
// trailing newline that is invisible and unfixable from the UI. The secret's
// actual content still has to match exactly.
const CRON_SECRET = (process.env.CRON_SECRET || '').trim();

module.exports = async function handler(req, res) {
  // Fail-closed: bez CRON_SECRET cron vůbec nespouštět. Dřív se při chybějícím
  // secretu kontrola přeskočila a endpoint mohl kdokoli zavolat anonymně.
  if (!CRON_SECRET) {
    console.error('Cron: CRON_SECRET není nastaven, odmítám spustit');
    return res.status(503).json({ error: 'Cron není nastaven' });
  }
  // Accept the Vercel cron invocation (Authorization: Bearer <CRON_SECRET>)
  const auth = req.headers.authorization || '';
  if (!timingSafeEqualStr(auth.replace(/^Bearer\s+/, '').trim(), CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const index = await getTelegramIndex();
  if (!index || index.length === 0) return res.status(200).json({ sent: 0 });
  if (!isConfigured()) {
    console.error('Cron: chybí DEEPSEEK_API_KEY');
    return res.status(503).json({ error: 'AI není nakonfigurováno' });
  }

  // Czech local date so it matches the keys the app stores logs under.
  let today;
  try {
    today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
  } catch (e) {
    today = new Date().toISOString().split('T')[0];
  }
  let sent = 0;
  let skipped = 0;

  for (const { username, chatId } of index) {
    try {
      // Load user data
      const userData = await kvGet(`data/${username}.json`);
      if (!userData) continue;

      const signals = detectSignals(userData, today);
      if (!signals.length) {
        skipped++;
        continue; // nothing happened worth a notification — stay quiet
      }
      const top = signals[0];
      console.log(`Cron: ${username} -> ${top.id}`);

      const prompt = `Jsi AI kouč a píšeš uživateli sám od sebe do Telegramu, protože sis něčeho všiml v jeho datech.

TOHLE JSI ZJISTIL (je to pravda, spočítáno z jeho čísel):
${top.fact}

CO S TÍM: ${top.hint}

JAK PSÁT:
- jedna zpráva, max 160 znaků
- začni malým písmenem, nekonči tečkou, žádné emoji
- gen-z čeština, mluv jako kámoš
- ZMIŇ TO KONKRÉTNÍ ČÍSLO z toho, co jsi zjistil — bez něj je zpráva k ničemu
- nekonči otázkou, pokud na ni fakt potřebuješ odpověď
- žádné motivační fráze typu "makej dál" nebo "jen tak dál"
- nevymýšlej si žádná další čísla ani fakta, máš jen tohle`;

      let reply = null;
      try {
        const data = await chatCompletion({
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: 'Napiš tu jednu zprávu.' }
          ],
          temperature: 0.8,
          maxTokens: 200,
          timeoutMs: 12000
        });
        reply = responseText(data).trim();
      } catch (e) {
        console.error(`Cron: AI chyba pro ${username}:`, e.message);
      }

      if (reply) {
        await sendMessage(chatId, reply);
        sent++;
      }
    } catch (e) {
      console.error(`Cron: error for ${username}:`, e.message);
    }
  }

  return res.status(200).json({ sent, skipped, total: index.length });
};
