// Pieces of the combat simulator page: the loadout ladder, the danger meter, the gear grid and the result lists.
// All of them only display what the combat worker sends back; none of them compute fights.

import { AlertTriangle, Check, ShieldAlert, Swords } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Catalog, Detail, Improvements, LoadoutCard, OverviewRow, QuickLoadout } from '../combat/engine';
import type { Goal } from '../combat/estimate';
import type { Setup } from '../combat/fighter';
import type { SimSummary } from '../combat/simulate';
import { GameIcon, IconLabel } from './GameIcon';
import { formatHours } from './progress-ui';

// ---- Formatting -------------------------------------------------------------------------------------------------

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatRate(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export const formatWhole = (value: number) => (Number.isFinite(value) ? whole.format(value) : '—');

export function formatGp(value: number): string {
  const size = Math.abs(value);
  if (size >= 1e6) return `${(value / 1e6).toFixed(size >= 1e7 ? 1 : 2)}M`;
  if (size >= 1e4) return `${(value / 1e3).toFixed(size >= 1e5 ? 0 : 1)}k`;
  return whole.format(value);
}

export const formatPercent = (value: number, digits = 0) => `${(value * 100).toFixed(digits)}%`;

export function formatDuration(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return '—';
  if (hours <= 0) return 'now';
  if (hours < 1 / 60) return 'under a minute';
  return formatHours(hours * 3_600_000);
}

export function goalUnit(goal: Goal, dungeon: boolean): string {
  if (goal.kind === 'runs') return dungeon ? 'runs/h' : 'kills/h';
  if (goal.kind === 'gp') return 'GP/h';
  return goal.skill === 'All' ? 'XP/h' : `${goal.skill} XP/h`;
}

export function formatGoal(value: number, goal: Goal): string {
  if (goal.kind === 'gp') return formatGp(value);
  if (goal.kind === 'xp') return formatWhole(value);
  return formatRate(value);
}

export const nameOf = (catalog: Catalog, id: string | null | undefined) => (id ? catalog.names[id] ?? id.replace(/([a-z])([A-Z])/g, '$1 $2') : '—');

export function weaponLine(catalog: Catalog, setup: Setup): string {
  const weapon = setup.equipment.Weapon ? nameOf(catalog, setup.equipment.Weapon) : 'Unarmed';
  const extra = setup.spell ? nameOf(catalog, setup.spell) : setup.equipment.Ammo ? nameOf(catalog, setup.equipment.Ammo) : null;
  return extra ? `${weapon} + ${extra}` : weapon;
}

// ---- The ladder: live, best from bank, farm a bit, best in slot ----------------------------------------------------

export function LoadoutLadder({ cards, catalog, goal, dungeon, selected, onSelect }: {
  cards: LoadoutCard[];
  catalog: Catalog;
  goal: Goal;
  dungeon: boolean;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const top = Math.max(...cards.map((card) => card.value), 1e-9);
  const live = cards.find((card) => card.key === 'live');
  return <div className="cbt-ladder" role="tablist" aria-label="Loadouts to compare">
    {cards.map((card) => {
      const change = live && card.key !== 'live' && live.value > 0 ? card.value / live.value - 1 : null;
      const danger = card.sim.deathsPerHour > 0 || card.sim.problems.length > 0;
      return <button key={card.key} type="button" role="tab" aria-selected={card.key === selected}
        className={`cbt-rung cbt-rung-${card.key}${card.key === selected ? ' selected' : ''}`} onClick={() => onSelect(card.key)}>
        <span className="cbt-rung-title">{card.title}</span>
        <span className="cbt-rung-value">{formatGoal(card.value, goal)}<small>{goalUnit(goal, dungeon)}</small></span>
        <span className="cbt-rung-bar" aria-hidden="true"><span style={{ width: `${Math.max(1.5, (card.value / top) * 100)}%` }} /></span>
        <span className="cbt-rung-weapon">{weaponLine(catalog, card.setup)}</span>
        <span className="cbt-rung-note">
          {danger ? <em className="cbt-bad">{card.sim.problems[0] ?? `Dies ${formatRate(card.sim.deathsPerHour)} times an hour`}</em>
            : change !== null ? <em className={change >= 0.005 ? 'cbt-good' : change <= -0.005 ? 'cbt-bad' : ''}>{change >= 0 ? '+' : ''}{formatPercent(change, Math.abs(change) < 0.1 ? 1 : 0)} on live</em>
              : card.note}
        </span>
        {card.toGet.length > 0 && <span className="cbt-rung-get">{card.toGet.length === 1 ? '1 item to get' : `${card.toGet.length} items to get`}</span>}
      </button>;
    })}
  </div>;
}

// ---- Danger meter -------------------------------------------------------------------------------------------------

/** Your hit points as a bar: where auto-eat leaves you, and how much of that the biggest hit takes. */
export function DangerMeter({ sim, catalog }: { sim: SimSummary; catalog: Catalog }) {
  const maxHp = Math.max(1, sim.maxHp);
  const left = sim.hpAtAutoEat;
  const hit = sim.biggestHit;
  const margin = left - hit;
  const deaths = sim.deathsPerHour > 0;
  const level = deaths || margin <= 0 ? 'danger' : margin < maxHp * 0.08 ? 'close' : 'safe';
  const leftPct = (Math.min(left, maxHp) / maxHp) * 100;
  const hitPct = (Math.min(hit, maxHp) / maxHp) * 100;
  const by = sim.biggestHitBy ? nameOf(catalog, sim.biggestHitBy) : 'the enemy';
  return <div className={`cbt-danger cbt-danger-${level}`}>
    <div className="cbt-danger-copy">
      {level === 'safe' ? <Check size={15} aria-hidden="true" /> : <ShieldAlert size={15} aria-hidden="true" />}
      <p>
        <strong>{level === 'danger' ? (deaths ? `Dies ${formatRate(sim.deathsPerHour)} times an hour` : 'Can die') : level === 'close' ? 'Close call' : 'Safe'}</strong>
        {' '}Biggest hit {formatWhole(hit)} from {by}, against {formatWhole(left)} HP left at auto-eat
        {margin > 0 ? <> ({formatWhole(margin)} HP to spare).</> : <> ({formatWhole(-margin)} HP short).</>}
      </p>
    </div>
    <div className="cbt-danger-bar" role="img" aria-label={`Biggest hit ${hit} against ${left} of ${maxHp} hit points`}>
      <span className="cbt-danger-hp" style={{ width: `${leftPct}%` }} />
      <span className="cbt-danger-hit" style={{ left: `${Math.max(0, leftPct - hitPct)}%`, width: `${Math.min(hitPct, 100)}%` }} />
      <span className="cbt-danger-eat" style={{ left: `${leftPct}%` }} />
    </div>
    <div className="cbt-danger-scale" aria-hidden="true"><span>0</span><span>Auto-eat at {formatWhole(left)}</span><span>{formatWhole(maxHp)} HP</span></div>
  </div>;
}

// ---- Gear -------------------------------------------------------------------------------------------------------

export function GearGrid({ setup, catalog, highlight }: { setup: Setup; catalog: Catalog; highlight?: string | null }) {
  const rows = Math.max(...catalog.slots.map((slot) => slot.y)) + 1;
  const stance = catalog.stances.find((entry) => entry.id === setup.stance);
  return <div className="cbt-gear">
    <div className="cbt-gear-grid" style={{ gridTemplateRows: `repeat(${rows}, auto)` }}>
      {catalog.slots.map((slot) => {
        const item = setup.equipment[slot.id];
        return <div key={slot.id} className={`cbt-slot${item ? '' : ' empty'}${highlight === slot.id ? ' changed' : ''}`}
          style={{ gridColumn: slot.x + 1, gridRow: slot.y + 1 }}>
          <span>{slot.label}</span>
          <strong title={item ? nameOf(catalog, item) : undefined}>{item ? nameOf(catalog, item) : 'Empty'}</strong>
          <GameIcon id={item} size={28} className="cbt-slot-icon" />
        </div>;
      })}
    </div>
    <dl className="cbt-kit">
      <div><dt>Stance</dt><dd>{stance ? `${stance.name} (${stance.style})` : '—'}</dd></div>
      {setup.spell && <div><dt>Spell</dt><dd>{nameOf(catalog, setup.spell)}</dd></div>}
      {setup.imbuement && <div><dt>Imbuement</dt><dd>{nameOf(catalog, setup.imbuement)}</dd></div>}
      <div><dt>Prayers</dt><dd>{setup.prayers.length ? setup.prayers.map((prayer) => nameOf(catalog, prayer)).join(', ') : 'None'}</dd></div>
      <div><dt>Potion</dt><dd>{setup.potion ? nameOf(catalog, setup.potion) : 'None'}</dd></div>
      <div><dt>Utilities</dt><dd>{setup.utilities.length ? setup.utilities.map((tool) => nameOf(catalog, tool)).join(', ') : 'None'}</dd></div>
      <div><dt>Food</dt><dd>{setup.food ? nameOf(catalog, setup.food) : 'None'}</dd></div>
    </dl>
  </div>;
}

// ---- Numbers for one loadout ---------------------------------------------------------------------------------------

function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'good' | 'bad' | 'warn' }) {
  return <div className={`cbt-stat${tone ? ` ${tone}` : ''}`}>
    <dt>{label}</dt>
    <dd>{value}{note && <small>{note}</small>}</dd>
  </div>;
}

