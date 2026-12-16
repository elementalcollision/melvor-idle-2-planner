import { Award, ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { guildSkills, type GuildTask } from '../gamedata/mastery-guild';
import { describeBonuses } from '../gamedata/modifiers';
import { ProgressContext, shortId } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { ProgressBar, SetupPanel, statusIcon, statusText } from './progress-ui';

interface MasteryGuildViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  skill: string | null;
  onSelectSkill: (skill: string) => void;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

type TaskFilter = 'open' | 'all' | 'done';

function TaskRow({ task }: { task: GuildTask }) {
  const Icon = statusIcon[task.status];
  const have = task.progress ?? task.check?.have;
  const need = task.max ?? task.check?.need;
  return <li className={`guild-task ${task.status}${task.revealed ? '' : ' hidden-task'}`}>
    <Icon size={12} aria-label={statusText[task.status]} />
    <span className="guild-task-label">{task.label}{!task.revealed && <small> — not revealed in game yet</small>}{task.check?.note && task.status !== 'met' && !need && <small> — {task.check.note}</small>}</span>
    {need !== undefined && need !== null && have !== undefined && have !== null && task.status !== 'met'
      ? <><ProgressBar value={have} max={need} label={task.label} /><span className="quest-goal-count">{Math.floor(have).toLocaleString()} / {need.toLocaleString()}</span></>
      : <span /> }
    <span className="guild-task-points">{task.points} pt{task.points === 1 ? '' : 's'}</span>
  </li>;
}

function MasteryGuildView({ save, gameData, skill, onSelectSkill, onImportSave, onOpenSettings }: MasteryGuildViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const skills = useMemo(() => (context ? guildSkills(context) : []), [context]);
  const selected = skill && skills.includes(skill) ? skill : skills[0] ?? null;
  const guild = context && selected ? context.guild(selected) : null;
  const [filter, setFilter] = useState<TaskFilter>('open');

  const overview = useMemo(() => (context ? skills.map((entity) => context.guild(entity)).filter((entry) => entry !== null) : []), [context, skills]);
  const rankBonuses = useMemo(() => {
    if (!context || !guild || !gameData) return new Map<string, string[]>();
    const bonuses = new Map<string, string[]>();
    for (const bonus of gameData.data.Objects.MasteryGuildBonus ?? []) {
      const requirement = (bonus.Requirements as { Type?: string; Data?: { Rank?: string; Component?: { Entity?: string } } }[] | undefined)
        ?.find((entry) => entry.Type === 'MelvorBase:MasteryGuildRank');
      if (!requirement?.Data?.Rank || requirement.Data.Component?.Entity !== guild.entity) continue;
      const rank = shortId(requirement.Data.Rank);
      bonuses.set(rank, [...(bonuses.get(rank) ?? []), ...describeBonuses((bonus.Rewards as { Bonuses?: unknown } | undefined)?.Bonuses, context)]);
    }
    return bonuses;
  }, [context, guild, gameData]);

  const tasks = guild?.tasks.filter((task) => filter === 'all' || (filter === 'done' ? task.status === 'met' : task.status !== 'met')) ?? [];
  const categories = [...new Map(tasks.map((task) => [task.category, task.categoryName])).entries()];

  return <div className="content-wrap guild-view">
    <section className="page-heading">
      <div className="heading-icon"><Award size={21} /></div>
      <div>
        <p className="eyebrow">TRACKED FROM YOUR SAVE</p>
        <h1>Mastery Guild</h1>
        <p className="heading-subtitle">Guild points, ranks and every task for each skill.</p>
      </div>
      {skills.length > 0 && <label className="calculator-skill-picker">
        <span className="field-label">SKILL</span>
        <span className="select-wrap target-select">
          <select value={selected ?? ''} onChange={(event) => onSelectSkill(event.target.value)}>
            {skills.map((entity) => <option key={entity} value={entity}>{shortId(entity)}</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </span>
      </label>}
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {!guild ? <p className="unlock-warning">Mastery Guild progress could not be read from this save.</p> : <>
        <div className="unlock-summary">
          <span><strong>{guild.ranks[guild.rankIndex].name}</strong>current rank</span>
          <span><strong>{guild.earned} / {guild.total}</strong>guild points</span>
          <span className="attention"><strong>{guild.ranks[guild.rankIndex + 1] ? Math.max(0, guild.ranks[guild.rankIndex + 1].threshold - guild.earned) : '—'}</strong>
            {guild.ranks[guild.rankIndex + 1] ? `to ${guild.ranks[guild.rankIndex + 1].name}` : 'top rank reached'}</span>
          <span><strong>{guild.tasks.filter((task) => task.status === 'met').length} / {guild.tasks.length}</strong>tasks done</span>
        </div>
        {guild.uncertain > 0 && <p className="unlock-warning">{guild.uncertain} points are in tasks the save cannot settle, so the rank could be higher.</p>}

        <section className="settings-section" aria-labelledby="guild-ranks">
          <div className="settings-section-heading"><span className="section-kicker">RANKS</span><h2 id="guild-ranks">Ranks and what they give</h2></div>
          <ol className="guild-ranks">
            {guild.ranks.map((rank, index) => <li key={rank.id} className={index <= guild.rankIndex ? 'reached' : ''}>
              <div className="adv-row-heading"><strong>{rank.name}</strong><span>{rank.threshold} pts ({Math.round(rank.share * 100)}%)</span></div>
              {index > guild.rankIndex && <ProgressBar value={guild.earned} max={rank.threshold} label={`${rank.name} progress`} />}
              {(rankBonuses.get(rank.id) ?? []).length > 0 && <p className="adv-note">{rankBonuses.get(rank.id)!.join('; ')}</p>}
            </li>)}
          </ol>
        </section>

        <section className="settings-section guild-tasks-section" aria-labelledby="guild-tasks">
          <div className="settings-section-heading"><span className="section-kicker">TASKS</span><h2 id="guild-tasks">Tasks</h2></div>
          <div className="target-mode adv-filter" role="group" aria-label="Show tasks">
            {(['open', 'all', 'done'] as TaskFilter[]).map((value) => <button key={value} type="button" className={filter === value ? 'selected' : ''}
              aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'open' ? 'Not done' : value === 'all' ? 'All' : 'Done'}</button>)}
          </div>
          {categories.map(([category, name]) => <div key={category} className="guild-category">
            <h3>{name} <small>{tasks.find((task) => task.category === category)?.points} pts each</small></h3>
            <ul className="guild-task-list">
              {tasks.filter((task) => task.category === category).map((task) => <TaskRow key={task.id} task={task} />)}
            </ul>
          </div>)}
        </section>
      </>}
      {overview.length > 0 && <details className="settings-section unlock-done">
        <summary>All skills</summary>
        <ul className="guild-overview">
          {overview.map((entry) => <li key={entry.entity}>
            <button type="button" className="inline-button" onClick={() => onSelectSkill(entry.entity)}>{entry.skill}</button>
            <span>{entry.ranks[entry.rankIndex].name}</span>
            <ProgressBar value={entry.earned} max={entry.total} label={`${entry.skill} guild points`} />
            <span className="quest-goal-count">{entry.earned} / {entry.total}</span>
          </li>)}
        </ul>
      </details>}
    </SetupPanel>
  </div>;
}

export default MasteryGuildView;
