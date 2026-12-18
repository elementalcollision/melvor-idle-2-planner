// Small pieces shared by the progress views: requirement lists, progress bars,
// item sources and the "needs game data / needs a save" setup panels.

import { Check, CircleHelp, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RankedSource } from '../gamedata/item-sources';
import type { CheckStatus, RequirementCheck, RequirementGroup } from '../gamedata/requirements';

export const statusIcon: Record<CheckStatus, typeof Check> = { met: Check, unmet: X, unknown: CircleHelp };
export const statusText: Record<CheckStatus, string> = { met: 'Met', unmet: 'Not yet', unknown: 'Cannot tell from the save' };

export function CheckLine({ check }: { check: RequirementCheck }) {
  const Icon = statusIcon[check.status];
  return <span className={`unlock-option ${check.status}`}>
    <Icon size={12} aria-label={statusText[check.status]} />
    {check.label}
    {check.note && <small> — {check.note}</small>}
  </span>;
}

export function RequirementList({ groups, hideMet = false }: { groups: RequirementGroup[]; hideMet?: boolean }) {
  const shown = hideMet ? groups.filter((group) => group.status !== 'met') : groups;
  if (shown.length === 0) return null;
  return <ul className="unlock-requirements">
    {shown.map((group, index) => <li key={index} className={`unlock-check ${group.status}`}>
      {group.options.map((option, optionIndex) => <span key={optionIndex}>
        {optionIndex > 0 && <em className="adv-or">or </em>}
        <CheckLine check={option} />
      </span>)}
    </li>)}
  </ul>;
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label?: string }) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return <span className="adv-progress" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)} aria-label={label}>
    <span className="adv-progress-fill" style={{ width: `${share * 100}%` }} />
  </span>;
}

export function formatChance(chance: number | null): string {
  if (chance === null) return '';
  if (chance >= 1) return 'always';
  if (chance >= 0.01) return `${Number((chance * 100).toPrecision(3))}%`;
  return `1 in ${Math.round(1 / chance).toLocaleString()}`;
}

export const kindLabel: Record<RankedSource['kind'], string> = {
  gather: 'Gather', make: 'Make', combat: 'Drop', dungeon: 'Dungeon', thieving: 'Thieving', chest: 'Chest',
  shop: 'Shop', quest: 'Quest', upgrade: 'Upgrade', other: 'Other',
};

export function SourceList({ sources, limit = 5, onOpenItem }: { sources: RankedSource[]; limit?: number; onOpenItem?: (id: string) => void }) {
  if (sources.length === 0) return <p className="unlock-empty">The game data lists no way to get this.</p>;
  return <ul className="adv-sources">
    {sources.slice(0, limit).map((source) => {
      const Icon = statusIcon[source.access.status];
      const blockers = source.access.groups.filter((group) => group.status !== 'met').flatMap((group) => group.options.slice(0, 1));
      return <li key={`${source.type}:${source.id}:${source.detail ?? ''}`} className={source.access.status}>
        <span className="adv-source-kind">{kindLabel[source.kind]}</span>
        <span className="adv-source-main">
          {source.kind === 'chest' && onOpenItem
            ? <button type="button" className="inline-button" onClick={() => onOpenItem(source.id)}>{source.name}</button>
            : <strong>{source.name}</strong>}
          {source.skill && source.skill !== 'Combat' && <small> · {source.skill}</small>}
          {source.detail && <small> · {source.detail}</small>}
          <small> · {source.quantity}{source.chance !== null && source.chance < 1 ? ` at ${formatChance(source.chance)}${source.chanceNote ? ` ${source.chanceNote}` : ''}` : ''}</small>
        </span>
        <span className={`adv-source-access ${source.access.status}`}>
          <Icon size={12} aria-label={statusText[source.access.status]} />
          {source.access.status === 'met' ? 'available' : blockers.map((check) => check.note ? `${check.label} (${check.note})` : check.label).join('; ')}
        </span>
      </li>;
    })}
    {sources.length > limit && <li className="adv-more">…and {sources.length - limit} more</li>}
  </ul>;
}

export function SetupPanel({ needsGameData, needsSave, onOpenSettings, onImportSave, children }: {
  needsGameData: boolean;
  needsSave: boolean;
  onOpenSettings: () => void;
  onImportSave: () => void;
  children?: ReactNode;
}) {
  if (needsGameData) return <section className="settings-section unlock-setup">
    <p>This view reads the game’s own data, so it stays correct after each game update. Import it once from your installed game.</p>
    <button className="primary-button" type="button" onClick={onOpenSettings}>Import game data</button>
  </section>;
  if (needsSave) return <section className="settings-section unlock-setup">
    <p>Load your save to see your own progress here.</p>
    <button className="primary-button" type="button" onClick={onImportSave}>Import save</button>
  </section>;
  return <>{children}</>;
}

export function formatHours(ms: number): string {
  if (ms < 59_500) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.round(hours / 24 * 10) / 10} days`;
}