export function LoadoutNumbers({ sim, setup, catalog, dungeon, enemyCount }: { sim: SimSummary; setup: Setup; catalog: Catalog; dungeon: boolean; enemyCount: number }) {
  const owned = (item: string) => catalog.owned[item] ?? 0;
  const food = sim.foodPerHour > 0 ? setup.food : null;
  const xp = Object.entries(sim.xpPerHour).filter(([, value]) => value > 0.5).sort((a, b) => b[1] - a[1]);
  const used = Object.entries(sim.usedPerHour).filter(([, value]) => value > 0.01).sort((a, b) => b[1] - a[1]);
  const damage = Object.entries(sim.damageBySource).filter(([, value]) => value > 0.5).sort((a, b) => b[1] - a[1]);
  const totalDamage = damage.reduce((sum, [, value]) => sum + value, 0);
  return <div className="cbt-numbers">
    <dl className="cbt-stats">
      {dungeon ? <Stat label="Runs per hour" value={formatRate(sim.runsPerHour)} note={`${formatDuration(sim.secondsPerRun / 3600)} a run`} />
        : <Stat label="Kills per hour" value={formatRate(sim.killsPerHour)} note={`${formatRate(sim.killSeconds)} s a kill`} />}
      {dungeon && <Stat label="Kills per hour" value={formatRate(sim.killsPerHour)} note={`${enemyCount} enemies a run`} />}
      <Stat label="Your hit chance" value={formatPercent(sim.hitChance, 1)} note={`Hits ${formatWhole(sim.minHit)}–${formatWhole(sim.maxHit)}`} />
      <Stat label="Enemy hit chance" value={formatPercent(sim.enemyHitChance, 1)} note={`Max hit ${formatWhole(sim.enemyMaxHit)}`} />
      <Stat label="HP lost per hour" value={formatWhole(sim.damageTakenPerHour)} note={`${formatWhole(sim.maxHp)} max HP`} />
      <Stat label="Food per hour" value={formatRate(sim.foodPerHour)} tone={sim.foodPerHour > 0 && food && owned(food) < sim.foodPerHour ? 'warn' : undefined}
        note={food ? `${formatWhole(owned(food))} in bank: lasts ${formatDuration(owned(food) / sim.foodPerHour)}` : `${formatWhole(sim.healPerFood)} HP each`} />
      <Stat label="Deaths per hour" value={formatRate(sim.deathsPerHour)} tone={sim.deathsPerHour > 0 ? 'bad' : 'good'} />
      <Stat label="Prayer points per hour" value={formatWhole(sim.prayerPointsPerHour)} />
      <Stat label="Net GP per hour" value={formatGp(sim.gpPerHour)} tone={sim.gpPerHour < 0 ? 'bad' : undefined} note={`Drops ${formatGp(sim.dropsGpPerHour)}, less what you use`} />
      {sim.slayerCoinsPerHour > 0 && <Stat label="Slayer coins per hour" value={formatWhole(sim.slayerCoinsPerHour)} />}
    </dl>
    <div className="cbt-columns">
      <section>
        <h3>XP per hour</h3>
        {xp.length === 0 ? <p className="unlock-empty">No XP.</p> : <ul className="cbt-bars">
          {xp.map(([skill, value]) => <li key={skill}><span>{skill}</span><strong>{formatWhole(value)}</strong>
            <i style={{ width: `${(value / xp[0][1]) * 100}%` }} /></li>)}
        </ul>}
      </section>
      <section>
        <h3>Used per hour</h3>
        {used.length === 0 ? <p className="unlock-empty">Nothing is used up.</p> : <table className="cbt-table compact">
          <thead><tr><th>Item</th><th>Per hour</th><th>In bank</th><th>Lasts</th></tr></thead>
          <tbody>{used.map(([item, value]) => {
            const have = owned(item);
            const hours = value > 0 ? have / value : null;
            return <tr key={item}><td><IconLabel id={item}>{nameOf(catalog, item)}</IconLabel></td><td>{formatRate(value)}</td><td>{formatWhole(have)}</td>
              <td className={hours !== null && hours < 1 ? 'cbt-bad' : hours !== null && hours < 4 ? 'cbt-warn' : ''}>{formatDuration(hours)}</td></tr>;
          })}</tbody>
        </table>}
      </section>
      <section>
        <h3>Where the damage comes from</h3>
        {damage.length === 0 ? <p className="unlock-empty">You take no damage.</p> : <ul className="cbt-bars damage">
          {damage.map(([source, value]) => <li key={source}><span>{nameOf(catalog, source)}</span><strong>{formatPercent(value / totalDamage)}</strong>
            <i style={{ width: `${(value / damage[0][1]) * 100}%` }} /></li>)}
        </ul>}
      </section>
    </div>
    {(sim.unsimulated.length > 0 || sim.timedOut) && <p className="cbt-footnote"><AlertTriangle size={11} aria-hidden="true" />
      {sim.timedOut ? 'The simulation stopped early, so these numbers are rougher. ' : ''}
      {sim.unsimulated.length > 0 && <>Not simulated yet: {sim.unsimulated.join(', ')}.</>}</p>}
  </div>;
}

