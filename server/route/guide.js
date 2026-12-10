// The guide character: a helper people can type questions to while they
// build ("how do I make it bigger?"). Typing only, no voice.
//
//   GET  /api/guide/status   -> { available, mode: 'convai'|'practice'|'off', name }
//   POST /api/guide          { text, sessionId? } -> { reply, sessionId, mode }
//
// With CONVAI_API_KEY and CONVAI_CHARACTER_ID in .env, questions go to the
// Convai character (POST https://api.convai.com/character/getResponse,
// form data, voiceResponse off). The key stays on this server; the browser
// never sees it. sessionId is Convai's conversation id, passed back so the
// character remembers the chat.
//
// Without a key, and unless GUIDE_PRACTICE=0, a "practice" guide answers
// from a few built-in tips about the editor, so the feature can be tried
// and tested for free.
//
// Messages are checked with the same filter as AI prompts (no emails,
// phone numbers or links; no blocked words) and are never logged.

import express from 'express';
import { checkPrompt } from '../generate/promptFilter.js';
import { cleanSessionId } from '../generate/limits.js';

const router = express.Router();

const convaiKey = () => process.env.CONVAI_API_KEY;
const convaiCharacter = () => process.env.CONVAI_CHARACTER_ID;
const convaiBase = () => (process.env.CONVAI_API_BASE || 'https://api.convai.com').replace(/\/$/, '');
const guideName = () => process.env.GUIDE_NAME || 'Guide';
const perSessionLimit = () => Number(process.env.GUIDE_LIMIT_PER_SESSION) || 60;

function mode() {
  if (convaiKey() && convaiCharacter()) return 'convai';
  return process.env.GUIDE_PRACTICE === '0' ? 'off' : 'practice';
}

// Messages per browser session, reset when the server restarts.
const counts = new Map();

// Practice answers: first matching rule wins, so specific actions (move,
// size, turn) come before the general "make" and "how" rules.
const TIPS = [
  [/^(hi|hello|hey|yo)\b/i, "Hi! I'm here to help you build. Ask me how to add things, make something new, or step into your world in VR."],
  [/\b(move|walk|run|animat|bones?)\b/i, 'Pick a character you made, then press "Make it move" in the Things tab. To walk around, choose it in the Player tab: W walks forward, ← and → turn, Space jumps.'],
  [/\b(big|small|size|bigger|smaller|scale)\b/i, 'Click the object, then use the Size slider or the + and − buttons in the Things tab on the right.'],
  [/\b(turn|rotate|spin|straight)\b/i, 'Click the object, then use "Turn 90°" or the Turn sliders in the Things tab. You can also right-drag it.'],
  [/\b(delete|remove|get rid)\b/i, 'Click the object, then press "Remove object" at the bottom of the Things tab.'],
  [/\b(sky|ground|grass|night|day|sun|moon)\b/i, 'Open the World tab on the right to change the sky, the ground and the time of day.'],
  [/\b(vr|headset|quest|inside|publish|share|code)\b/i, 'Press "View in VR" at the top. "Send to headset" gives you a short code to type into the viewer on the headset.'],
  [/\b(save|keep|later|again)\b/i, 'Press "Save world" at the top. To reuse one object, click it and press "Save to My things".'],
  [/\b(add|put|place|drag)\b/i, 'Drag a card from the panel on the left onto the ground, or just click it. Objects and Environments are separate tabs.'],
  [/\b(make|create|generate|new|ai|draw|picture)\b/i, 'Use "Make something new" at the bottom left. Type what you want, like "a red rocket", or give it a picture, then wait about half a minute.'],
  [/\b(stuck|help|how|what)\b/i, 'Try this: add an environment, drop in two objects, make one new thing with the AI maker, then press "View in VR". Ask me about any of those steps.']
];

function practiceReply(text) {
  const hit = TIPS.find(([re]) => re.test(text));
  return hit ? hit[1] : "I'm not sure about that one. Ask me how to add things, make something new, change the sky, or see your world in VR.";
}

async function convaiReply(text, sessionId) {
  const form = new FormData();
  form.append('userText', text);
  form.append('charID', convaiCharacter());
  form.append('sessionID', sessionId || '-1');
  form.append('voiceResponse', 'False');
  const res = await fetch(`${convaiBase()}/character/getResponse`, {
    method: 'POST',
    headers: { 'CONVAI-API-KEY': convaiKey() },
    body: form,
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) throw new Error(`Convai HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.text) throw new Error('Convai sent no text');
  return { reply: String(data.text).trim(), sessionId: data.sessionID ? String(data.sessionID) : null };
}

router.get('/status', (req, res) => {
  const m = mode();
  res.json({ available: m !== 'off', mode: m, name: guideName() });
});

router.post('/', async (req, res) => {
  const m = mode();
  if (m === 'off') return res.status(503).json({ error: 'The guide is not set up yet.' });

  const check = checkPrompt(req.body?.text);
  if (!check.ok) return res.status(400).json({ error: check.reason });

  const session = cleanSessionId(req.get('X-Generation-Session'));
  const used = counts.get(session) || 0;
  if (used >= perSessionLimit()) {
    return res.status(429).json({ error: "I've answered lots of questions! Ask a grown-up if you're stuck." });
  }
  counts.set(session, used + 1);

  if (m === 'practice') {
    return res.json({ reply: practiceReply(check.prompt), sessionId: null, mode: m });
  }
  try {
    const convaiSession = /^[A-Za-z0-9_-]{1,128}$/.test(String(req.body?.sessionId || '')) ? req.body.sessionId : null;
    const { reply, sessionId } = await convaiReply(check.prompt, convaiSession);
    res.json({ reply, sessionId, mode: m });
  } catch (err) {
    console.error('[guide] Convai request failed:', err.message); // no user text in logs
    counts.set(session, used); // a failed answer doesn't use up a turn
    res.status(502).json({ error: "The guide can't answer right now. Try again in a moment." });
  }
});

export default router;
