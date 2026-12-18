import React from 'react';
import { TRIGGERS, ACTIONS, SOUNDS, SIGNALS, MAX_RULES } from '../../playcanvas/behaviours.js';
import { sectionStyle, sectionLabelStyle, hintStyle, chipStyle, TEXT, BORDER, SURFACE } from './panelStyles';

/**
 * BehavioursPanel
 * "What it does": a selected thing's "When ..., do ..." rules, each a sentence
 * built from two drop-downs (behaviours.js). `rules` come from the selection
 * (AppManager.getTransform); every change sends the whole list back through
 * onChange, and "Try it" runs one rule straight away (onTry).
 */
export function BehavioursPanel({ rules = [], onChange, onTry }) {
  const update = (i, patch) => onChange(rules.map((r, j) => (j === i ? withDefaults({ ...r, ...patch }) : r)));
  const remove = (i) => onChange(rules.filter((_, j) => j !== i));
  const add = () => onChange([...rules, { when: 'near', do: 'say', text: 'Hello!' }]);

  return (
    <div style={{ ...sectionStyle, display: 'flex', flexDirection: 'column', gap: '6px' }} data-testid="behaviours">
      <span style={sectionLabelStyle}>What it does</span>
      {rules.map((rule, i) => (
        <div key={i} style={ruleStyle} data-testid="behaviour-rule">
          <div style={lineStyle}>
            <span style={wordStyle}>When</span>
            <select
              value={rule.when}
              onChange={(e) => update(i, { when: e.target.value })}
              style={selectStyle}
              aria-label="When"
            >
              {TRIGGERS.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
          </div>
          {rule.when === 'signal' && (
            <SignalPicker value={rule.signal} onChange={(signal) => update(i, { signal })} label="Which signal it listens for" />
          )}
          {rule.when === 'every' && (
            <div style={lineStyle}>
              <span style={wordStyle}>every</span>
              <input
                type="number"
                min={1}
                max={60}
                value={rule.seconds ?? 3}
                onChange={(e) => update(i, { seconds: Number(e.target.value) || 1 })}
                style={{ ...inputStyle, width: 56 }}
                aria-label="Seconds"
              />
              <span style={wordStyle}>seconds</span>
            </div>
          )}
          <div style={lineStyle}>
            <span style={wordStyle}>it will</span>
            <select
              value={rule.do}
              onChange={(e) => update(i, { do: e.target.value })}
              style={selectStyle}
              aria-label="Do"
            >
              {ACTION_GROUPS.map((group) => (
                <optgroup key={group} label={group}>
                  {ACTIONS.filter((a) => a.group === group).map((a) => (
                    <option key={a.id} value={a.id}>{a.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          {rule.do === 'signal' && (
            <SignalPicker value={rule.signal} onChange={(signal) => update(i, { signal })} label="Which signal it sends" />
          )}
          {rule.do === 'sound' && (
            <div style={lineStyle}>
              <span style={wordStyle}>sound</span>
              <select
                value={rule.sound || 'chime'}
                onChange={(e) => update(i, { sound: e.target.value })}
                style={selectStyle}
                aria-label="Sound"
              >
                {SOUNDS.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            </div>
          )}
          {rule.do === 'say' && (
            <input
              type="text"
              maxLength={120}
              value={rule.text ?? ''}
              onChange={(e) => onChange(rules.map((r, j) => (j === i ? { ...r, text: e.target.value } : r)))}
              placeholder="What it says"
              style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }}
              aria-label="What it says"
            />
          )}
          <div style={{ ...lineStyle, justifyContent: 'flex-end' }}>
            <button style={smallChipStyle} onClick={() => onTry(rule)} title="See it happen now">
              ▶ Try it
            </button>
            <button style={smallChipStyle} onClick={() => remove(i)} aria-label="Remove this rule" title="Remove this rule">
              ✕
            </button>
          </div>
        </div>
      ))}
      {rules.length < MAX_RULES && (
        <button style={addStyle} onClick={add}>
          + Add a rule
        </button>
      )}
      <p style={hintStyle}>
        {rules.length
          ? 'Rules happen when you play as a character, and in VR. Stopping puts everything back.'
          : 'Make it do something: say hello when someone comes near, dance, be collected for a point, send a signal to something else…'}
      </p>
    </div>
  );
}

const ACTION_GROUPS = [...new Set(ACTIONS.map((a) => a.group))];

// Red, blue, green or yellow: things listening for a colour react when
// something sends it.
function SignalPicker({ value = 'red', onChange, label }) {
  return (
    <div style={lineStyle}>
      <span style={wordStyle}>signal</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={selectStyle} aria-label={label}>
        {SIGNALS.map((x) => (
          <option key={x.id} value={x.id}>{x.label}</option>
        ))}
      </select>
    </div>
  );
}

// Fills in what a rule needs after its "when" or "do" changes.
function withDefaults(rule) {
  const out = { when: rule.when, do: rule.do };
  if (rule.when === 'signal' || rule.do === 'signal') out.signal = rule.signal || 'red';
  if (rule.when === 'every') out.seconds = rule.seconds ?? 3;
  if (rule.do === 'sound') out.sound = rule.sound || 'chime';
  if (rule.do === 'say') out.text = rule.text ?? 'Hello!';
  return out;
}

const ruleStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  padding: '8px',
  borderRadius: '8px',
  background: SURFACE,
  border: `1px solid ${BORDER}`
};
const lineStyle = { display: 'flex', alignItems: 'center', gap: '6px' };
const wordStyle = { fontSize: '13px', color: TEXT, minWidth: 38 };
const selectStyle = { flex: 1, minWidth: 0, padding: '4px 6px', borderRadius: '6px', border: `1px solid ${BORDER}`, fontSize: '13px', background: '#fff' };
const inputStyle = { padding: '4px 6px', borderRadius: '6px', border: `1px solid ${BORDER}`, fontSize: '13px' };
const smallChipStyle = { ...chipStyle, flex: '0 0 auto', padding: '4px 12px' };
const addStyle = { ...chipStyle, flex: '0 0 auto', alignSelf: 'flex-start', borderStyle: 'dashed' };