/** How long for N runs, or what N hours gets you. */
export function TimeCalculator({ sim, dungeon, catalog }: { sim: SimSummary; dungeon: boolean; catalog: Catalog }) {
  const [runs, setRuns] = useState('100');
  const [hours, setHours] = useState('8');
  const n = Math.max(0, Number(runs) || 0);
  const h = Math.max(0, Number(hours) || 0);
  const perHour = dungeon ? sim.runsPerHour : sim.killsPerHour;
  const xp = Object.values(sim.xpPerHour).reduce((sum, value) => sum + value, 0);
  const food = Object.entries(sim.usedPerHour).sort((a, b) => b[1] - a[1])[0];
  return <div className="cbt-time">
    <label>
      <span className="field-label">How long for</span>
      <span className="number-input-wrap"><input type="number" min={0} value={runs} onChange={(event) => setRuns(event.target.value)} /><span>{dungeon ? 'runs' : 'kills'}</span></span>
      <strong>{perHour > 0 ? formatDuration(n / perHour) : 'Never'}</strong>
    </label>
    <label>
      <span className="field-label">What you get in</span>
      <span className="number-input-wrap"><input type="number" min={0} value={hours} onChange={(event) => setHours(event.target.value)} /><span>hours</span></span>
      <strong>{formatWhole(perHour * h)} {dungeon ? 'runs' : 'kills'}, {formatGp(xp * h)} XP, {formatGp(sim.gpPerHour * h)} GP
        {food ? <small>Uses {formatWhole(food[1] * h)} {nameOf(catalog, food[0])}</small> : null}</strong>
    </label>
  </div>;
}

