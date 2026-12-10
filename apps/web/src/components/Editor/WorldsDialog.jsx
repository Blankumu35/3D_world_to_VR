import React, { useEffect, useRef, useState } from 'react';
import { listWorlds, deleteWorld } from '../../services/worlds';

/**
 * WorldsDialog ("Open world"): every world saved on the world server, newest
 * first, with a picture, its name and when it was saved. Open one, delete
 * one, or open a .world.json file from the computer (App also adds that to
 * the list). App does the actual loading (onOpenWorld / onOpenFile).
 */
export function WorldsDialog({ currentWorldId, onOpenWorld, onOpenFile, onClose }) {
  const [worlds, setWorlds] = useState(null); // null = loading
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    listWorlds()
      .then((items) => !cancelled && setWorlds(items))
      .catch((err) => {
        if (cancelled) return;
        setError(err.message);
        setWorlds([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleOpen = async (world) => {
    setBusyId(world.id);
    try {
      await onOpenWorld(world);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (world) => {
    if (!window.confirm(`Delete "${world.title}"? This can't be undone.`)) return;
    try {
      await deleteWorld(world.id);
      setWorlds((list) => list.filter((w) => w.id !== world.id));
    } catch (err) {
      setError(err.message);
    }
  };

  const handleFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onOpenFile(file);
  };

  return (
    <div style={backdropStyle} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div style={cardStyle} role="dialog" aria-modal="true" aria-label="My worlds">
        <div style={headerStyle}>
          <h2 style={titleStyle}>My worlds</h2>
          <button style={closeStyle} onClick={onClose} aria-label="Close">✕</button>
        </div>

        {error && <p style={errorStyle}>{error}</p>}

        <div style={listStyle}>
          {worlds === null && <p style={mutedStyle}>Loading your worlds…</p>}
          {worlds?.length === 0 && !error && (
            <p style={mutedStyle}>No saved worlds yet. Build something, then press "Save world".</p>
          )}
          {worlds?.map((w) => (
            <div key={w.id} style={{ ...itemStyle, ...(w.id === currentWorldId ? currentItemStyle : null) }}>
              <button style={openAreaStyle} onClick={() => handleOpen(w)} disabled={!!busyId} title={`Open "${w.title}"`}>
                {w.thumbnail ? (
                  <img src={w.thumbnail} alt="" style={thumbStyle} />
                ) : (
                  <div style={{ ...thumbStyle, ...noThumbStyle }}>🌍</div>
                )}
                <span style={textColStyle}>
                  <span style={nameStyle}>
                    {w.title}
                    {w.id === currentWorldId && <span style={badgeStyle}>open now</span>}
                  </span>
                  <span style={metaStyle}>
                    Saved {formatWhen(w.updatedAt)} · {w.objectCount} {w.objectCount === 1 ? 'thing' : 'things'}
                    {w.source?.startsWith('published:') ? ` · from VR code ${w.source.slice(10)}` : ''}
                  </span>
                </span>
                <span style={openLabelStyle}>{busyId === w.id ? 'Opening…' : 'Open'}</span>
              </button>
              <button style={deleteStyle} onClick={() => handleDelete(w)} aria-label={`Delete ${w.title}`} title="Delete">
                🗑️
              </button>
            </div>
          ))}
        </div>

        <div style={footerStyle}>
          <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleFile} style={{ display: 'none' }} />
          <button style={secondaryButtonStyle} onClick={() => fileInputRef.current?.click()}>
            📁 Open a file…
          </button>
          <span style={hintStyle}>Opening a .world.json file also adds it to this list.</span>
        </div>
      </div>
    </div>
  );
}

function formatWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today, ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })}, ${time}`;
}

const backdropStyle = {
  position: 'absolute',
  inset: 0,
  background: 'rgba(10, 12, 20, 0.55)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 50,
  fontFamily: 'system-ui, sans-serif'
};
const cardStyle = {
  width: 'min(560px, calc(100vw - 40px))',
  maxHeight: 'calc(100vh - 80px)',
  display: 'flex',
  flexDirection: 'column',
  background: '#FFF',
  borderRadius: 14,
  boxShadow: '0 10px 40px rgba(0,0,0,0.3)',
  color: '#334155'
};
const headerStyle = { display: 'flex', alignItems: 'center', padding: '18px 20px 10px' };
const titleStyle = { fontSize: 20, fontWeight: 800, margin: 0 };
const closeStyle = { marginLeft: 'auto', border: 'none', background: 'none', fontSize: 16, cursor: 'pointer', color: '#64748B' };
const errorStyle = { margin: '0 20px 8px', fontSize: 13, color: '#B91C1C' };
const listStyle = { overflowY: 'auto', padding: '4px 20px 12px', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 80 };
const mutedStyle = { fontSize: 14, color: '#64748B', margin: '12px 0' };
const itemStyle = { display: 'flex', alignItems: 'stretch', gap: 6, border: '1px solid #E2E8F0', borderRadius: 10, background: '#F8FAFC' };
const currentItemStyle = { border: '1px solid #93C5FD', background: '#EFF6FF' };
const openAreaStyle = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: 8,
  border: 'none',
  background: 'none',
  textAlign: 'left',
  cursor: 'pointer',
  color: 'inherit',
  minWidth: 0
};
const thumbStyle = { width: 96, height: 60, objectFit: 'cover', borderRadius: 6, flexShrink: 0, background: '#CBD5E1' };
const noThumbStyle = { display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 };
const textColStyle = { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 };
const nameStyle = { fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const badgeStyle = { marginLeft: 8, fontSize: 11, fontWeight: 600, padding: '1px 6px', borderRadius: 6, background: '#DBEAFE', color: '#1D4ED8' };
const metaStyle = { fontSize: 12, color: '#64748B' };
const openLabelStyle = { fontSize: 13, fontWeight: 700, color: '#2563EB', padding: '0 6px', flexShrink: 0 };
const deleteStyle = { border: 'none', borderLeft: '1px solid #E2E8F0', background: 'none', padding: '0 12px', cursor: 'pointer', fontSize: 15 };
const footerStyle = { display: 'flex', alignItems: 'center', gap: 12, padding: '12px 20px 18px', borderTop: '1px solid #E2E8F0' };
const secondaryButtonStyle = {
  padding: '9px 14px',
  fontSize: 14,
  fontWeight: 700,
  borderRadius: 8,
  border: '1px solid #CBD5E1',
  background: '#F8FAFC',
  color: '#334155',
  cursor: 'pointer',
  flexShrink: 0
};
const hintStyle = { fontSize: 12, color: '#64748B' };
