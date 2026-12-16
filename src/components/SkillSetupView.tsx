// Skill setup: what a skill's bonuses add up to, which toolbelt gear would help
// most, and the quickest way to the next Mastery Guild rank.

import { ChevronDown, Wrench } from 'lucide-react';
import { useMemo, useState } from 'react';
import { collectBonuses, affectsAction, SOURCE_LABELS, SOURCE_ORDER, type ActiveBonus } from '../gamedata/bonuses';
import { itemIndex, type RankedSource } from '../gamedata/item-sources';
import { ProgressContext, shortId, type RequirementResult } from '../gamedata/requirements';
import { xpAtLevelTable } from '../data/xp-table';
import { levelRoute, upgradeCost, type MaterialNeed, type UpgradeCost } from '../gamedata/skill-plans';
import { recipeScope } from '../gamedata/skill-rates';
import { setupSkills, skillSetup, slotOptions, type GearOption, type SetupSlot, type SkillSetup } from '../gamedata/skill-setup';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { formatHours, ProgressBar, SetupPanel } from './progress-ui';

interface SkillSetupViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  /** Skill entity, e.g. `MelvorBase:Woodcutting`. */
  skill: string | null;
  onSelectSkill: (entity: string) => void;
  onOpenItem: (item: string) => void;
  onOpenGuild: (entity: string) => void;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const levelCap = xpAtLevelTable.length;

/** A duration in seconds, as seconds under a minute and minutes or hours above. */
function formatSeconds(seconds: number): string {
  if (seconds < 59.5) return `${seconds < 9.95 ? Math.round(seconds * 10) / 10 : Math.round(seconds)} s`;
  return formatHours(seconds * 1000);
}

/** Items against what you hold; the ones you are short of say how many you have. */
function NeedList({ needs }: { needs: MaterialNeed[] }) {
  return <>{needs.map((need, index) => {
    const amount = Math.max(1, Math.round(need.need));
    const short = need.have < amount;
    return <span key={need.item} className={short ? 'bad' : ''}>
      {index > 0 && ', '}{whole.format(amount)} {need.name}{short && ` (have ${whole.format(need.have)})`}
    </span>;
  })}</>;
}

function CostLine({ cost }: { cost: UpgradeCost | null }) {
  if (!cost || (cost.kind === 'shop' && cost.costs.length === 0)) return null;
  if (cost.kind === 'shop') return <span className="ss-cost">Costs <NeedList needs={cost.costs} /></span>;
  const made = cost.yield && cost.yield >= 1.5 ? `${whole.format(cost.yield)} per ${cost.seconds ? formatSeconds(cost.seconds) : 'make'}`
    : cost.seconds ? `${formatSeconds(cost.seconds)} each` : null;
  return <span className="ss-cost">{cost.skill}{made && `: ${made}`}{cost.costs.length > 0 && <>, uses <NeedList needs={cost.costs} /></>}</span>;
}

function formatGain(value: number | null): string {
  if (value === null) return '—';
  const percent = value * 100;
  if (Math.abs(percent) < 0.05) return '±0%';
  return `${percent > 0 ? '+' : '−'}${Math.abs(percent).toFixed(Math.abs(percent) < 10 ? 1 : 0)}%`;
}

const gainClass = (value: number | null) => (value === null || Math.abs(value) < 0.0005 ? '' : value > 0 ? 'good' : 'bad');
const bestGain = (option: GearOption) => Math.max(option.xpGain ?? 0, option.outputGain ?? 0);

const SOURCE_VERBS: Record<string, string> = {
  gather: 'Gather', make: 'Make', shop: 'Buy', thieving: 'Steal', combat: 'Drop', chest: 'Open', dungeon: 'Dungeon', upgrade: 'Upgrade', quest: 'Quest', other: 'Find',
};

function sourceLine(source: RankedSource | null): string {
  if (!source) return 'No known source';
  const skill = source.skill ? ` · ${source.skill}` : '';
  const where = source.kind === 'make' || source.kind === 'shop' ? '' : ` · ${source.name}`;
  return `${SOURCE_VERBS[source.kind] ?? 'Get'}${where}${skill}${source.access.status === 'unmet' ? ' (not open yet)' : ''}`;
}