// ---- Piece by piece and other choices ---------------------------------------------------------------------------

/** Simulated over estimated rate for one loadout, kept within reason so a bad estimate cannot run away. */
function calibration(simulated: number, estimated: number): number {
  if (!(simulated > 0) || !(estimated > 0)) return 1;
  return Math.min(2, Math.max(0.5, simulated / estimated));
}

export function PieceByPiece({ detail, catalog, goal, dontUse, onToggleDontUse }: {
  detail: Detail;
  catalog: Catalog;
  goal: Goal;
  dontUse: string[];
  onToggleDontUse: (item: string) => void;
}) {
  const top = Math.max(...detail.pieces.map((piece) => piece.value - piece.without), 1e-9);
  // The search ranks with the quick estimate; scale it so the numbers line up with this loadout's simulation.
  const scale = calibration(detail.value, detail.pieces[0]?.value ?? 0);
  return <table className="cbt-table cbt-pieces">
    <thead><tr><th>Slot</th><th>Item</th><th>Adds</th><th><span className="visually-hidden">Don't use</span></th></tr></thead>
    <tbody>{detail.pieces.map((piece) => {
      const gain = piece.value - piece.without;
      const share = piece.value > 0 ? gain / piece.value : 0;
      return <tr key={`${piece.id}:${piece.choice}`}>
        <td className="cbt-muted">{piece.label}</td>
        <td><IconLabel id={piece.choice}>{nameOf(catalog, piece.choice)}</IconLabel></td>
        <td className="cbt-adds">
          {piece.needed ? <span className="cbt-needed">Needed</span> : <>
            <span className="cbt-adds-bar" aria-hidden="true"><i style={{ width: `${Math.max(0, gain / top) * 100}%` }} /></span>
            <span>{gain >= 0 ? '+' : ''}{formatGoal(gain * scale, goal)} <small>{formatPercent(share, Math.abs(share) < 0.1 ? 1 : 0)}</small></span>
          </>}
        </td>
        <td><button type="button" className="cbt-chip-button" onClick={() => onToggleDontUse(piece.choice)}>
          {dontUse.includes(piece.choice) ? 'Allow' : "Don't use"}</button></td>
      </tr>;
    })}</tbody>
  </table>;
}

