// The guide character (server/route/guide.js): people type a question and
// get a short answer, from Convai when it's set up, or from built-in tips in
// practice mode. Typing only; nothing is recorded by the browser.

import { generationSessionId } from './generate';

const NO_SERVER = 'The guide needs the world server. Start it with "npm run server".';

async function request(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error(NO_SERVER);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // e.g. the Vite proxy's error page when the server is down
  }
  if (!res.ok) {
    if (!body && res.status >= 500) throw new Error(NO_SERVER);
    throw new Error(body?.error || `Something went wrong (error ${res.status}).`);
  }
  return body;
}

/** @returns {Promise<{ available: boolean, mode: 'convai'|'practice'|'off', name: string }>} */
export function fetchGuideStatus() {
  return request('/api/guide/status');
}

/**
 * @param {string} text - the question
 * @param {string|null} sessionId - from the previous answer, so the guide remembers the chat
 * @returns {Promise<{ reply: string, sessionId: string|null, mode: string }>}
 */
export function askGuide(text, sessionId) {
  return request('/api/guide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Generation-Session': generationSessionId() },
    body: JSON.stringify({ text, sessionId })
  });
}