function availability(option: GearOption): string {
  if (option.equipped) return 'Equipped';
  if (option.owned > 0) return `In bank ×${whole.format(option.owned)}`;
  return sourceLine(option.source);
}

/** The requirements still to meet, as one line (alternatives joined with "or"). */
function unmetLabels(result: RequirementResult): string {
  return result.groups.filter((group) => group.status !== 'met')
    .map((group) => group.options.map((option) => option.label).join(' or ')).join(', ');
}

function SlotGrid({ slots, best, selected, onSelect }: {
  slots: SetupSlot[]; best: Map<string, GearOption | null>; selected: string | null; onSelect: (id: string) => void;
}) {
  const columns = Math.max(3, ...slots.map((slot) => slot.x + 1));
  return <div className="ss-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} role="group" aria-label="Toolbelt slots">
    {slots.map((slot) => {
      const upgrade = best.get(slot.id);
      return <button key={slot.id} type="button" style={{ gridColumn: slot.x + 1, gridRow: slot.y + 1 }}
        className={`ss-slot${slot.current ? '' : ' empty'}${slot.locked ? ' locked' : ''}${selected === slot.id ? ' selected' : ''}`}
        aria-pressed={selected === slot.id} onClick={() => onSelect(slot.id)}>
        <span>{slot.name.replace(/^\w+ /, '')}{slot.locked ? ' · locked' : ''}</span>
        <strong>{slot.current ? slot.current.name : 'Empty'}</strong>
        {slot.current?.potion && <small>{whole.format(slot.current.quantity)} charges</small>}
        {upgrade && <em className="good">{formatGain(bestGain(upgrade))} available</em>}
      </button>;
    })}
  </div>;
}

function OptionRow({ option, output, cost, onOpenItem }: { option: GearOption; output: string; cost: UpgradeCost | null; onOpenItem: (item: string) => void }) {
  const counted = option.bonuses.filter((bonus) => !option.uncounted.includes(bonus));
  return <li className={`ss-option${option.equipped ? ' equipped' : ''}`}>
    <div className="ss-option-head">
      <button type="button" className="inline-button" onClick={() => onOpenItem(option.item)}>{option.name}</button>
      <span className={`ss-gain ${gainClass(option.xpGain)}`} title="XP per hour on the recipe above">{formatGain(option.xpGain)} XP</span>
      <span className={`ss-gain ${gainClass(option.outputGain)}`} title={`${output} per hour on the recipe above`}>{formatGain(option.outputGain)} {output}</span>
    </div>
    <p className="ss-option-meta">
      <span className={option.equipped || option.owned > 0 ? 'have' : ''}>{availability(option)}</span>
      {option.requirements.status === 'unmet' && <span className="bad"> · needs {unmetLabels(option.requirements)}</span>}
    </p>
    {!option.equipped && option.owned === 0 && cost && <p className="ss-option-meta"><CostLine cost={cost} /></p>}
    {option.bonuses.length === 0 ? <p className="ss-option-bonus muted">No skill bonuses</p> : <>
      {counted.length > 0 && <p className="ss-option-bonus">{counted.map((bonus) => bonus.text).join(' · ')}</p>}
      {option.uncounted.length > 0 && <p className="ss-option-bonus muted">Also: {option.uncounted.map((bonus) => bonus.text).join(' · ')}</p>}
    </>}
  </li>;
}