export function SlotChoices({ detail, catalog, goal, onTry, busy }: {
  detail: Detail;
  catalog: Catalog;
  goal: Goal;
  onTry: (id: string, choice: string | null) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState<string | null>(detail.choices[0]?.id ?? null);
  if (detail.choices.length === 0) return <p className="unlock-empty">Nothing else fits these slots.</p>;
  const choice = detail.choices.find((entry) => entry.id === open) ?? detail.choices[0];
  const current = choice.options.find((option) => option.choice === choice.current);
  const base = current?.value ?? detail.value;
  const scale = calibration(detail.value, base);
  return <div className="cbt-choices">
    <div className="cbt-choice-tabs" role="tablist" aria-label="Slots">
      {detail.choices.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={entry.id === choice.id}
        className={entry.id === choice.id ? 'selected' : ''} onClick={() => setOpen(entry.id)}>{entry.label}</button>)}
    </div>
    <ul className="cbt-options">
      {choice.options.map((option) => {
        const isCurrent = option.choice === choice.current;
        const change = base > 0 ? option.value / base - 1 : 0;
        return <li key={option.choice ?? 'none'} className={isCurrent ? 'current' : ''}>
          <span><IconLabel id={option.choice}>{option.choice ? nameOf(catalog, option.choice) : 'Nothing'}{!option.safe && <em className="cbt-bad"> can die</em>}</IconLabel></span>
          <span className="cbt-option-value">{formatGoal(option.value * scale, goal)}{!isCurrent && <small className={change > 0.001 ? 'cbt-good' : change < -0.001 ? 'cbt-bad' : ''}>
            {change >= 0 ? '+' : ''}{formatPercent(change, 1)}</small>}</span>
          {isCurrent ? <span className="cbt-current-tag">In use</span>
            : <button type="button" className="cbt-chip-button" disabled={busy} onClick={() => onTry(choice.id, option.choice)}>Try</button>}
        </li>;
      })}
    </ul>
  </div>;
}

