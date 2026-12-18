import { Award, ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CancelledError } from '../combat/protocol';
import { bonusesFor, collectBonuses } from '../gamedata/bonuses';
import type { CombatRates, LoadoutSuggestion } from '../gamedata/combat-tasks';
import { guildSkills, type GuildTask } from '../gamedata/mastery-guild';
import { describeBonuses } from '../gamedata/modifiers';
import { ProgressContext, shortId } from '../gamedata/requirements';
import { guildOutlook } from '../gamedata/skill-plans';
import { guildPlan, type TaskEstimate } from '../gamedata/skill-setup';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { formatHours, ProgressBar, SetupPanel, statusIcon, statusText } from './progress-ui';
import { useCombatClient } from './use-combat-client';

interface MasteryGuildViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  skill: string | null;
  onSelectSkill: (skill: string) => void;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

type TaskFilter = 'open' | 'all' | 'done';

const COMBAT_GUILDS = new Set(['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer']);

function TaskRow({ task, estimate }: { task: GuildTask; estimate?: TaskEstimate }) {
  const Icon = statusIcon[task.status];
  const have = task.progress ?? task.check?.have;
  const need = task.max ?? task.check?.need;
  return <li className={`guild-task ${task.status}${task.revealed ? '' : ' hidden-task'}`}>
    <Icon size={12} aria-label={statusText[task.status]} />
    <span className="guild-task-label">{task.label}{!task.revealed && <small> — not revealed in game yet</small>}{task.check?.note && task.status !== 'met' && !need && <small> — {task.check.note}</small>}
      {/* A combat task's note names the fight that was timed, so it stays beside a warning. */}
      {estimate?.note && (!estimate.blocked || estimate.combat) && <small> — {estimate.note}</small>}
      {estimate?.blocked && <small className="warn"> — {estimate.blocked}</small>}</span>
    {need !== undefined && need !== null && have !== undefined && have !== null && task.status !== 'met'
      ? <><ProgressBar value={have} max={need} label={task.label} /><span className="quest-goal-count">{Math.floor(have).toLocaleString()} / {need.toLocaleString()}</span></>
      : <><span className="guild-task-gap" /><span className="guild-task-gap" /></> }
    <span className="guild-task-time" title={estimate?.combat ? 'With your own loadouts, on the task\'s quickest fight' : 'With your current setup, on the task\'s quickest recipe'}>{estimate?.seconds != null ? formatHours(estimate.seconds * 1000) : ''}</span>
    <span className="guild-task-points">{task.points} pt{task.points === 1 ? '' : 's'}</span>
  </li>;
}

const perHour = (value: number) => Math.round(value).toLocaleString();

function changeLabel(change: LoadoutSuggestion): string {
  if (change.kind === 'prayers') return `Prayers costing ${change.need}`;
  if (change.kind === 'lifesteal') return `${Math.round(Number(change.need) * 100)}% lifesteal`;
  if (change.kind === 'light') return `${change.need} light`;
  if (change.kind === 'hit') return `Hits of ${Number(change.need).toLocaleString('en-US')}`;
  return change.need;
}

/** What a loadout change does on the enemy it was compared on, and which tasks are timed with it. */
function changeDetail(change: LoadoutSuggestion): string {
  const kills = `kills ${change.reference} ${perHour(change.killsPerHour)} times an hour`;
  if (change.kind === 'stance') {
    return `In ${change.base} it ${kills} (${perHour(change.baseKillsPerHour)} with the loadout as it is). Tasks that ask for ${change.need} are timed with it.`;
  }
  if (change.kind === 'prayers') {
    return `In ${change.base} it ${kills} (${perHour(change.baseKillsPerHour)} with your own prayers). `
      + `Tasks that ask for prayers costing up to ${change.need} in all are timed with these.`;
  }
  if (change.kind === 'light') {
    const lit = Number(change.need) >= (change.darkness ?? 0) ? 'which lights it fully' : 'the most you can have';
    const before = change.baseKillsPerHour > 0 ? `${perHour(change.baseKillsPerHour)} without it` : 'it is too dark to hit there without it';
    return `In ${change.base} it gives ${change.need} light against darkness ${change.darkness ?? '?'} in ${change.where ?? 'the area'}, ${lit}, `
      + `and ${kills} (${before})${change.unsafe ? ', though not safely yet' : ''}. Fights in dark areas are timed with it.`;
  }
  if (change.kind === 'hit') {
    const by = change.attack ? `its ${change.attack} lands` : 'it lands';
    const before = (change.basePerHour ?? 0) > 0 ? `${perHour(change.basePerHour ?? 0)} with your loadouts as they are` : 'your loadouts land none';
    return `In ${change.base} ${by} about ${perHour(change.perHour ?? 0)} hits of ${Number(change.need).toLocaleString('en-US')} or more an hour on ${change.reference} `
      + `(${before}). Single-hit tasks for ${change.stance ?? 'its stance'} are timed with it.`;
  }
  if (change.kind === 'lifesteal') {
    return `In ${change.base} it steals about ${perHour(change.perHour ?? 0)} HP an hour from ${change.reference}, at least 1 a hit, counting only HP you had lost. `
      + 'It is picked for the quickest total over the lifesteal tasks, and they are timed with it.';
  }
  const amount = change.measure === 'damage' ? `deals about ${perHour(change.perHour ?? 0)} ${change.need} damage an hour to`
    : `applies ${change.need} about ${perHour(change.perHour ?? 0)} times an hour to`;
  return `In ${change.base} it ${amount} ${change.reference}. Tasks that ask for ${change.need} are timed with it.`;
}

