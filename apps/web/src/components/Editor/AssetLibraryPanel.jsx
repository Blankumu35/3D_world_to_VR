import React, { useState, useRef, useEffect } from 'react';
import { getLibraryFor } from '../../assets/AssetLibrary';
import { listLibrary, keepInLibrary, removeFromLibrary } from '../../services/library';
import { resolveAssetUrl } from '../../services/publish';

// The MIME type used on the drag event's DataTransfer so Canvas3D can tell
// a library-card drag apart from, say, a browser file drag.
export const ASSET_DRAG_MIME = 'application/x-vr-world-builder-asset';

// The card being dragged right now, if any. Browsers only let a drop read
// the drag's data, so Canvas3D reads this to show where it would land.
let draggingNow = null;
export const currentDrag = () => draggingNow;

/**
 * What App.handleAddAsset needs for a card. A kept item loads its `model`
 * (an uploaded file, or a built-in/generated model saved resized) and brings
 * its `preset` (size and turn) with it.
 */
function toPayload(item) {
  if (item.kept) {
    return {
      source: resolveAssetUrl(item.model),
      name: item.name,
      type: item.type,
      assetRef: { ...item.model },
      preset: item.preset || null
    };
  }
  return { id: item.id, source: item.url, name: item.name, type: item.type, interaction: item.interaction || null, vehicle: !!item.vehicle, preset: item.preset || null, living: !!item.living, powers: item.powers || null };
}

/** "https://x.org/models/red-bike.glb?v=2" -> "red-bike.glb" */
function nameFromUrl(url) {
  try {
    const last = new URL(url, window.location.href).pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : 'My model';
  } catch {
    return 'My model';
  }
}

/**
 * AssetLibraryPanel
 * Two tabs — Objects and Environments — each showing a grid of cards the
 * user can drag onto the canvas (Canvas3D reads ASSET_DRAG_MIME on drop) or
 * click to add at a default spot. Every tab also has an "upload your own"
 * section (local .glb/.gltf file or a URL) so custom environments and
 * objects both go through the same flow.
 *
 * "Keep in My things" (ticked by default) sends an uploaded .glb to the
 * server (services/library.js), which stores it and returns an id. The model
 * then shows up as a card under "My things" in the matching tab after every
 * reload, and worlds that use it can be saved, published and seen in VR
 * ({ source: 'upload', id }). Unticked, the model is only added to this
 * world for now, as before. Only .glb can be kept: a .gltf usually needs
 * its .bin and texture files next to it.
 *
 * Objects saved from the world ("Save to My things" in TransformPanel)
 * appear here too; App bumps `libraryVersion` after a save so the list
 * reloads.
 */
