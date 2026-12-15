import React from 'react';
import { BLUE, BORDER, SURFACE, TEXT } from './panelStyles';

/**
 * SidePanel
 * The right-hand card holding the World, Object and Player controls as
 * tabs, so only one set shows at a time and nothing can overlap. Styled to
 * match AssetLibraryPanel on the left. The body scrolls inside the card if
 * a tab is taller than the window.
 *
 * tabs: [{ id, label, content, dot? }] — `dot` shows a small marker on the
 * tab (used to hint that an object is selected while another tab is open).
 */
export function SidePanel({ tabs, activeTab, onTabChange, collapsed = false, onCollapsedChange, side = 'right' }) {
  const current = tabs.find((t) => t.id === activeTab) || tabs[0];
  // Points towards the edge it folds into ("hide") or away from it ("show").
  const hideArrow = side === 'left' ? '«' : '»';
  const showArrow = side === 'left' ? '»' : '«';

  // Folded away: a thin strip with one button per tab, to open it again.
  if (collapsed) {
    return (
      <div style={railStyle}>
        <button style={railButtonStyle} onClick={() => onCollapsedChange?.(false)} title="Show this panel" aria-label="Show this panel">
          {showArrow}
        </button>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            style={{ ...railButtonStyle, ...(tab.id === current.id ? railButtonActiveStyle : null) }}
            title={tab.label}
            aria-label={tab.label}
            data-tour={`tab-${tab.id}`}
            onClick={() => {
              onTabChange(tab.id);
              onCollapsedChange?.(false);
            }}
          >
            <span style={{ position: 'relative' }}>
              {iconOf(tab.label)}
              {tab.dot && <span style={{ ...dotStyle, top: '-4px', right: '-8px' }} aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div style={panelStyle}>
      <div style={tabRowStyle} role="tablist">
        {side === 'left' ? null : collapseButton(onCollapsedChange, hideArrow)}
        {tabs.map((tab) => {
          const active = tab.id === current.id;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={active}
              data-tour={`tab-${tab.id}`}
              style={active ? tabButtonActiveStyle : tabButtonStyle}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
              {tab.dot && !active && <span style={dotStyle} aria-hidden="true" />}
            </button>
          );
        })}
        {side === 'left' ? collapseButton(onCollapsedChange, hideArrow) : null}
      </div>
      <div style={bodyStyle} role="tabpanel">
        {current.content}
      </div>
    </div>
  );
}

function collapseButton(onCollapsedChange, arrow) {
  if (!onCollapsedChange) return null;
  return (
    <button style={collapseStyle} onClick={() => onCollapsedChange(true)} title="Hide this panel" aria-label="Hide this panel">
      {arrow}
    </button>
  );
}

/** The emoji at the start of a tab label ("🌍 World" → "🌍"). */
function iconOf(label) {
  return label.split(' ')[0];
}

const panelStyle = {
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  background: '#FFF',
  fontFamily: 'system-ui, sans-serif',
  color: TEXT
};

const tabRowStyle = { display: 'flex', gap: '6px', padding: '12px 14px', borderBottom: `1px solid ${BORDER}`, flexShrink: 0 };

const tabButtonBase = {
  position: 'relative',
  flex: 1,
  padding: '8px 6px',
  fontSize: '13px',
  fontWeight: 600,
  borderRadius: '8px',
  cursor: 'pointer'
};
const tabButtonStyle = { ...tabButtonBase, background: SURFACE, color: TEXT, border: `1px solid ${BORDER}` };
const tabButtonActiveStyle = { ...tabButtonBase, background: BLUE, color: '#FFF', border: `1px solid ${BLUE}` };

const dotStyle = {
  position: 'absolute',
  top: '5px',
  right: '6px',
  width: '7px',
  height: '7px',
  borderRadius: '50%',
  background: BLUE
};

const bodyStyle = { padding: '14px 16px 20px', overflowY: 'auto', flex: 1, minHeight: 0 };

const collapseStyle = {
  flex: '0 0 auto',
  width: '30px',
  border: `1px solid ${BORDER}`,
  borderRadius: '8px',
  background: '#FFF',
  color: TEXT,
  fontSize: '15px',
  cursor: 'pointer'
};

const railStyle = {
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '8px',
  padding: '12px 0',
  background: '#FFF',
  fontFamily: 'system-ui, sans-serif'
};

const railButtonStyle = {
  width: '36px',
  height: '36px',
  borderRadius: '8px',
  border: `1px solid ${BORDER}`,
  background: SURFACE,
  color: TEXT,
  fontSize: '17px',
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center'
};

const railButtonActiveStyle = { border: `1px solid ${BLUE}`, background: '#EFF6FF' };