// ---- Other loadouts -------------------------------------------------------------------------------------------------

export function LoadoutList({ title, loadouts, catalog, goal, dungeon, onView, empty }: {
  title: string;
  loadouts: QuickLoadout[];
  catalog: Catalog;
  goal: Goal;
  dungeon: boolean;
  onView: (loadout: QuickLoadout) => void;
  empty: string;
}) {
  const top = Math.max(...loadouts.map((loadout) => loadout.value), 1e-9);
  return <section className="cbt-list">
    <h3>{title}</h3>
    {loadouts.length === 0 ? <p className="unlock-empty">{empty}</p> : <ul>
      {loadouts.map((loadout) => <li key={loadout.key}>
        <button type="button" onClick={() => onView(loadout)}>
          <span className="cbt-list-name">{loadout.title}<small>{loadout.title === weaponLine(catalog, loadout.setup) ? loadout.style : weaponLine(catalog, loadout.setup)}</small></span>
          <span className="cbt-list-value">
            {loadout.problems.length > 0 ? <em className="cbt-bad" title={loadout.problems.join(' ')}>{loadout.problems[0]}</em>
              : <>{formatGoal(loadout.value, goal)} <small>{goalUnit(goal, dungeon)}</small>{!loadout.safe && <em className="cbt-bad"> can die</em>}</>}
          </span>
          <span className="cbt-rung-bar" aria-hidden="true"><span style={{ width: `${Math.max(1, (Math.max(0, loadout.value) / top) * 100)}%` }} /></span>
        </button>
      </li>)}
    </ul>}
  </section>;
}

// ---- Drops ---------------------------------------------------------------------------------------------------------

export function DropsTable({ sim, catalog }: { sim: SimSummary; catalog: Catalog }) {
  const rows = Object.entries(sim.dropsPerHour).map(([item, count]) => ({ item, count, gp: count * (catalog.prices[item] ?? 0) }))
    .filter((row) => row.count > 0.0005).sort((a, b) => b.gp - a.gp || b.count - a.count);
  if (rows.length === 0) return <p className="unlock-empty">Nothing drops here.</p>;
  return <table className="cbt-table">
    <thead><tr><th>Item</th><th>Per hour</th><th>Every</th><th>GP per hour</th></tr></thead>
    <tbody>{rows.slice(0, 40).map((row) => <tr key={row.item}>
      <td><IconLabel id={row.item}>{nameOf(catalog, row.item)}</IconLabel></td>
      <td>{row.count >= 10 ? formatWhole(row.count) : formatRate(row.count)}</td>
      <td className="cbt-muted">{row.count >= 1 ? '—' : formatDuration(1 / row.count)}</td>
      <td>{row.gp > 0 ? formatGp(row.gp) : '—'}</td>
    </tr>)}</tbody>
    <tfoot><tr><td colSpan={3}>All drops</td><td>{formatGp(sim.dropsGpPerHour)}</td></tr></tfoot>
  </table>;
}

// ---- Improve this fight -------------------------------------------------------------------------------------------

