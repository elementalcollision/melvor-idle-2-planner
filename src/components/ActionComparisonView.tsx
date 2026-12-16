import { ChevronDown, ListChecks } from 'lucide-react';
import { useMemo, useState } from 'react';
import { compareGatheringAction, compareTrainingAction } from '../action-comparison';
import type { ArtisanAction } from '../data/artisan';
import { resourceRecipesForCharacter } from '../data/resource-recipes';
import { useCalculatorData } from '../gamedata/calculator-data';
import { findSkillId, skillProgress } from '../data/skills';
import { levelForXp, xpAtLevel, xpTableSource } from '../data/xp-table';
import { mergePlanningInventory, type Inventory } from '../resource-planner';
import type { DecodedSave } from '../schemas/save';

const skills = ['Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Woodcutting', 'Mining'] as const;
type ComparisonSkill = (typeof skills)[number];
type Route = ReturnType<typeof compareTrainingAction>;
type GatheringRoute = ReturnType<typeof compareGatheringAction>;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const upperLevel = xpTableSource.levelCap;
const examples = {
  Smithing: { level: 35, first: 'CopperPlatebody', second: 'SteelPlatebody' },
  Woodcutting: { level: 25, first: 'oak-tree', second: 'willow-tree' },
  Mining: { level: 10, first: 'CopperOre', second: 'IronOre' },
};

type Props = {
  save: DecodedSave | null;
  inventoryOverrides: Inventory;
  formatDuration: (seconds: number) => string;
};

function GatheringResults({ routes: [first, second], skill, formatDuration }: {
  routes: [GatheringRoute, GatheringRoute];
  skill: 'Woodcutting' | 'Mining';
  formatDuration: Props['formatDuration'];
}) {
  const completion = skill === 'Woodcutting' ? 'cut' : 'break';
  const seconds = (value: number) => `${number.format(value)} s`;
  const metrics: { label: string; value: (row: GatheringRoute) => string }[] = [
    { label: 'Required level', value: ({ action }) => number.format(action.requiredLevel) },
    {
      label: skill === 'Woodcutting' ? 'Base health' : 'Break chance per hit',
      value: ({ action }) => 'health' in action ? number.format(action.health) : `${number.format(action.breakChance * 100)}%`,
    },
    { label: 'Time per hit', value: (row) => seconds(row.secondsPerHit) },
    { label: `Expected hits per ${completion}`, value: (row) => number.format(row.expectedHits) },
    { label: `Average time per ${completion}`, value: (row) => seconds(row.intervalSeconds) },
    { label: `XP per ${completion}`, value: (row) => number.format(row.plan.effectiveXpPerAction) },
    { label: 'XP per hour', value: (row) => number.format(row.plan.xpPerHour) },
    { label: `${skill === 'Woodcutting' ? 'Cuts' : 'Breaks'} to goal`, value: (row) => number.format(row.plan.actions) },
    { label: 'Gathering time to goal', value: (row) => formatDuration(row.plan.trainingSeconds) },
    { label: 'Expected primary yield', value: ({ plan }) => plan.products.map(({ produced, itemName }) =>
      `${number.format(produced)} ${itemName}`).join(', ') },
  ];
  if (skill === 'Mining') metrics.splice(4, 0, {
    label: 'Maximum hits per break',
    value: ({ action }) => 'hitTiming' in action ? number.format(action.hitTiming.maximumHits) : '—',
  });
  const difference = first.plan.trainingSeconds - second.plan.trainingSeconds;
  const prerequisites = [...new Set([...first.prerequisites, ...second.prerequisites])];
  return <section className="planner-checklist">
    <h2>Comparison</h2>
    <p className="planner-note">{skill === 'Woodcutting'
      ? 'Average cut times use tree health and the selected Woodcutting bonuses.'
      : 'Average break times use each rock’s base hit interval, break chance, and maximum hits.'}</p>
    <div className="planner-table-wrap"><table className="planner-table comparison-table">
      <thead><tr><th scope="col">Measure</th><th scope="col">{first.action.name}</th><th scope="col">{second.action.name}</th></tr></thead>
      <tbody>{metrics.map(({ label, value }) => <tr key={label}>
        <th scope="row">{label}</th><td>{value(first)}</td><td>{value(second)}</td>
      </tr>)}</tbody>
    </table></div>
    {prerequisites.length > 0 && <ul className="planner-warning">{prerequisites.map((note) => <li key={note}>{note}</li>)}</ul>}
    {first.plan.remainingXp === 0 ? <p className="planner-note">The starting XP already meets the goal.</p>
      : prerequisites.length === 0 && difference !== 0 && <p className="comparison-verdict">
        {difference < 0 ? first.action.name : second.action.name} saves {formatDuration(Math.abs(difference))} in modeled gathering time.
      </p>}
  </section>;
}

