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
 * picture), and TRELLIS makes it in 3D; the new object
 * appears in the world when it's ready. All the AI work happens on the
 * server (server/route/generate.js); this panel starts a job, shows its
 * progress and hands the finished model to App via onCreated.
 *
 * @param {(creation: { assetId: string, name: string }) => Promise<void>} onCreated
 *   adds the model to the scene
 * @param {boolean} disabled - e.g. while a world is loading
 */
export function PromptPanel({ onCreated, disabled }) {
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

  return (
    <div style={panelStyle}>
      <p style={introStyle}>Describe something, or give a picture, and the computer makes it in 3D.</p>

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
          <MakingProgress job={job} />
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

// Sits in the left column's "Make" tab (see App's layout).
const panelStyle = { fontFamily: 'system-ui, sans-serif', color: TEXT };

const introStyle = { fontSize: '12px', color: MUTED, margin: '0 0 12px', lineHeight: 1.5 };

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

/**
 * While a model is being made: the steps it goes through (a picture first,
 * for words; then 3D; then finishing), which one it's on, how long it has
 * taken, and the server's own words for what's happening now. The 3D step
 * is most of the wait and the server can't say how far through it is, so
 * the bar moves on by itself there rather than sitting still.
 */
function MakingProgress({ job }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const steps = job.mode === 'image' ? ['Building it in 3D', 'Finishing'] : ['Drawing a picture', 'Building it in 3D', 'Finishing'];
  const p = job.progress || 0;
  const finishing = p >= 92 || /download|saving|model file|ready/i.test(job.stage || '');
  const step = finishing ? steps.length - 1 : p >= 20 || job.mode === 'image' ? steps.length - 2 : 0;
  const started = Date.parse(job.createdAt) || now;
  const secs = Math.max(0, Math.round((now - started) / 1000));
  const elapsed = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const building = steps[step] === 'Building it in 3D';
  return (
    <div style={{ marginTop: 12 }} aria-live="polite" data-testid="making-progress">
      <ol style={stepListStyle}>
        {steps.map((label, i) => (
          <li key={label} style={i === step ? stepNowStyle : i < step ? stepDoneStyle : stepLaterStyle}>
            <span style={stepMarkStyle} aria-hidden="true">{i < step ? '✓' : i === step ? '●' : '○'}</span>
            {label}
          </li>
        ))}
      </ol>
      <div style={barTrackStyle}>
        <div style={{ ...barFillStyle, width: `${Math.max(4, p)}%` }} />
        {building && <div style={barSweepStyle} />}
      </div>
      <div style={{ ...rowStyle, justifyContent: 'space-between', fontSize: 12, color: MUTED, marginTop: 4 }}>
        <span>{job.stage}…</span>
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{elapsed}</span>
      </div>
      {job.previewUrl && <img src={job.previewUrl} alt="The picture being turned into 3D" style={pictureStyle} />}
      <p style={hintStyle}>
        {building ? 'Building in 3D usually takes about a minute. ' : ''}You can keep building while you wait.
      </p>
      <style>{'@keyframes making-sweep { from { left: -30%; } to { left: 100%; } }'}</style>
    </div>
  );
}

const stepListStyle = { listStyle: 'none', margin: '0 0 8px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 };
const stepMarkStyle = { display: 'inline-block', width: 18 };
const stepNowStyle = { color: TEXT, fontWeight: 700 };
const stepDoneStyle = { color: '#16A34A' };
const stepLaterStyle = { color: MUTED };
const barSweepStyle = {
  position: 'absolute',
  top: 0,
  width: '30%',
  height: '100%',
  borderRadius: 999,
  background: 'rgba(255,255,255,0.45)',
  animation: 'making-sweep 1.6s ease-in-out infinite'
};

const barTrackStyle = {
  position: 'relative',
  overflow: 'hidden',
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