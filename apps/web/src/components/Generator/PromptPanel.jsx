import React, { useEffect, useRef, useState } from 'react';
import {
  fetchProviders,
  startGeneration,
  waitForJob,
  imageFileToDataUrl,
  readCreations,
  rememberCreation
} from '../../services/generate';
import {
  sectionStyle,
  sectionLabelStyle,
  hintStyle,
  rowStyle,
  chipStyle,
  chipActiveStyle,
  BLUE,
  BORDER,
  SURFACE,
  TEXT,
  MUTED
} from '../Editor/panelStyles';

const EXAMPLES = ['a purple dragon', 'a treehouse', 'a red rocket'];

/**
 * PromptPanel
 * "Make something new": the child types what they want (or picks a
 * picture), chooses a maker (Tripo or TRELLIS), and the new object
 * appears in the world when it's ready. All the AI work happens on the
 * server (server/route/generate.js); this panel starts a job, shows its
 * progress and hands the finished model to App via onCreated.
 *
 * @param {(creation: { assetId: string, name: string }) => Promise<void>} onCreated
 *   adds the model to the scene
 * @param {boolean} disabled - e.g. while a world is loading
 */
export function PromptPanel({ onCreated, disabled }) {
  const [open, setOpen] = useState(true);
  const [mode, setMode] = useState('text'); // 'text' | 'image'
  const [prompt, setPrompt] = useState('');
  const [picture, setPicture] = useState(null); // data: URL
  const [providers, setProviders] = useState([]);
  const [providerId, setProviderId] = useState(null);
  const [remaining, setRemaining] = useState(null);
  const [job, setJob] = useState(null); // the job being made, from the server
  const [error, setError] = useState('');
  const [creations, setCreations] = useState(readCreations);
  const fileRef = useRef(null);

  const busy = !!job && job.status !== 'done' && job.status !== 'failed';

  const loadProviders = () =>
    fetchProviders()
      .then((result) => {
        if (!result) throw new Error('The server returned no provider data.');

        const { providers: list, limits } = result;
        setProviders(list);
        setRemaining(limits.remaining);
        setProviderId((current) => {
          if (current && list.some((p) => p.id === current && p.available)) return current;
          return list.find((p) => p.available)?.id ?? null;
        });
        setError('');
      })
      .catch((err) => setError(err.message));

  useEffect(() => {
    loadProviders();
  }, []);

  const provider = providers.find((p) => p.id === providerId);
  const canMake =
    !busy &&
    !disabled &&
    provider?.available &&
    remaining !== 0 &&
    (mode === 'text' ? prompt.trim().length >= 2 : !!picture);

  const handlePicture = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setPicture(await imageFileToDataUrl(file));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleMake = async (e) => {
    e.preventDefault();
    if (!canMake) return;
    setError('');
    try {
      const started = await startGeneration({
        provider: providerId,
        mode,
        prompt: prompt.trim() || undefined,
        image: mode === 'image' ? picture : undefined
      });
      setRemaining(started.limits?.remaining ?? null);
      setJob(started.job);

      const finished = await waitForJob(started.job.id, setJob);
      if (finished.status === 'failed') {
        setError(finished.error || 'That didn\u2019t work. Please try again.');
        loadProviders(); // a failed job gives the turn back
        return;
      }
      const creation = { assetId: finished.assetId, name: finished.name, previewUrl: finished.previewUrl };
      const addedToScene = await onCreated(creation);
      if (addedToScene === false) throw new Error('The model was created but could not be added to the scene.');
      setCreations(rememberCreation(creation));
      setPrompt('');
      setPicture(null);
    } catch (err) {
      setError(err.message);
      setJob(null);
    }
  };

  if (!open) {
    return (
      <button style={collapsedStyle} onClick={() => setOpen(true)}>
        ✨ Make something new
      </button>
    );
  }

  return (
    <div style={panelStyle}>
      <div style={{ ...rowStyle, justifyContent: 'space-between', marginBottom: 10 }}>
        <span style={titleStyle}>✨ Make something new</span>
        <button style={iconButtonStyle} onClick={() => setOpen(false)} aria-label="Hide">
          –
        </button>
      </div>

      <form onSubmit={handleMake}>
        {/* ---- Words or a picture ---- */}
        <div style={rowStyle}>
          <button type="button" style={mode === 'text' ? chipActiveStyle : chipStyle} onClick={() => setMode('text')} disabled={busy}>
            ✏️ Words
          </button>
          <button type="button" style={mode === 'image' ? chipActiveStyle : chipStyle} onClick={() => setMode('image')} disabled={busy}>
            🖼️ Picture
          </button>
        </div>

        {mode === 'text' ? (
          <>
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What should I make?"
              maxLength={200}
              disabled={busy}
              aria-label="What should I make?"
              style={inputStyle}
            />
            {!prompt && !busy && (
              <div style={{ ...rowStyle, flexWrap: 'wrap', marginTop: 6 }}>
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" style={exampleStyle} onClick={() => setPrompt(ex)}>
                    {ex}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div style={{ marginTop: 8 }}>
            <button type="button" style={{ ...chipStyle, width: '100%' }} onClick={() => fileRef.current?.click()} disabled={busy}>
              {picture ? 'Choose a different picture…' : 'Choose a picture…'}
            </button>
            {picture && <img src={picture} alt="Your picture" style={pictureStyle} />}
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What is it? (optional)"
              maxLength={60}
              disabled={busy}
              aria-label="Name for the object"
              style={inputStyle}
            />
            <p style={hintStyle}>Works best with one thing on a plain background.</p>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePicture} style={{ display: 'none' }} />
          </div>
        )}

        {/* ---- Which maker ---- */}
        {providers.length > 0 && (
          <div style={{ ...sectionStyle, marginTop: 10, paddingBottom: 0 }}>
            <span style={sectionLabelStyle}>Maker</span>
            <div style={rowStyle}>
              {providers
                .filter((p) => p.available || p.id !== 'practice')
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    style={p.id === providerId ? chipActiveStyle : { ...chipStyle, opacity: p.available ? 1 : 0.45 }}
                    onClick={() => p.available && setProviderId(p.id)}
                    disabled={busy || !p.available}
                    title={p.available ? p.description : p.reason}
                  >
                    {p.label}
                  </button>
                ))}
            </div>
            {provider && <p style={hintStyle}>{provider.description}</p>}
            {!provider && <p style={hintStyle}>No maker is set up yet. Add a key to the server's .env file.</p>}
          </div>
        )}

        {/* ---- Go / progress ---- */}
        {busy ? (
          <div style={{ marginTop: 12 }} aria-live="polite">
            <div style={{ ...rowStyle, justifyContent: 'space-between', fontSize: 13, color: TEXT }}>
              <span>{job.stage}…</span>
              <span style={{ color: MUTED }}>{job.progress}%</span>
            </div>
            <div style={barTrackStyle}>
              <div style={{ ...barFillStyle, width: `${Math.max(4, job.progress)}%` }} />
            </div>
            {job.previewUrl && <img src={job.previewUrl} alt="The picture being turned into 3D" style={pictureStyle} />}
            <p style={hintStyle}>This can take a minute. You can keep building while you wait.</p>
          </div>
        ) : (
          <button type="submit" style={{ ...makeButtonStyle, opacity: canMake ? 1 : 0.5 }} disabled={!canMake}>
            Make it!
          </button>
        )}

        {remaining !== null && !busy && (
          <p style={{ ...hintStyle, textAlign: 'center' }}>
            {remaining === 0 ? 'No more turns this session.' : `${remaining} ${remaining === 1 ? 'turn' : 'turns'} left`}
          </p>
        )}
        {error && (
          <p style={errorStyle} role="alert">
            {error}
          </p>
        )}
      </form>

      {/* ---- Things made this session: click to add another copy ---- */}
      {creations.length > 0 && (
        <div style={{ ...sectionStyle, marginTop: 10, paddingBottom: 0 }}>
          <span style={sectionLabelStyle}>You made</span>
          <div style={creationsGridStyle}>
            {creations.map((c) => (
              <button
                key={c.assetId}
                type="button"
                style={creationStyle}
                title={`Add another ${c.name}`}
                onClick={() => onCreated(c)}
                disabled={disabled}
              >
                {c.previewUrl ? <img src={c.previewUrl} alt="" style={thumbStyle} /> : <span style={{ fontSize: 22 }}>📦</span>}
                <span style={creationNameStyle}>{c.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Styles (same card look as AssetLibraryPanel, bottom-left) ----

const panelStyle = {
  position: 'absolute',
  left: '20px',
  bottom: '20px',
  width: '260px',
  maxHeight: 'calc(100vh - 420px)',
  minHeight: 0,
  overflowY: 'auto',
  background: 'rgba(255, 255, 255, 0.96)',
  padding: '14px 16px',
  borderRadius: '12px',
  boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
  zIndex: 10,
  fontFamily: 'system-ui, sans-serif',
  color: TEXT
};

const collapsedStyle = {
  position: 'absolute',
  left: '20px',
  bottom: '20px',
  padding: '12px 16px',
  fontSize: '14px',
  fontWeight: 700,
  borderRadius: '12px',
  border: 'none',
  background: BLUE,
  color: '#fff',
  boxShadow: '0 4px 20px rgba(0,0,0,0.2)',
  cursor: 'pointer',
  zIndex: 10,
  fontFamily: 'system-ui, sans-serif'
};

const titleStyle = { fontSize: '15px', fontWeight: 800 };

const iconButtonStyle = {
  width: 28,
  height: 28,
  borderRadius: 6,
  border: `1px solid ${BORDER}`,
  background: SURFACE,
  color: TEXT,
  cursor: 'pointer',
  fontSize: 16,
  lineHeight: 1
};

const inputStyle = {
  width: '100%',
  boxSizing: 'border-box',
  marginTop: '8px',
  padding: '10px 12px',
  fontSize: '15px',
  borderRadius: '8px',
  border: `2px solid ${BORDER}`,
  color: TEXT
};

const exampleStyle = {
  padding: '4px 8px',
  fontSize: '12px',
  borderRadius: '999px',
  border: `1px dashed ${BORDER}`,
  background: '#fff',
  color: MUTED,
  cursor: 'pointer'
};

const pictureStyle = {
  display: 'block',
  width: '100%',
  maxHeight: '140px',
  objectFit: 'contain',
  marginTop: '8px',
  borderRadius: '8px',
  background: SURFACE,
  border: `1px solid ${BORDER}`
};

const makeButtonStyle = {
  width: '100%',
  minHeight: '46px',
  marginTop: '12px',
  fontSize: '17px',
  fontWeight: 800,
  borderRadius: '10px',
  border: 'none',
  background: '#7C3AED',
  color: '#fff',
  cursor: 'pointer'
};

const barTrackStyle = {
  height: 10,
  marginTop: 6,
  borderRadius: 999,
  background: '#E2E8F0',
  overflow: 'hidden'
};

const barFillStyle = {
  height: '100%',
  borderRadius: 999,
  background: 'linear-gradient(90deg, #7C3AED, #2563EB)',
  transition: 'width 0.6s ease'
};

const errorStyle = { fontSize: '13px', color: '#B91C1C', margin: '8px 0 0', lineHeight: 1.4 };

const creationsGridStyle = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 };

const creationStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 4,
  padding: 4,
  borderRadius: 8,
  border: `1px solid ${BORDER}`,
  background: '#fff',
  cursor: 'pointer',
  minWidth: 0
};

const thumbStyle = { width: '100%', height: 48, objectFit: 'contain' };

const creationNameStyle = {
  fontSize: 11,
  color: TEXT,
  width: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
};

export default PromptPanel;