function RouteDetails({ route, skill, formatDuration }: {
  route: Route;
  skill: ComparisonSkill;
  formatDuration: Props['formatDuration'];
}) {
  return <section className="planner-checklist comparison-route">
    <h2>{route.action.name}</h2>
    {route.prerequisites.length > 0 && <ul className="planner-warning">
      {route.prerequisites.map((note) => <li key={note}>{note}</li>)}
    </ul>}
    {route.plan.external.length > 0 && <p className="planner-warning">
      Source separately · {route.plan.external.map(({ itemName, external }) => `${number.format(external)} ${itemName}`).join(', ')}.
    </p>}
    {route.plan.currencies.map((cost) => <p key={cost.id} className={cost.shortage > 0n ? 'planner-warning' : 'planner-note'}>
      {number.format(cost.amount)} {cost.name} in purchases
      {cost.shortage > 0n ? ` · ${number.format(cost.shortage)} short` : cost.available === null ? ' · wallet balance unavailable' : ''}
    </p>)}
    <h3>Materials</h3>
    {route.plan.items.length ? <div className="planner-table-wrap"><table className="planner-table">
      <thead><tr><th scope="col">Item</th><th scope="col">Needed</th><th scope="col">From stock</th><th scope="col">Still needed</th></tr></thead>
      <tbody>{route.plan.items.filter((item) => item.quantity > 0).map((item) => <tr key={item.itemId}>
        <th scope="row">{item.itemName}</th><td>{number.format(item.quantity)}</td><td>{number.format(item.allocated)}</td>
        <td>{number.format(item.quantity - item.allocated)}</td>
      </tr>)}</tbody>
    </table></div> : <p className="planner-note">No materials needed.</p>}
    {route.plan.steps.length > 0 && <>
      <h3>Preparation steps</h3>
      <ul className="planner-skill-totals">{route.plan.steps.map(({ recipe, batches, seconds }, index) => <li key={`${recipe.id}:${index}`}>
        {recipe.name} · {number.format(batches)} {recipe.kind === 'purchase' ? 'purchases' : `actions · ${formatDuration(seconds)}`}
      </li>)}</ul>
    </>}
    {route.preparationXp > 0 && <p className="planner-note">{number.format(route.preparationXp)} {skill} XP from preparation.</p>}
    {route.products.some(({ quantity }) => quantity > 0) && <p className="planner-note">
      Made during training · {route.products.map(({ itemName, quantity }) => `${number.format(quantity)} ${itemName}`).join(', ')}.
    </p>}
  </section>;
}

