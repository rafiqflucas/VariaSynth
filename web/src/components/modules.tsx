import type { ReactNode } from 'react';
import type { TuningSettings } from '../api/types';
import { DEFAULT_SETTINGS, PARAMS, changedParams, moduleChanged, type ModuleSpec, type ScalarKey } from '../audio/settings';
import { Fader, Knob, Stepper } from './controls';
import { ChevronIcon, PowerIcon, ResetIcon } from './Icons';

interface ModulePanelProps {
  module: ModuleSpec;
  settings: TuningSettings;
  enabled: boolean;
  /** `solo` is true when the power button was Alt-clicked: switch every other section off instead. */
  onToggle: (solo: boolean) => void;
  onReset: () => void;
  collapsed: boolean;
  onCollapse: () => void;
  /** Secondary controls, shown when the section's "More" is open. */
  more?: ReactNode;
  moreLabel?: string;
  expanded?: boolean;
  onExpand?: () => void;
  children: ReactNode;
}

/**
 * One section of the studio (Melody, Texture, Space…). The power button auditions the voice without
 * the section, without losing its settings; reset returns the section to neutral. Click the title to
 * fold the section away; a folded section lists what it changes. Rarely needed controls sit behind "More".
 */
export function ModulePanel({ module, settings, enabled, onToggle, onReset, collapsed, onCollapse, more, moreLabel = 'More', expanded, onExpand, children }: ModulePanelProps) {
  const changed = moduleChanged(settings, module);
  const summary = collapsed ? changedParams(settings).filter((c) => c.module === module.id) : [];
  return (
    <section
      id={`module-${module.id}`}
      className={`panel module module-${module.id}${enabled ? '' : ' is-off'}${changed ? ' is-changed' : ''}${collapsed ? ' is-collapsed' : ''}`}
      aria-label={module.title}
    >
      <header className="module-header">
        <button className="module-title" onClick={onCollapse} aria-expanded={!collapsed} title={collapsed ? 'Show this section' : 'Fold this section away'}>
          <h3>
            <ChevronIcon size={14} className="module-chevron" />
            {module.title}
            {changed && <span className="module-dot" title="This section changes the voice" />}
          </h3>
          <p className="panel-subtitle">
            {!enabled
              ? 'Switched off: you are hearing the voice without this section.'
              : collapsed && summary.length > 0
                ? summary.map((c) => `${c.label} ${c.text}`).join(' · ')
                : module.subtitle}
          </p>
        </button>
        <button className="icon-btn icon-btn-sm" onClick={onReset} disabled={!changed} aria-label={`Reset ${module.title}`} title="Reset this section">
          <ResetIcon size={15} />
        </button>
        <button
          className={`icon-btn icon-btn-sm module-power${enabled ? ' is-on' : ''}`}
          onClick={(e) => onToggle(e.altKey)}
          aria-pressed={enabled}
          aria-label={`${module.title} on/off`}
          title={enabled ? 'Switch this section off to hear the difference (Alt-click: hear only this section)' : 'Switch this section back on'}
        >
          <PowerIcon size={15} />
        </button>
      </header>
      {!collapsed && (
        <>
          <div className="module-body">{children}</div>
          {more && (
            <>
              <button className="module-more" onClick={onExpand} aria-expanded={!!expanded}>
                <ChevronIcon size={13} className="module-chevron" />
                {expanded ? 'Less' : moreLabel}
              </button>
              {expanded && <div className="module-body module-extra">{more}</div>}
            </>
          )}
        </>
      )}
    </section>
  );
}

export interface ParamBinding {
  settings: TuningSettings;
  set: (patch: Partial<TuningSettings>) => void;
}

/** True when a dependent control has nothing to act on (its amount is still at zero). */
function isIdle(k: ScalarKey, settings: TuningSettings): boolean {
  const needs = PARAMS[k].needs;
  return needs !== undefined && settings[needs] === DEFAULT_SETTINGS[needs];
}

function common(k: ScalarKey, { settings, set }: ParamBinding) {
  const p = PARAMS[k];
  return {
    label: p.label,
    hint: p.hint,
    value: settings[k],
    min: p.min,
    max: p.max,
    step: p.step,
    snap: p.snap,
    scale: p.scale,
    editScale: p.editScale,
    bipolar: p.bipolar,
    defaultValue: DEFAULT_SETTINGS[k],
    format: p.format,
    idle: isIdle(k, settings),
    onChange: (v: number) => set({ [k]: v }),
  };
}

export function ParamFader({ k, bind, height }: { k: ScalarKey; bind: ParamBinding; height?: number }) {
  return <Fader {...common(k, bind)} height={height} />;
}

export function ParamKnob({ k, bind, size }: { k: ScalarKey; bind: ParamBinding; size?: number }) {
  return <Knob {...common(k, bind)} size={size} />;
}

export function ParamStepper({ k, bind, width }: { k: ScalarKey; bind: ParamBinding; width?: number }) {
  const p = PARAMS[k];
  return <Stepper label={p.label} hint={p.hint} value={bind.settings[k]} options={p.options ?? []} onChange={(v) => bind.set({ [k]: v })} width={width} idle={isIdle(k, bind.settings)} />;
}

/** A labelled row of controls inside a module. */
export function ControlGroup({ label, children, className = '' }: { label?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`control-group ${className}`}>
      {label && <div className="control-group-label">{label}</div>}
      <div className="control-group-items">{children}</div>
    </div>
  );
}