export function AssetLibraryPanel({ onAddAsset, isImporting, libraryVersion = 0 }) {
  const [activeTab, setActiveTab] = useState('objects'); // 'objects' | 'beings' | 'environments'
  const [urlInput, setUrlInput] = useState('');
  const [keep, setKeep] = useState(true);
  const [kept, setKept] = useState([]); // [{ id, name, type, url, ... }]
  const [libraryNote, setLibraryNote] = useState('');
  const [isKeeping, setIsKeeping] = useState(false);
  const fileInputRef = useRef(null);

  const busy = isImporting || isKeeping;
  const currentType = activeTab === 'environments' ? 'environment' : 'object';
  const builtIn = getLibraryFor(activeTab);
  // My things go with objects (or places); the Living tab is the built-in people and animals.
  const keptHere = activeTab === 'beings' ? [] : kept.filter((item) => item.type === currentType).map((item) => ({ ...item, kept: true }));

  // Load "My things" on start and after something is saved from the world.
  // If the server is off, the built-in cards still work; the note explains
  // why kept models are missing.
  useEffect(() => {
    let cancelled = false;
    listLibrary()
      .then((items) => {
        if (cancelled) return;
        setKept(items);
        setLibraryNote('');
      })
      .catch(() => !cancelled && setLibraryNote('Start the world server to see the models you kept.'));
    return () => {
      cancelled = true;
    };
  }, [libraryVersion]);

  const handleDragStart = (e, item) => {
    e.dataTransfer.effectAllowed = 'copy';
    const payload = toPayload(item);
    draggingNow = payload;
    e.dataTransfer.setData(ASSET_DRAG_MIME, JSON.stringify(payload));
    // Fallback plain-text payload so a drop handler that only reads text
    // still gets something useful.
    e.dataTransfer.setData('text/plain', item.url);
  };

  const handleCardClick = (item) => {
    if (busy) return;
    const payload = toPayload(item);
    if (!payload.source) {
      alert(`"${item.name}" can't be found any more. You can take it out of My things with the ✕.`);
      return;
    }
    onAddAsset(payload);
  };

  const handleRemoveKept = async (e, item) => {
    e.stopPropagation(); // don't also add it to the world
    if (!window.confirm(`Take "${item.name}" out of My things?\n\nWorlds that already use it will still work.`)) return;
    try {
      await removeFromLibrary(item.id);
      setKept((list) => list.filter((k) => k.id !== item.id));
    } catch (err) {
      alert(err.message);
    }
  };

  /**
   * Adds a model to the world and, when "Keep" is ticked, to My things.
   * If keeping fails, the model is still added (unsaved) and the user is told.
   */
  const addAndMaybeKeep = async ({ blob, source, name, canKeep }) => {
    if (!keep || !canKeep) {
      onAddAsset({ source, name, type: currentType });
      return;
    }
    setIsKeeping(true);
    try {
      const item = await keepInLibrary(blob, { name, type: currentType });
      setKept((list) => [item, ...list]);
      setLibraryNote('');
      onAddAsset(toPayload({ ...item, kept: true }));
    } catch (err) {
      alert(`${err.message}\n\nIt was added to your world, but it won't be saved.`);
      onAddAsset({ source, name, type: currentType });
    } finally {
      setIsKeeping(false);
    }
  };

  // ---- Upload-your-own (local file or URL), tagged with the active tab's type ----

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so picking the same file again still fires
    if (!file) return;

    const lower = file.name.toLowerCase();
    const isGlb = lower.endsWith('.glb');
    if (!isGlb && !lower.endsWith('.gltf')) {
      alert('Please select a valid .glb or .gltf 3D model file.');
      return;
    }
    if (keep && !isGlb) {
      alert('Only .glb files can be kept in My things. This .gltf will be added to your world, but it won\'t be saved.');
    }

    await addAndMaybeKeep({ blob: file, source: file, name: file.name, canKeep: isGlb });
  };

  const handleUrlSubmit = async (e) => {
    e.preventDefault();
    const url = urlInput.trim();
    if (!url || busy) return;
    setUrlInput('');

    const name = nameFromUrl(url);
    if (!keep) {
      onAddAsset({ source: url, name: `model_${Date.now()}`, type: currentType });
      return;
    }

    // To keep it, the browser downloads the file and sends it to our server.
    // Some sites don't allow that (CORS); then it's only added, not kept.
    let blob = null;
    setIsKeeping(true);
    try {
      const res = await fetch(url);
      if (res.ok) blob = await res.blob();
    } catch {
      // blocked by the other site, or offline
    } finally {
      setIsKeeping(false);
    }
    if (!blob) {
      alert('That website would not let the model be kept. It will be added to your world, but it won\'t be saved.');
    }
    await addAndMaybeKeep({ blob, source: url, name, canKeep: !!blob });
  };

  const renderCard = (item) => (
    <div
      key={item.kept ? `kept-${item.id}` : item.id}
      draggable={!busy}
      onDragStart={(e) => handleDragStart(e, item)}
      onDragEnd={() => (draggingNow = null)}
      onClick={() => handleCardClick(item)}
      style={item.kept ? keptCardStyle : cardStyle}
      title={`Drag onto the scene, or click to add "${item.name}"`}
    >
      {item.kept && (
        <button
          type="button"
          onClick={(e) => handleRemoveKept(e, item)}
          style={removeButtonStyle}
          aria-label={`Take ${item.name} out of My things`}
          title="Take out of My things"
        >
          ✕
        </button>
      )}
      <span style={cardIconStyle}>{item.kept ? keptIcon(item) : item.icon}</span>
      <span style={cardLabelStyle}>{item.name}</span>
    </div>
  );

  return (
    <div style={panelStyle}>
      {/* ---- Tabs ---- */}
      <div style={tabRowStyle}>
        <button
          style={activeTab === 'objects' ? tabButtonActiveStyle : tabButtonStyle}
          onClick={() => setActiveTab('objects')}
        >
          📦 Objects
        </button>
        <button
          style={activeTab === 'beings' ? tabButtonActiveStyle : tabButtonStyle}
          onClick={() => setActiveTab('beings')}
          title="People and animals"
        >
          🐾 Living
        </button>
        <button
          style={activeTab === 'environments' ? tabButtonActiveStyle : tabButtonStyle}
          onClick={() => setActiveTab('environments')}
        >
          🌍 Places
        </button>
      </div>

      <p style={hintStyle}>Drag a card onto the scene, or click to add it.</p>

      {/* ---- The cards scroll in their own box, so a long My things list
           doesn't push the upload form down out of sight ---- */}
      <div style={cardScrollStyle} data-testid="library-cards">
        {/* ---- Built-in cards ---- */}
        <div style={gridStyle}>{builtIn.map(renderCard)}</div>

        {/* ---- My things: models the user kept ---- */}
        {(keptHere.length > 0 || libraryNote) && (
          <div style={keptSectionStyle}>
            <p style={sectionLabelStyle}>⭐ My things</p>
            {libraryNote && <p style={hintStyle}>{libraryNote}</p>}
            {keptHere.length > 0 && <div style={gridStyle}>{keptHere.map(renderCard)}</div>}
          </div>
        )}
      </div>

      {/* ---- Upload your own ---- */}
      <div style={uploadSectionStyle}>
        <p style={uploadLabelStyle}>
          Upload your own {currentType === 'environment' ? 'environment' : 'object'}
        </p>

        <label style={keepLabelStyle}>
          <input
            type="checkbox"
            checked={keep}
            onChange={(e) => setKeep(e.target.checked)}
            disabled={busy}
            style={{ margin: 0 }}
          />
          <span>
            ⭐ Keep in My things
            <span style={keepHintStyle}> so you can use it again</span>
          </span>
        </label>

        <input
          type="file"
          ref={fileInputRef}
          accept=".glb,.gltf"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          style={uploadButtonStyle}
        >
          {isKeeping ? '⏳ Keeping it…' : '📁 Upload Local .GLB File'}
        </button>

        <div style={orDividerStyle}>— OR —</div>

        <form onSubmit={handleUrlSubmit} style={{ display: 'flex', gap: '6px' }}>
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Paste model URL (.glb)"
            disabled={busy}
            style={urlInputStyle}
          />
          <button type="submit" disabled={busy} style={submitButtonStyle}>
            Load
          </button>
        </form>
      </div>
    </div>
  );
}