export function ImprovePanel({ improve, catalog, goal, onOpenItem }: {
  improve: Improvements;
  catalog: Catalog;
  goal: Goal;
  onOpenItem: (id: string) => void;
}) {
  const [tab, setTab] = useState<'items' | 'levels' | 'unlocks' | 'path'>('items');
  const pct = (gain: number) => (improve.base > 0 ? ` (${formatPercent(gain / improve.base, gain / improve.base < 0.1 ? 1 : 0)})` : '');
  return <div className="cbt-improve">
    <div className="target-mode with-knowledge" role="tablist" aria-label="Ways to improve">
      <button type="button" role="tab" aria-selected={tab === 'items'} className={tab === 'items' ? 'selected' : ''} onClick={() => setTab('items')}>Items to get ({improve.items.length})</button>
      <button type="button" role="tab" aria-selected={tab === 'levels'} className={tab === 'levels' ? 'selected' : ''} onClick={() => setTab('levels')}>Levels ({improve.levels.length})</button>
      <button type="button" role="tab" aria-selected={tab === 'unlocks'} className={tab === 'unlocks' ? 'selected' : ''} onClick={() => setTab('unlocks')}>Gear you own ({improve.unlocks.length})</button>
      <button type="button" role="tab" aria-selected={tab === 'path'} className={tab === 'path' ? 'selected' : ''} onClick={() => setTab('path')}>Next by level ({improve.path.length})</button>
    </div>
    {tab === 'items' && (improve.items.length === 0 ? <p className="unlock-empty">Nothing you don't own would make this fight faster.</p> : <table className="cbt-table">
      <thead><tr><th>Item</th><th>Adds</th><th>Time to get</th><th>How</th></tr></thead>
      <tbody>{improve.items.map((entry) => <tr key={entry.item}>
        <td><IconLabel id={entry.item}><button type="button" className="cbt-link" onClick={() => onOpenItem(entry.item)}>{nameOf(catalog, entry.item)}</button><small className="cbt-muted"> {entry.slot}</small></IconLabel></td>
        <td className="cbt-good">+{formatGoal(entry.gain, goal)}<small>{pct(entry.gain)}</small></td>
        <td className={entry.status === 'locked' ? 'cbt-warn' : ''}>{entry.status === 'locked' ? 'Locked' : formatDuration(entry.hours)}</td>
        <td className="cbt-how">{entry.how}</td>
      </tr>)}</tbody>
    </table>)}
    {tab === 'levels' && (improve.levels.length === 0 ? <p className="unlock-empty">A few more combat levels would not change this fight much.</p> : <table className="cbt-table">
      <thead><tr><th>Skill</th><th>Level</th><th>Adds</th></tr></thead>
      <tbody>{improve.levels.map((entry) => <tr key={`${entry.skill}:${entry.to}`}>
        <td>{entry.skill}</td><td>{entry.from} → {entry.to}</td>
        <td className="cbt-good">+{formatGoal(entry.gain, goal)}<small>{pct(entry.gain)}</small></td>
      </tr>)}</tbody>
    </table>)}
    {tab === 'path' && (improve.path.length === 0 ? <p className="unlock-empty">No gear within {improve.pathLevels} levels of yours would make this fight faster.</p> : <>
      <p className="cbt-muted cbt-path-note">The next gear for each slot as your levels rise, up to {improve.pathLevels} levels ahead. Each step beats the steps
        before it, and what it adds is at the levels it needs, against your best loadout from the bank there.</p>
      <table className="cbt-table cbt-path">
        <thead><tr><th>Item</th><th>Needs</th><th>Adds</th><th>Time to get</th></tr></thead>
        {[...new Set(improve.path.map((entry) => entry.slot))].map((slot) => <tbody key={slot}>
          <tr className="cbt-path-slot"><th colSpan={4} scope="rowgroup">{slot}</th></tr>
          {improve.path.filter((entry) => entry.slot === slot).map((entry) => <tr key={entry.item}>
            <td><IconLabel id={entry.item} size={22}><button type="button" className="cbt-link" onClick={() => onOpenItem(entry.item)}>{nameOf(catalog, entry.item)}</button>
              <small className="cbt-path-how">{entry.how}</small></IconLabel></td>
            <td>{entry.needs.map((need) => `${need.skill} ${need.level}`).join(', ')}
              <small className="cbt-muted"> (you have {entry.needs.map((need) => catalog.levels[need.skill] ?? 1).join(', ')})</small></td>
            <td className="cbt-good">+{entry.base > 0 ? formatPercent(entry.gain / entry.base, entry.gain / entry.base < 0.1 ? 1 : 0) : formatGoal(entry.gain, goal)}
              {entry.previous && <small className="cbt-muted"> +{formatPercent(entry.overPrevious, entry.overPrevious < 0.1 ? 1 : 0)} on the {nameOf(catalog, entry.previous)}</small>}</td>
            <td className={entry.status === 'locked' ? 'cbt-warn' : ''}>{entry.status === 'owned' ? 'In your bank' : entry.status === 'locked' ? 'Locked' : formatDuration(entry.hours)}</td>
          </tr>)}
        </tbody>)}
      </table>
    </>)}
    {tab === 'unlocks' && (improve.unlocks.length === 0 ? <p className="unlock-empty">None of the gear in your bank that you can't wear yet would help here.</p> : <table className="cbt-table">
      <thead><tr><th>In your bank</th><th>Needs</th><th>Adds</th></tr></thead>
      <tbody>{improve.unlocks.map((entry) => <tr key={entry.item}>
        <td><IconLabel id={entry.item}><button type="button" className="cbt-link" onClick={() => onOpenItem(entry.item)}>{nameOf(catalog, entry.item)}</button></IconLabel></td>
        <td>{entry.skill} {entry.level} <small className="cbt-muted">(you have {catalog.levels[entry.skill] ?? 1})</small></td>
        <td className="cbt-good">+{formatGoal(entry.gain, goal)}</td>
      </tr>)}</tbody>
    </table>)}
  </div>;
}

