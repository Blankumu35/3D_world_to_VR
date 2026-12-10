import React, { useEffect, useRef, useState } from 'react';
import { fetchGuideStatus, askGuide } from '../../services/guide';

/**
 * GuidePanel: a chat with the guide character, bottom right.
 * Closed, it's a round "Ask the guide" button; open, a small chat where
 * people type a question. App opens it when the player presses E next to
 * a Guide placed in the world (action { type: 'guide' }).
 * Typing only. Hidden when the server says the guide is off.
 */
export function GuidePanel({ open, onOpenChange }) {
  const [status, setStatus] = useState(null); // { available, mode, name } | null
  const [messages, setMessages] = useState([]); // [{ from: 'you'|'guide', text }]
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sessionRef = useRef(null); // Convai's conversation id
  const listRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    fetchGuideStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy]);

  if (!status?.available) return null;
  const name = status.name || 'Guide';

  const send = async (e) => {
    e.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    setText('');
    setError('');
    setMessages((m) => [...m, { from: 'you', text: question }]);
    setBusy(true);
    try {
      const { reply, sessionId } = await askGuide(question, sessionRef.current);
      if (sessionId) sessionRef.current = sessionId;
      setMessages((m) => [...m, { from: 'guide', text: reply }]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button style={openButtonStyle} onClick={() => onOpenChange(true)} aria-label={`Ask the ${name}`}>
        💬 Ask the {name.toLowerCase() === 'guide' ? 'guide' : name}
      </button>
    );
  }

  return (
    <div style={panelStyle} role="dialog" aria-label={`Chat with the ${name}`}>
      <div style={headerStyle}>
        <span>🧑‍🏫 {name}</span>
        {status.mode === 'practice' && <span style={badgeStyle} title="Built-in tips, no AI">practice</span>}
        <button style={closeStyle} onClick={() => onOpenChange(false)} aria-label="Close the chat">✕</button>
      </div>

      <div ref={listRef} style={listStyle}>
        {messages.length === 0 && (
          <p style={hintStyle}>Stuck? Ask me anything about building your world, like "how do I make it bigger?"</p>
        )}
        {messages.map((m, i) => (
          <div key={i} style={m.from === 'you' ? youStyle : guideStyle}>{m.text}</div>
        ))}
        {busy && <div style={guideStyle}>…</div>}
      </div>

      {error && <p style={errorStyle}>{error}</p>}

      <form onSubmit={send} style={formStyle}>
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          // Keep W/A/S/D and E from also moving the player while typing.
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
          maxLength={200}
          placeholder="Type a question"
          aria-label="Your question"
          style={inputStyle}
        />
        <button type="submit" disabled={busy || !text.trim()} style={sendStyle}>Send</button>
      </form>
    </div>
  );
}

const BLUE = '#2563EB';

const openButtonStyle = {
  position: 'absolute',
  right: '20px',
  bottom: '20px',
  zIndex: 20,
  padding: '12px 18px',
  fontSize: '14px',
  fontWeight: 700,
  borderRadius: '999px',
  border: 'none',
  background: BLUE,
  color: '#FFF',
  boxShadow: '0 4px 14px rgba(0,0,0,0.2)',
  cursor: 'pointer',
  fontFamily: 'system-ui, sans-serif'
};

const panelStyle = {
  position: 'absolute',
  right: '20px',
  bottom: '20px',
  zIndex: 20,
  width: '320px',
  height: '380px',
  display: 'flex',
  flexDirection: 'column',
  background: 'rgba(255,255,255,0.98)',
  borderRadius: '12px',
  boxShadow: '0 4px 20px rgba(0,0,0,0.2)',
  fontFamily: 'system-ui, sans-serif',
  color: '#334155'
};

const headerStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '12px 14px',
  borderBottom: '1px solid #E2E8F0',
  fontWeight: 700,
  fontSize: '14px'
};

const badgeStyle = { fontSize: '11px', fontWeight: 600, padding: '2px 6px', borderRadius: '6px', background: '#FEF3C7', color: '#92400E' };
const closeStyle = { marginLeft: 'auto', border: 'none', background: 'none', fontSize: '14px', cursor: 'pointer', color: '#64748B' };
const listStyle = { flex: 1, overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' };
const hintStyle = { fontSize: '13px', color: '#64748B', margin: 0, lineHeight: 1.5 };
const bubble = { maxWidth: '85%', padding: '8px 10px', borderRadius: '10px', fontSize: '13px', lineHeight: 1.45, whiteSpace: 'pre-wrap' };
const youStyle = { ...bubble, alignSelf: 'flex-end', background: BLUE, color: '#FFF' };
const guideStyle = { ...bubble, alignSelf: 'flex-start', background: '#F1F5F9', color: '#334155' };
const errorStyle = { fontSize: '12px', color: '#B91C1C', margin: '0 14px 6px' };
const formStyle = { display: 'flex', gap: '6px', padding: '10px 12px', borderTop: '1px solid #E2E8F0' };
const inputStyle = { flex: 1, padding: '8px 10px', fontSize: '14px', borderRadius: '8px', border: '1px solid #CBD5E1' };
const sendStyle = { padding: '8px 12px', fontSize: '13px', fontWeight: 700, borderRadius: '8px', border: 'none', background: BLUE, color: '#FFF', cursor: 'pointer' };