function MasteryGuildView({ save, gameData, skill, onSelectSkill, onImportSave, onOpenSettings }: MasteryGuildViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const skills = useMemo(() => (context ? guildSkills(context) : []), [context]);
  const selected = skill && skills.includes(skill) ? skill : skills[0] ?? null;
  const guild = context && selected ? context.guild(selected) : null;
  const [filter, setFilter] = useState<TaskFilter>('open');

  const overview = useMemo(() => (context ? skills.map((entity) => context.guild(entity)).filter((entry) => entry !== null) : []), [context, skills]);
  const bonuses = useMemo(() => (context ? collectBonuses(context) : []), [context]);

  // Combat tasks are timed from fights with your own loadouts, worked out in the combat worker.
  const client = useCombatClient();
  const [combat, setCombat] = useState<{ save: DecodedSave; rates: CombatRates | null; error: string | null } | null>(null);
  const dataId = gameData?.id ?? null;
  useEffect(() => {
    if (!dataId || !save) return;
    let live = true;
    client.request('guildRates', dataId, save, {})
      .then((rates) => { if (live) setCombat({ save, rates, error: null }); })
      .catch((reason: unknown) => {
        if (live && !(reason instanceof CancelledError)) setCombat({ save, rates: null, error: reason instanceof Error ? reason.message : String(reason) });
      });
    return () => { live = false; };
  }, [client, dataId, save]);
  const combatRates = combat?.save === save ? combat.rates : null;
  const combatPending = !!save && !!dataId && combat?.save !== save;
  const combatError = combat?.save === save ? combat.error : null;

  const outlook = useMemo(() => (context ? guildOutlook(context, bonuses, combatRates) : []), [context, bonuses, combatRates]);
  const [showAllOutlook, setShowAllOutlook] = useState(false);
  // Time estimates for the selected guild's open tasks.
  const estimates = useMemo(() => {
    const plan = context && selected ? guildPlan(context, selected, bonusesFor(bonuses, selected), combatRates) : null;
    return new Map((plan?.tasks ?? []).map((task) => [task.id, task]));
  }, [context, selected, bonuses, combatRates]);
  const combatGuild = !!selected && COMBAT_GUILDS.has(shortId(selected));
  // Changes to your loadouts (a weapon, prayers, a lifesteal item) that this guild's tasks were timed with.
  const changes = useMemo(() => (combatRates?.suggestions ?? [])
    .filter((change) => [...estimates.values()].some((task) => task.note?.includes(change.loadout))), [combatRates, estimates]);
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

        {outlook.some((entry) => entry.hours !== null) && <section className="settings-section" aria-labelledby="guild-outlook">
          <div className="settings-section-heading"><h2 id="guild-outlook">Closest rank-ups</h2></div>
          <p className="adv-note">Every guild's next rank, by the time its quickest open tasks take with your current setup.
            {combatPending && ' Timing combat tasks with your loadouts…'}
            {combatError && ` Combat tasks could not be timed: ${combatError}`}</p>
          <ol className="guild-outlook">
            {(showAllOutlook ? outlook : outlook.slice(0, 6)).map((entry) => <li key={entry.entity} className={entry.entity === selected ? 'selected' : ''}>
              <button type="button" className="inline-button" onClick={() => onSelectSkill(entry.entity)}>{entry.skill}</button>
              <span>{entry.next ? `${entry.rank} → ${entry.next}` : `${entry.rank} (top rank)`}</span>
              <span className="quest-goal-count">{entry.next ? `${entry.pointsNeeded} pts` : ''}</span>
              <span className="guild-task-time">{entry.hours === null ? '—' : entry.covers ? formatHours(entry.hours * 3_600_000) : `${formatHours(entry.hours * 3_600_000)}+`}</span>
              {(entry.rewards.length > 0 || entry.note || (entry.hours !== null && !entry.covers)) && <small>
                {entry.rewards.join('; ')}
                {entry.note && `${entry.rewards.length > 0 ? ' · ' : ''}${entry.note}`}
                {entry.hours !== null && !entry.covers && `${entry.rewards.length > 0 || entry.note ? ' · ' : ''}timed tasks give part of the points; the rest need other kinds of task`}
              </small>}
            </li>)}
          </ol>
          {outlook.length > 6 && <button type="button" className="inline-button" onClick={() => setShowAllOutlook((value) => !value)}>
            {showAllOutlook ? 'Show fewer' : `Show all ${outlook.length} guilds`}</button>}
        </section>}

        <section className="settings-section" aria-labelledby="guild-ranks">
          <div className="settings-section-heading"><h2 id="guild-ranks">Ranks and what they give</h2></div>
          <ol className="guild-ranks">
            {guild.ranks.map((rank, index) => <li key={rank.id} className={index <= guild.rankIndex ? 'reached' : ''}>
              <div className="adv-row-heading"><strong>{rank.name}</strong><span>{rank.threshold} pts ({Math.round(rank.share * 100)}%)</span></div>
              {index > guild.rankIndex && <ProgressBar value={guild.earned} max={rank.threshold} label={`${rank.name} progress`} />}
              {(rankBonuses.get(rank.id) ?? []).length > 0 && <p className="adv-note">{rankBonuses.get(rank.id)!.join('; ')}</p>}
            </li>)}
          </ol>
        </section>

        <section className="settings-section guild-tasks-section" aria-labelledby="guild-tasks">
          <div className="settings-section-heading"><h2 id="guild-tasks">Tasks</h2></div>
          <div className="target-mode adv-filter" role="group" aria-label="Show tasks">
            {(['open', 'all', 'done'] as TaskFilter[]).map((value) => <button key={value} type="button" className={filter === value ? 'selected' : ''}
              aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'open' ? 'Not done' : value === 'all' ? 'All' : 'Done'}</button>)}
          </div>
          {changes.length > 0 && <div className="guild-weapons">
            <h3>Loadout changes these times use</h3>
            <ul>
              {changes.map((change) => <li key={`${change.kind}:${change.need}:${change.base}`}>
                <span><strong>{changeLabel(change)}</strong> {change.name}</span>
                <span className={change.owned ? 'good' : 'warn'}>{change.owned ? change.how
                  : `${change.how}${change.hours > 0 ? `, about ${formatHours(change.hours * 3_600_000)}` : ''}`}</span>
                <small>{changeDetail(change)}</small>
              </li>)}
            </ul>
          </div>}
          {categories.map(([category, name]) => <div key={category} className="guild-category">
            <h3>{name} <small>{tasks.find((task) => task.category === category)?.points} pts each</small></h3>
            <ul className="guild-task-list">
              {tasks.filter((task) => task.category === category).map((task) => <TaskRow key={task.id} task={task} estimate={estimates.get(task.id)} />)}
            </ul>
          </div>)}
          {combatGuild && <p className="adv-note">{combatPending ? 'Timing these tasks with your loadouts…'
            : 'Combat times use your live loadout and each saved one, in every stance their weapons allow, against every enemy the task accepts. '
              + 'Warnings mark fights the simulator does not call safe, and bosses are counted over dungeon runs. '
              + 'Lifesteal heals at least 1 HP for each hit that deals damage, and counts only HP you had lost. '
              + 'A ward soaks the share of each hit it still has left and wears down by 1 a hit, which is how ward tasks are timed. '
              + 'Armour stays on until one hit gets through it with at least its value left over. '
              + 'In dark areas, each point of darkness your light does not cover takes 5% off your accuracy and evasion, so light you own is added there. '
              + 'Stun and bleed tasks are timed by simulating the likeliest quickest fights.'}</p>}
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