function BonusSources({ setup }: { setup: SkillSetup }) {
  const scope = setup.reference ? recipeScope(setup.reference.recipe) : null;
  const counted = (bonus: ActiveBonus) => (scope ? affectsAction(bonus, scope) : false);
  // Each animal's journal only helps with that animal: list the one being measured.
  const otherJournals = new Set(setup.bonuses.filter((bonus) => bonus.source.kind === 'journal' && !counted(bonus)).map((bonus) => bonus.source.id));
  const groups = SOURCE_ORDER.map((kind) => {
    // One line per item, rank, star or upgrade, with all of its bonuses.
    const bySource = new Map<string, { name: string; bonuses: ActiveBonus[] }>();
    for (const bonus of setup.bonuses) {
      if (bonus.source.kind !== kind || (kind === 'journal' && otherJournals.has(bonus.source.id))) continue;
      const key = `${bonus.source.id}:${bonus.source.slot ?? ''}`;
      const entry = bySource.get(key) ?? { name: bonus.source.name, bonuses: [] };
      entry.bonuses.push(bonus);
      bySource.set(key, entry);
    }
    return { kind, sources: [...bySource.entries()] };
  }).filter((group) => group.sources.length > 0 || (group.kind === 'journal' && otherJournals.size > 0));
  if (groups.length === 0) return <p className="adv-note">No bonuses for this skill yet.</p>;
  return <div className="ss-sources">
    {groups.map(({ kind, sources }) => <div key={kind}>
      <h3>{SOURCE_LABELS[kind]} <small>{sources.length}</small></h3>
      <ul>
        {sources.map(([key, entry]) => <li key={key}>
          <strong>{entry.name}</strong>
          <span>{entry.bonuses.map((bonus, index) => <span key={index} className={counted(bonus) ? '' : 'muted'}>
            {index > 0 && ' · '}{bonus.text}
          </span>)}</span>
        </li>)}
      </ul>
      {kind === 'journal' && otherJournals.size > 0 && <p className="adv-note">{otherJournals.size} other animals' journals add bonuses when hunting those animals.</p>}
    </div>)}
  </div>;
}

function GuildPanel({ setup, onOpenGuild }: { setup: SkillSetup; onOpenGuild: (entity: string) => void }) {
  const guild = setup.guild;
  if (!guild) return null;
  const { progress, next } = guild;
  const shown = guild.tasks.slice(0, 8);
  return <section className="cbt-panel ss-guild" aria-labelledby="ss-guild">
    <div className="cbt-panel-head">
      <div>
        <h2 id="ss-guild">Mastery Guild</h2>
        <p>{progress.ranks[progress.rankIndex].name} · {progress.earned} of {progress.total} points</p>
      </div>
      <button type="button" className="inline-button" onClick={() => onOpenGuild(setup.entity)}>All tasks</button>
    </div>
    {!next ? <p className="adv-note">Top rank reached.</p> : <>
      <div className="ss-next-rank">
        <strong>{guild.pointsNeeded} points to {next.name}</strong>
        <ProgressBar value={progress.earned} max={next.threshold} label={`${next.name} progress`} />
        {guild.rewards.length > 0 && <p className="adv-note">Gives {guild.rewards.join('; ')}</p>}
      </div>
      {guild.quickest && <p className="ss-quickest">
        {guild.quickest.points >= guild.pointsNeeded
          ? <>The {guild.quickest.tasks} quickest tasks below reach it in about <strong>{formatHours(guild.quickest.hours * 3_600_000)}</strong> with your setup.</>
          : <>Tasks with a time estimate give {guild.quickest.points} of the {guild.pointsNeeded} points, in about <strong>{formatHours(guild.quickest.hours * 3_600_000)}</strong>; the rest need other kinds of task.</>}
      </p>}
      <ol className="ss-tasks">
        {shown.map((task) => <li key={task.id}>
          <span className="ss-task-label">{task.label}{task.blocked ? <small> — {task.blocked}</small> : task.note && <small className="note"> — {task.note}</small>}</span>
          <ProgressBar value={task.progress} max={task.max} label={task.label} />
          <span className="quest-goal-count">{whole.format(task.progress)} / {whole.format(task.max)}</span>
          <span className="ss-task-time">{task.seconds === null ? '—' : formatHours(task.seconds * 1000)}</span>
          <span className="guild-task-points">{task.points} pt{task.points === 1 ? '' : 's'}</span>
        </li>)}
      </ol>
      <p className="adv-note">Times are for the task's quickest recipe with your current bonuses, and assume you have the materials. Tasks without a time (combat, one-off events, levels in Farming and Ranching) are not modelled.</p>
    </>}
  </section>;
}

function LevelRoutePanel({ context, setup, bonuses }: { context: ProgressContext; setup: SkillSetup; bonuses: ActiveBonus[] }) {
  const [targets, setTargets] = useState<Record<string, number>>({});
  const [fromBank, setFromBank] = useState(true);
  const [allSteps, setAllSteps] = useState(false);
  const target = targets[setup.entity] ?? Math.min(levelCap, setup.level + 5);
  const route = useMemo(() => levelRoute(context, setup.entity, target, bonuses, { fromBank }),
    [context, setup.entity, target, bonuses, fromBank]);
  if (setup.level >= levelCap) return null;
  const passive = setup.recipes.some((entry) => entry.rate?.per);
  return <section className="cbt-panel ss-route" aria-labelledby="ss-route">
    <div className="cbt-panel-head">
      <div>
        <h2 id="ss-route">{passive ? `Levelling ${setup.skill}` : `Fastest way to level ${target}`}</h2>
        {!passive && <p>The best XP per hour at each level with your current setup, switching recipe when a better one opens.</p>}
      </div>
      {!passive && <div className="ss-route-controls">
        <label><span className="field-label">TARGET LEVEL</span>
          <input type="number" min={setup.level + 1} max={levelCap} value={target}
            onChange={(event) => {
              const value = Math.round(Number(event.target.value));
              if (Number.isFinite(value)) setTargets((current) => ({ ...current, [setup.entity]: Math.min(levelCap, Math.max(setup.level + 1, value)) }));
            }} />
        </label>
        <label className="ss-check"><input type="checkbox" checked={fromBank} onChange={(event) => setFromBank(event.target.checked)} />
          Only what my bank can supply</label>
      </div>}
    </div>
    {passive ? <p className="adv-note">{setup.skill} XP depends on how many {setup.skill === 'Farming' ? 'plots' : 'animals'} you run, so there is no single route. The recipe picker above shows XP per {setup.skill === 'Farming' ? 'plot' : 'animal'}.</p>
      : !route || route.steps.length === 0 ? <p className="adv-note">{fromBank ? 'Your bank cannot supply a full level of any recipe with a rate model. Untick the box to plan with every recipe.' : `${setup.skill} has no rate model yet.`}</p>
      : <>
        <p className="ss-quickest">Level <strong>{route.target}</strong> in about <strong>{formatHours(route.seconds * 1000)}</strong>, {whole.format(route.xp)} XP from level {route.from}.
          {route.stuck !== null && <> The route stops at level {route.stuck}: {fromBank ? 'your bank runs out of materials for every open recipe there. Untick the box to plan as if you had more.' : 'no open recipe covers it.'}</>}</p>
        <ol className="ss-route-steps">
          {(allSteps ? route.steps : route.steps.slice(0, 10)).map((step) => <li key={`${step.from}-${step.recipe.id}`}>
            <span className="ss-route-levels">{step.to > step.from ? `Lv ${step.from} → ${step.to}` : `Part of Lv ${step.from}`}</span>
            <strong>{step.recipe.name}</strong>
            <span className="ss-gain">{whole.format(step.xpPerHour)} XP/h</span>
            <span className="ss-task-time">{formatHours(step.seconds * 1000)}</span>
            <small>{whole.format(step.actions)} actions{step.materials.length > 0 && <> · uses <NeedList needs={step.materials} /></>}</small>
          </li>)}
        </ol>
        {route.steps.length > 10 && <button type="button" className="inline-button" onClick={() => setAllSteps((value) => !value)}>
          {allSteps ? 'Show fewer steps' : `Show all ${route.steps.length} steps`}</button>}
        <p className="adv-note">{fromBank ? 'The route takes the best recipe until your bank runs out of its materials, then the next best. ' : 'Materials are counted against your bank as it is now. '}Products of earlier steps are not added back. Thieving and Agility success use your current levels.</p>
      </>}
  </section>;
}

function SkillSetupView({ save, gameData, skill, onSelectSkill, onOpenItem, onOpenGuild, onImportSave, onOpenSettings }: SkillSetupViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const bonuses = useMemo(() => (context ? collectBonuses(context) : []), [context]);
  const index = useMemo(() => (gameData ? itemIndex(gameData.data) : null), [gameData]);
  const skills = useMemo(() => (context ? setupSkills(context) : []), [context]);
  const entity = skill && skills.includes(skill) ? skill : skills.find((entry) => shortId(entry) === 'Woodcutting') ?? skills[0] ?? null;
  const [references, setReferences] = useState<Record<string, string>>({});
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);

  const setup = useMemo(() => (context && entity ? skillSetup(context, entity, references[entity] ?? null, bonuses) : null),
    [context, entity, references, bonuses]);
  const options = useMemo(() => {
    const map = new Map<string, GearOption[]>();
    if (context && setup && index) for (const slot of setup.slots) map.set(slot.id, slotOptions(context, setup, slot, index));
    return map;
  }, [context, setup, index]);
  const best = useMemo(() => {
    const map = new Map<string, GearOption | null>();
    for (const [slot, list] of options) {
      const top = list.filter((option) => !option.equipped && option.requirements.status !== 'unmet' && bestGain(option) >= 0.001)
        .sort((a, b) => bestGain(b) - bestGain(a))[0];
      map.set(slot, top ?? null);
    }
    return map;
  }, [options]);
  // Each item once, in the slot where it helps most.
  const upgrades = useMemo(() => (setup ? setup.slots.flatMap((slot) => (best.get(slot.id) ? [{ slot, option: best.get(slot.id)! }] : []))
    .sort((a, b) => bestGain(b.option) - bestGain(a.option))
    .filter((entry, index, list) => list.findIndex((other) => other.option.item === entry.option.item) === index) : []), [setup, best]);
  const slot = setup?.slots.find((entry) => entry.id === selectedSlot) ?? setup?.slots.find((entry) => best.get(entry.id)) ?? setup?.slots[0] ?? null;
  const slotList = slot ? options.get(slot.id) ?? [] : [];
  const reference = setup?.reference ?? null;
  const pickable = setup?.recipes.filter((entry) => entry.xpPerHour !== null) ?? [];
  const per = reference?.rate?.per ? ` per ${reference.rate.per}` : '';
  const output = reference?.rate?.output ?? 'items';
  // What it takes to get each item shown: its recipe's time and ingredients, or its shop price.
  const costs = useMemo(() => {
    const map = new Map<string, UpgradeCost | null>();
    if (!context) return map;
    const shown = [...slotList, ...upgrades.map((entry) => entry.option)];
    for (const option of shown) if (!map.has(option.item)) map.set(option.item, upgradeCost(context, option.source, bonuses));
    return map;
  }, [context, slotList, upgrades, bonuses]);

  return <div className="content-wrap ss-view">
    <section className="page-heading">
      <div className="heading-icon"><Wrench size={21} /></div>
      <div>
        <p className="eyebrow">FROM YOUR SAVE AND GAME DATA</p>
        <h1>Skill setup</h1>
        <p className="heading-subtitle">What your gear, guild ranks, star map and upgrades add up to, what to get next, and the quickest way to your next guild rank.</p>
      </div>
      {skills.length > 0 && <label className="calculator-skill-picker">
        <span className="field-label">SKILL</span>
        <span className="select-wrap target-select">
          <select value={entity ?? ''} onChange={(event) => { setSelectedSlot(null); onSelectSkill(event.target.value); }}>
            {skills.map((entry) => <option key={entry} value={entry}>{shortId(entry)} · Lv {context?.level(entry) ?? 1}</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </span>
      </label>}
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {!setup ? <p className="unlock-warning">This save has no skills with a toolbelt.</p> : <>
        {!save?.toolbelts && <p className="unlock-warning">This save's toolbelts could not be read, so gear bonuses are missing. Reload it after updating the planner.</p>}
        <div className="unlock-summary">
          <span><strong>{setup.level}</strong>{setup.skill} level</span>
          <span><strong>{reference?.xpPerHour ? whole.format(reference.xpPerHour) : '—'}</strong>XP per hour{per}{reference ? ` · ${reference.recipe.name}` : ''}</span>
          <span><strong>{setup.bonuses.length}</strong>bonuses from your save</span>
          <span className={setup.guild?.next ? 'attention' : ''}><strong>{setup.guild?.next ? setup.guild.pointsNeeded : '—'}</strong>
            {setup.guild?.next ? `guild points to ${setup.guild.next.name}` : 'guild points to go'}</span>
        </div>

        {pickable.length > 0 && <label className="ss-reference">
          <span className="field-label">MEASURE GAINS ON</span>
          <span className="select-wrap">
            <select value={reference?.recipe.id ?? ''} onChange={(event) => setReferences((current) => ({ ...current, [setup.entity]: event.target.value }))}>
              {pickable.map((entry) => <option key={entry.recipe.id} value={entry.recipe.id} disabled={entry.access.status === 'unmet'}>
                Lv {entry.recipe.level} · {entry.recipe.name} · {whole.format(entry.xpPerHour ?? 0)} XP/h{entry.rate?.per ? ` per ${entry.rate.per}` : ''}{entry.access.status === 'unmet' ? ' (locked)' : ''}
              </option>)}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </span>
          <small>Defaults to the best XP you have materials for. Rates use the game's recipe data and every bonus below.</small>
        </label>}
        {pickable.length === 0 && <p className="adv-note">{setup.skill} has no rate model yet, so gear is listed with its bonuses but not ranked.</p>}

        <div className="ss-layout">
          <section className="cbt-panel" aria-labelledby="ss-toolbelt">
            <div className="cbt-panel-head"><div><h2 id="ss-toolbelt">Toolbelt</h2><p>Pick a slot to compare every item that fits it.</p></div></div>
            <SlotGrid slots={setup.slots} best={best} selected={slot?.id ?? null} onSelect={setSelectedSlot} />
            {slot && <div className="ss-options">
              <h3>{slot.name}{slot.locked ? ' (locked)' : ''} <small>{slotList.length} item{slotList.length === 1 ? '' : 's'} fit</small></h3>
              {slot.locked && <p className="adv-note">Opens with {unmetLabels(slot.locked)}. Gains show what an item would add once it is open.</p>}
              {slotList.length === 0 ? <p className="adv-note">No items fit this slot in the current game data.</p>
                : <ul>{slotList.map((option) => <OptionRow key={option.item} option={option} output={output} cost={costs.get(option.item) ?? null} onOpenItem={onOpenItem} />)}</ul>}
            </div>}
          </section>

          <div className="ss-side">
            <section className="cbt-panel" aria-labelledby="ss-upgrades">
              <div className="cbt-panel-head"><div><h2 id="ss-upgrades">Best upgrades</h2>
                <p>{reference ? `The best item for each slot, measured on ${reference.recipe.name}.` : 'Pick a recipe to measure on.'}</p></div></div>
              {upgrades.length === 0 ? <p className="adv-note">{reference ? 'Nothing that fits would speed this recipe up.' : 'No ranking for this skill yet.'}</p>
                : <ol className="ss-upgrades">{upgrades.map(({ slot: target, option }) => <li key={target.id}>
                  <button type="button" className="inline-button" onClick={() => setSelectedSlot(target.id)}>{option.name}</button>
                  <span className="ss-gain good">{formatGain(bestGain(option))} {(option.xpGain ?? 0) >= (option.outputGain ?? 0) ? 'XP' : output}</span>
                  <small>{target.name}{target.locked ? ' (locked)' : ''} · {availability(option)}</small>
                  {option.owned === 0 && costs.get(option.item) && <small><CostLine cost={costs.get(option.item)!} /></small>}
                </li>)}</ol>}
            </section>
            <GuildPanel setup={setup} onOpenGuild={onOpenGuild} />
          </div>
        </div>

        {context && <LevelRoutePanel context={context} setup={setup} bonuses={bonuses} />}

        <section className="cbt-panel" aria-labelledby="ss-sources">
          <div className="cbt-panel-head"><div><h2 id="ss-sources">Where your {setup.skill} bonuses come from</h2>
            <p>Faded lines apply to other recipes, drops or effects, so they do not change the rate above.</p></div></div>
          <BonusSources setup={setup} />
        </section>
      </>}
    </SetupPanel>
  </div>;
}

export default SkillSetupView;