// ---- Overview tabs: where to train, dungeons, slayer ----------------------------------------------------------------

export function OverviewTable({ rows, goal, tab, onOpen }: {
  rows: OverviewRow[];
  goal: Goal;
  tab: 'train' | 'dungeons' | 'slayer';
  onOpen: (row: OverviewRow) => void;
}) {
  const [showLocked, setShowLocked] = useState(false);
  const shown = rows.filter((row) => showLocked || row.unlocked);
  const top = Math.max(...shown.filter((row) => row.safe).map((row) => row.value), 1e-9);
  const hidden = rows.length - rows.filter((row) => row.unlocked).length;
  return <div className="cbt-overview">
    <table className="cbt-table cbt-overview-table">
      <thead><tr>
        <th>{tab === 'dungeons' ? 'Dungeon' : 'Enemy'}</th>
        {tab === 'slayer' ? <th>Task</th> : <th>{goal.kind === 'runs' ? (tab === 'dungeons' ? 'Runs/h' : 'Kills/h') : goalUnit(goal, tab === 'dungeons')}</th>}
        {tab === 'slayer' && <th>Kills/h</th>}
        <th>GP/h</th><th>XP/h</th><th>Biggest hit</th><th>Best loadout</th>
      </tr></thead>
      <tbody>{shown.map((row) => <tr key={`${row.kind}:${row.id}`} className={row.unlocked ? '' : 'locked'}>
        <td><IconLabel kind="Enemy" id={row.kind === 'enemy' ? row.id : null} size={24}><button type="button" className="cbt-link" onClick={() => onOpen(row)}>{row.name}</button>{row.area && <small className="cbt-muted"> {row.area}</small>}
          {!row.unlocked && <small className="cbt-warn"> locked</small>}</IconLabel></td>
        {tab === 'slayer' && row.task ? <td>{row.task.done}/{row.task.total} <small className="cbt-muted">{row.task.master}, {formatDuration(row.task.hoursLeft)} left</small></td>
          : <td className="cbt-overview-value"><span className="cbt-rung-bar" aria-hidden="true"><span style={{ width: `${row.safe ? Math.max(1, (row.value / top) * 100) : 0}%` }} /></span>
            {row.safe ? formatGoal(row.value, goal) : <em className="cbt-bad">can die</em>}</td>}
        {tab === 'slayer' && <td>{row.safe ? formatRate(row.runsPerHour) : <em className="cbt-bad">can die</em>}</td>}
        <td>{formatGp(row.gpPerHour)}</td>
        <td>{formatGp(row.xpPerHour)}</td>
        <td className={row.biggestHit >= row.hpAtAutoEat ? 'cbt-bad' : ''}>{formatWhole(row.biggestHit)} <small className="cbt-muted">/ {formatWhole(row.hpAtAutoEat)}</small></td>
        <td className="cbt-muted">{row.loadout}</td>
      </tr>)}</tbody>
    </table>
    {hidden > 0 && <button type="button" className="cbt-chip-button" onClick={() => setShowLocked(!showLocked)}>
      {showLocked ? 'Hide locked' : `Show ${hidden} locked`}</button>}
    <p className="cbt-footnote"><Swords size={11} aria-hidden="true" />A quick estimate with your own loadouts, no search. Open one for the full simulation.</p>
  </div>;
}