// Sits in the left column's "Add" tab (see App's layout).
const panelStyle = { fontFamily: 'system-ui, sans-serif' };

// Objects / Places: a small two-way switch.
const tabRowStyle = { display: 'flex', padding: '3px', marginBottom: '10px', background: '#F1F5F9', borderRadius: '8px' };

const tabButtonBase = {
  flex: 1,
  padding: '6px',
  fontSize: '12px',
  fontWeight: 600,
  borderRadius: '6px',
  border: 'none',
  cursor: 'pointer',
};

const tabButtonStyle = { ...tabButtonBase, background: 'transparent', color: '#64748B' };
const tabButtonActiveStyle = { ...tabButtonBase, background: '#FFF', color: '#0F172A', boxShadow: '0 1px 2px rgba(0,0,0,0.12)' };

const hintStyle = { fontSize: '11px', color: '#888', margin: '0 0 10px' };

const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, 1fr)',
  gap: '8px',
  marginBottom: '14px',
};

// About three rows of cards; more scroll inside the box.
const cardScrollStyle = {
  maxHeight: '250px',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  margin: '0 -6px 12px 0',
  paddingRight: '6px'
};

const cardStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  padding: '10px 4px',
  borderRadius: '8px',
  border: '1px solid #E2E8F0',
  background: '#F8FAFC',
  cursor: 'grab',
  userSelect: 'none',
};

const cardIconStyle = { fontSize: '22px' };
const cardLabelStyle = { fontSize: '10px', fontWeight: 600, color: '#334155', textAlign: 'center' };

const uploadSectionStyle = {
  borderTop: '1px solid #E2E8F0',
  paddingTop: '12px',
};

const uploadLabelStyle = { fontSize: '11px', fontWeight: 600, color: '#666', margin: '0 0 8px' };

const uploadButtonStyle = {
  width: '100%',
  padding: '9px 12px',
  fontSize: '13px',
  fontWeight: '600',
  borderRadius: '8px',
  backgroundColor: '#2563EB',
  color: '#FFF',
  border: 'none',
  cursor: 'pointer',
};

const orDividerStyle = { margin: '8px 0', fontSize: '11px', color: '#666', textAlign: 'center' };

const urlInputStyle = {
  flex: 1,
  minWidth: 0,
  padding: '8px 10px',
  fontSize: '13px',
  borderRadius: '6px',
  border: '1px solid #CCC',
};

const submitButtonStyle = {
  padding: '8px 12px',
  fontSize: '13px',
  fontWeight: 'bold',
  borderRadius: '6px',
  backgroundColor: '#10B981',
  color: '#FFF',
  border: 'none',
  cursor: 'pointer',
};

/** ✨ for a saved AI model, 🗺️ for a place, ⭐ for everything else. */
function keptIcon(item) {
  if (item.type === 'environment') return '🗺️';
  return item.model?.source === 'generated' ? '✨' : '⭐';
}

const keptSectionStyle = { marginBottom: '6px' };

const sectionLabelStyle = { fontSize: '11px', fontWeight: 700, color: '#92400E', margin: '0 0 8px' };

const keptCardStyle = {
  ...cardStyle,
  position: 'relative',
  border: '1px solid #FCD34D',
  background: '#FFFBEB',
};

const removeButtonStyle = {
  position: 'absolute',
  top: '2px',
  right: '2px',
  width: '18px',
  height: '18px',
  padding: 0,
  lineHeight: '16px',
  fontSize: '10px',
  borderRadius: '50%',
  border: '1px solid #E2E8F0',
  background: '#FFF',
  color: '#64748B',
  cursor: 'pointer',
};

const keepLabelStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  fontSize: '12px',
  fontWeight: 600,
  color: '#334155',
  margin: '0 0 10px',
  cursor: 'pointer',
};

const keepHintStyle = { fontWeight: 400, color: '#888' };