function CompareSkill({ skill, save, inventoryOverrides, formatDuration }: Props & { skill: ComparisonSkill }) {
  const gathering = skill === 'Woodcutting' || skill === 'Mining';
  const { calculators } = useCalculatorData();
  const actions = calculators[skill].actions;
  const artisanActions = actions.filter((action): action is ArtisanAction => 'steps' in action);
  const candidates = actions.filter(({ baseXp }) => baseXp > 0);
  const example = skill === 'Smithing' || gathering ? examples[skill] : undefined;
  const [firstId, setFirstId] = useState(() => example?.first ?? candidates[0].id);
  const [secondId, setSecondId] = useState(() => example?.second ?? candidates[1].id);
  const [query, setQuery] = useState('');
  const [startLevel, setStartLevel] = useState('');
  const [targetLevel, setTargetLevel] = useState('90');
  const [useBank, setUseBank] = useState(true);
  const [useImportedBonuses, setUseImportedBonuses] = useState(true);
  const [creditPreparationXp, setCreditPreparationXp] = useState(true);
  const [xpBonus, setXpBonus] = useState('0');
  const [stepSkip, setStepSkip] = useState('0');
  const progress = save ? skillProgress(save.skills, skill) : null;
  const fallbackLevel = progress?.level ?? example?.level ?? 1;
  const recipes = useMemo(() => gathering ? [] : resourceRecipesForCharacter(save, true, calculators), [save, gathering, calculators]);
  const inventory = useMemo(() => mergePlanningInventory(save?.bank.items, inventoryOverrides, useBank),
    [save, inventoryOverrides, useBank]);
  const currencyBalances = useBank && save ? { GoldPieces: save.gp.startsWith('-') ? 0n : BigInt(save.gp) } : undefined;
  const starting = startLevel === '' ? fallbackLevel : Number(startLevel);
  const target = Number(targetLevel);
  const bonus = Number(xpBonus);
  const skipping = Number(stepSkip);
  let routes: Route[] = [];
  let gatheringRoutes: GatheringRoute[] = [];
  let error: string | undefined;
  try {
    if ([starting, target].some((level) => !Number.isInteger(level) || level < 1 || level > upperLevel)) {
      throw new RangeError(`Enter whole levels from 1 to ${upperLevel}.`);
    }
    if (!Number.isFinite(bonus) || bonus < 0 || bonus > 1000 || !Number.isFinite(skipping) || skipping < 0 || skipping > 100) {
      throw new RangeError('Enter an XP bonus from 0 to 1,000% and a step-skip chance from 0 to 100%.');
    }
    const currentXp = startLevel === '' && progress ? progress.xp : xpAtLevel(starting);
    const targetXp = xpAtLevel(target);
    const skillLevels = Object.fromEntries((save?.skills ?? []).flatMap((row) => {
      const id = findSkillId(row.name);
      return id ? [[id, row.level ?? levelForXp(row.xp)]] : [];
    }));
    skillLevels[skill] = starting;
    for (const id of [firstId, secondId]) {
      const action = candidates.find((candidate) => candidate.id === id);
      if (!action) throw new RangeError('Select two actions to compare.');
      if ('steps' in action) {
        routes.push(compareTrainingAction({
          skill, action, skillActions: artisanActions, currentXp, targetXp, recipes,
          inventory, skillLevels, currencyBalances, xpBonusPercent: bonus, stepSkipPercent: skipping, creditPreparationXp,
        }));
      } else {
        gatheringRoutes.push(compareGatheringAction({
          action, save, useImportedBonuses, currentLevel: starting, currentXp, targetXp, xpBonusPercent: bonus,
        }));
      }
    }
  } catch (caught) {
    if (!(caught instanceof RangeError)) throw caught;
    error = caught.message;
  }

  const terms = query.trim().toLowerCase().split(/\s+/);
  const recipeSelect = (label: string, value: string, onChange: (id: string) => void) => <label>
    <span className="field-label">{label}</span>
    <span className="select-wrap target-select database-select"><select value={value} onChange={(event) => onChange(event.target.value)}>
      {candidates.filter((action) => action.id === value ||
        terms.every((term) => `${action.name} ${'recipeGroup' in action ? action.recipeGroup : ''}`.toLowerCase().includes(term)))
        .map(({ id, name, requiredLevel }) => <option key={id} value={id}>{name} · level {requiredLevel}</option>)}
    </select><ChevronDown size={16} aria-hidden="true" /></span>
  </label>;
  const metrics: { label: string; value: (route: Route) => string }[] = [
    { label: 'Base requirement', value: (row) => row.action.hasLevelRequirement ? `Level ${row.action.requiredLevel}` : 'See prerequisites' },
    { label: 'XP per training batch', value: (row) => number.format(row.stocked.effectiveXpPerAction) },
    { label: 'XP per hour crafting', value: (row) => number.format(row.stocked.xpPerHour) },
    { label: 'Training batches for this route', value: (row) => number.format(row.batches) },
    { label: 'Gathering time', value: (row) => formatDuration(row.gatheringSeconds) },
    { label: 'Ingredient prep time', value: (row) => formatDuration(row.prepCraftSeconds) },
    { label: 'Training craft time', value: (row) => formatDuration(row.craftSeconds) },
    { label: 'Total modeled active time', value: (row) => formatDuration(row.totalSeconds) },
    { label: 'Craft time if all materials are stocked', value: (row) => formatDuration(row.stocked.trainingSeconds) },
  ];
  const [first, second] = routes;
  const complete = (route: Route) => route.prerequisites.length === 0 && route.plan.external.length === 0
    && route.plan.currencies.every(({ available, shortage }) => available !== null && shortage === 0n);
  const bothComplete = first && second && complete(first) && complete(second);
  const difference = first && second ? first.totalSeconds - second.totalSeconds : 0;

  return <>
    <section className="settings-section comparison-setup">
      <div className="comparison-fields">
        <label><span className="field-label">STARTING LEVEL</span><span className="number-input-wrap">
          <input type="number" min="1" max={upperLevel} placeholder={String(fallbackLevel)} value={startLevel}
            onChange={(event) => setStartLevel(event.target.value)} />
        </span></label>
        <label><span className="field-label">TARGET LEVEL</span><span className="number-input-wrap">
          <input type="number" min="1" max={upperLevel} value={targetLevel} onChange={(event) => setTargetLevel(event.target.value)} />
        </span></label>
      </div>
      <p className="planner-note">{startLevel !== '' ? 'Manual starting level uses the XP at the start of that level.'
        : progress ? `Using imported level ${progress.level} and ${number.format(progress.xp)} XP.` : `Using example starting level ${fallbackLevel}. Enter your current level to change it.`}</p>
      <label><span className="field-label">{gathering ? 'FILTER ACTIONS' : 'FILTER RECIPES'}</span>
        <span className="search-input-wrap"><input type="search" value={query} placeholder={skill === 'Woodcutting' ? 'e.g. oak' : skill === 'Mining' ? 'e.g. ore' : 'Search recipes'} onChange={(event) => setQuery(event.target.value)} /></span>
      </label>
      <div className="comparison-fields">
        {recipeSelect(gathering ? 'FIRST ACTION' : 'FIRST RECIPE', firstId, setFirstId)}
        {recipeSelect(gathering ? 'SECOND ACTION' : 'SECOND RECIPE', secondId, setSecondId)}
      </div>
      {skill === 'Woodcutting' && <label className="planner-toggle">
        <input type="checkbox" checked={useImportedBonuses} onChange={(event) => setUseImportedBonuses(event.target.checked)} /> Apply supported imported Woodcutting bonuses
      </label>}
      {!gathering && <>
        <label className="planner-toggle"><input type="checkbox" checked={useBank} onChange={(event) => setUseBank(event.target.checked)} /> Use imported bank and wallet</label>
        <label className="planner-toggle"><input type="checkbox" checked={creditPreparationXp} onChange={(event) => setCreditPreparationXp(event.target.checked)} /> Count {skill} XP from ingredient preparation</label>
      </>}
      <details className="comparison-modifiers"><summary>{gathering ? 'XP modifiers' : 'Crafting modifiers'}</summary>
        <div className="comparison-fields">
          <label><span className="field-label">XP BONUS (%)</span><span className="number-input-wrap">
            <input type="number" min="0" max="1000" step="any" value={xpBonus} onChange={(event) => setXpBonus(event.target.value)} />
          </span></label>
          {!gathering && <label><span className="field-label">STEP SKIP CHANCE (%)</span><span className="number-input-wrap">
            <input type="number" min="0" max="100" step="any" value={stepSkip} onChange={(event) => setStepSkip(event.target.value)} />
          </span></label>}
        </div>
      </details>
    </section>
    {error && <p className="planner-checklist planner-warning" role="alert">{error}</p>}
    {gathering && gatheringRoutes[0] && gatheringRoutes[1] && <GatheringResults
      routes={[gatheringRoutes[0], gatheringRoutes[1]]} skill={skill} formatDuration={formatDuration} />}
    {first && second && <>
      <section className="planner-checklist">
        <h2>Comparison</h2>
        <p className="planner-note">Each route starts with the same stock, including manual inventory overrides. Mining uses base rates. Times exclude unlocks and supplies sourced separately.</p>
        <div className="planner-table-wrap"><table className="planner-table comparison-table">
          <thead><tr><th scope="col">Measure</th><th scope="col">{first.action.name}</th><th scope="col">{second.action.name}</th></tr></thead>
          <tbody>{metrics.map(({ label, value }) => <tr key={label}>
            <th scope="row">{label}</th><td>{value(first)}</td><td>{value(second)}</td>
          </tr>)}</tbody>
        </table></div>
        {first.stocked.remainingXp === 0 ? <p className="planner-note">The starting XP already meets the goal.</p>
          : bothComplete && difference !== 0 ? <p className="comparison-verdict">{difference < 0 ? first.action.name : second.action.name} saves {formatDuration(Math.abs(difference))} in modeled active time.</p>
          : !bothComplete && <p className="planner-warning">Check the requirements, currencies, and missing sources below before comparing total times.</p>}
      </section>
      <div className="comparison-routes">
        <RouteDetails route={first} skill={skill} formatDuration={formatDuration} />
        <RouteDetails route={second} skill={skill} formatDuration={formatDuration} />
      </div>
    </>}
  </>;
}

export default function ActionComparisonView(props: Props) {
  const [skill, setSkill] = useState<ComparisonSkill>('Smithing');
  return <div className="content-wrap">
    <section className="page-heading dashboard-heading">
      <div className="heading-icon"><ListChecks size={21} /></div>
      <div><h1>Action comparison</h1><p className="heading-subtitle">Compare two actions for the same level goal.</p></div>
      <label className="calculator-skill-picker"><span className="field-label">SKILL</span>
        <span className="select-wrap target-select"><select value={skill} onChange={(event) => setSkill(event.target.value as ComparisonSkill)}>
          {skills.map((name) => <option key={name}>{name}</option>)}
        </select><ChevronDown size={16} aria-hidden="true" /></span>
      </label>
    </section>
    <CompareSkill key={skill} skill={skill} {...props} />
  </div>;
}
