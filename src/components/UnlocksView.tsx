import { Check, ChevronDown, CircleHelp, KeyRound, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { listUnlocks, skillUnlocks, unlockSkills, type UnlockEntry } from '../gamedata/progression';
import { ProgressContext, type CheckStatus, type RequirementGroup } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';

interface UnlocksViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

const statusIcon: Record<CheckStatus, typeof Check> = { met: Check, unmet: X, unknown: CircleHelp };
const statusText: Record<CheckStatus, string> = { met: 'Met', unmet: 'Not yet', unknown: 'Cannot tell from the save' };

function Requirements({ groups }: { groups: RequirementGroup[] }) {
  if (groups.length === 0) return null;
  return <ul className="unlock-requirements">
    {groups.map((group, index) => <li key={index} className={`unlock-check ${group.status}`}>
      {group.options.map((option, optionIndex) => {
        const Icon = statusIcon[option.status];
        return <span key={optionIndex} className={`unlock-option ${option.status}`}>
          {optionIndex > 0 && <em>or </em>}
          <Icon size={12} aria-label={statusText[option.status]} />
          {option.label}
          {option.note && <small> — {option.note}</small>}
        </span>;
      })}
    </li>)}
  </ul>;
}

function EntryList({ entries, showLevel, emptyText }: { entries: UnlockEntry[]; showLevel: boolean; emptyText: string }) {
  if (entries.length === 0) return <p className="unlock-empty">{emptyText}</p>;
  return <ul className="unlock-list">
    {entries.map((entry) => <li key={`${entry.type}:${entry.id}`}>
      <div className="unlock-entry-heading">
        <strong>{entry.name}</strong>
        {showLevel && entry.level !== null && <span className="level-chip">LV {entry.level}</span>}
      </div>
      <Requirements groups={entry.otherGroups.filter((group) => group.status !== 'met' || entry.result.status !== 'met')} />
    </li>)}
  </ul>;
}

function UnlocksView({ save, gameData, onImportSave, onOpenSettings }: UnlocksViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const entries = useMemo(() => (context && gameData ? listUnlocks(gameData.data, context) : []), [context, gameData]);
  const skills = useMemo(() => unlockSkills(entries), [entries]);
  const [selected, setSelected] = useState('Woodcutting');
  const skill = skills.includes(selected) ? selected : skills[0];
  const summary = context && skill ? skillUnlocks(entries, skill, context) : null;

  return <div className="content-wrap unlocks-view">
    <section className="page-heading">
      <div className="heading-icon"><KeyRound size={21} /></div>
      <div>
        <p className="eyebrow">FROM THE GAME’S OWN REQUIREMENTS</p>
        <h1>Unlocks</h1>
        <p className="heading-subtitle">What you can do now, what is gated by something other than level, and what comes next.</p>
      </div>
      {skills.length > 0 && <label className="calculator-skill-picker">
        <span className="field-label">SKILL</span>
        <span className="select-wrap target-select">
          <select value={skill} onChange={(event) => setSelected(event.target.value)}>
            {skills.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </span>
      </label>}
    </section>

    {!gameData ? <section className="settings-section unlock-setup">
      <p>Unlocks are read from the game’s data, so they stay correct after each game update. Import it once from your installed game.</p>
      <button className="primary-button" type="button" onClick={onOpenSettings}>Import game data</button>
    </section> : !save ? <section className="settings-section unlock-setup">
      <p>Import your save to check each requirement against your character.</p>
      <button className="primary-button" type="button" onClick={onImportSave}>Import save</button>
    </section> : summary && <>
      <div className="unlock-summary">
        <span><strong>{summary.level ?? '—'}</strong>{skill} level</span>
        <span><strong>{summary.unlocked.length}</strong>unlocked</span>
        <span className={summary.blocked.length ? 'attention' : ''}><strong>{summary.blocked.length}</strong>level reached, still locked</span>
        <span><strong>{summary.upcoming.length}</strong>need a higher level</span>
      </div>

      <section className="settings-section" aria-labelledby="blocked-title">
        <div className="settings-section-heading"><span className="section-kicker">CHECK THESE</span><h2 id="blocked-title">Level reached, still locked</h2></div>
        <EntryList entries={summary.blocked} showLevel emptyText="Nothing is waiting on anything other than level." />
      </section>

      <section className="settings-section" aria-labelledby="upcoming-title">
        <div className="settings-section-heading"><span className="section-kicker">NEXT</span><h2 id="upcoming-title">Coming up</h2></div>
        <EntryList entries={summary.upcoming.slice(0, 15)} showLevel emptyText={`Every ${skill} action is within your level.`} />
        {summary.upcoming.length > 15 && <p className="unlock-empty">…and {summary.upcoming.length - 15} more at higher levels.</p>}
      </section>

      <details className="settings-section unlock-done">
        <summary>Unlocked ({summary.unlocked.length})</summary>
        <EntryList entries={summary.unlocked} showLevel={false} emptyText="Nothing unlocked yet." />
      </details>
      <p className="settings-privacy">“Cannot tell from the save” means the save holds the answer, but this planner does not read that part yet (quest progress, Mastery Guild ranks, lifetime statistics). Those items are never shown as unlocked by guesswork.</p>
    </>}
  </div>;
}

export default UnlocksView;
