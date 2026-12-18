import { ChevronDown, RotateCcw, Search, SlidersHorizontal, Swords, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  defaultOptions, MAX_LEVEL, type Analysis, type Catalog, type CombatOptions, type Detail, type OverviewRow, type PoolKind, type Target,
} from '../combat/engine';
import type { Goal, Preference } from '../combat/estimate';
import type { Setup } from '../combat/fighter';
import { CancelledError } from '../combat/protocol';
import { useCombatClient } from './use-combat-client';
import type { DontUseKind, StyleChoice } from '../combat/search';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import {
  DangerMeter, DropsTable, formatGoal, formatWhole, GearGrid, goalUnit, ImprovePanel, LoadoutLadder, LoadoutList, LoadoutNumbers,
  nameOf, OverviewTable, PieceByPiece, SlotChoices, TimeCalculator,
} from './combat-ui';
import { GameIcon } from './GameIcon';
import { SetupPanel } from './progress-ui';

type Tab = 'one' | 'train' | 'dungeons' | 'slayer';

interface CombatViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  /** From the address: `enemy:Harpy`, `dungeon:MurkwoodLair`, or an overview tab (`train`, `dungeons`, `slayer`). */
  route: string | null;
  onRoute: (detail: string | null) => void;
  onOpenItem: (id: string) => void;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'one', label: 'One fight' },
  { id: 'train', label: 'Where to train' },
  { id: 'dungeons', label: 'Dungeons' },
  { id: 'slayer', label: 'Slayer tasks' },
];

const GOALS: { value: string; label: string }[] = [
  { value: 'runs', label: 'Kills or runs per hour' },
  { value: 'xp:All', label: 'All combat XP' },
  ...['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer'].map((skill) => ({ value: `xp:${skill}`, label: `${skill} XP` })),
  { value: 'gp', label: 'GP per hour, after costs' },
];

const DONT_USE: { kind: DontUseKind; label: string }[] = [
  { kind: 'potion', label: 'Potions' },
  { kind: 'utility', label: 'Utilities' },
  { kind: 'consumableUtility', label: 'Used-up utilities' },
  { kind: 'prayers', label: 'Prayers' },
  { kind: 'imbuement', label: 'Imbuements' },
  { kind: 'astral', label: 'Astral spells' },
];

const BIS_SKILLS = ['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer'];
const OPTIONS_KEY = 'melvor-planner-combat-options';
const RECENT_KEY = 'melvor-planner-combat-recent';

const goalKey = (goal: Goal) => (goal.kind === 'xp' ? `xp:${goal.skill}` : goal.kind);
const parseGoal = (value: string): Goal => (value.startsWith('xp:') ? { kind: 'xp', skill: value.slice(3) } : value === 'gp' ? { kind: 'gp' } : { kind: 'runs' });

function parseRouteTarget(route: string | null): { tab: Tab; target: Target | null } {
  if (route === 'train' || route === 'dungeons' || route === 'slayer') return { tab: route, target: null };
  const match = /^(enemy|dungeon):(.+)$/.exec(route ?? '');
  return { tab: 'one', target: match ? { kind: match[1] as Target['kind'], id: match[2] } : null };
}

const targetRoute = (target: Target) => `${target.kind}:${target.id}`;

function loadOptions(): CombatOptions {
  try {
    const stored = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? 'null') as Partial<CombatOptions> | null;
    // Must-use and don't-use items belong to one fight; the rest are habits worth keeping.
    return { ...defaultOptions(), ...(stored ?? {}), mustUse: [], dontUse: [], onSlayerTask: null };
  } catch {
    return defaultOptions();
  }
}

function CombatView({ save, gameData, route, onRoute, onOpenItem, onImportSave, onOpenSettings }: CombatViewProps) {
  const client = useCombatClient();
  const { tab, target } = parseRouteTarget(route);
  const [options, setOptions] = useState<CombatOptions>(loadOptions);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [analysis, setAnalysis] = useState<{ key: string; result: Analysis } | null>(null);
  const [progress, setProgress] = useState<{ stage: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState('owned');
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [swap, setSwap] = useState<{ base: string; detail: Detail; label: string } | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [overview, setOverview] = useState<{ key: string; rows: OverviewRow[] } | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]; } catch { return []; }
  });

  const dataId = gameData?.id ?? null;
  useEffect(() => {
    const { mustUse: _mustUse, dontUse: _dontUse, onSlayerTask: _slayer, ...habits } = options;
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(habits));
  }, [options]);

  // The lists and names the page needs, once per save.
  useEffect(() => {
    if (!dataId || !save) { setCatalog(null); return; }
    let live = true;
    client.request('catalog', dataId, save, {}).then((result) => { if (live) setCatalog(result); })
      .catch((reason: unknown) => { if (live && !(reason instanceof CancelledError)) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
  }, [client, dataId, save]);

  // The full search, again whenever the fight, the options or the save change.
  const analysisKey = target ? `${targetRoute(target)}|${JSON.stringify(options)}` : null;
  useEffect(() => {
    if (!dataId || !save || !target || !catalog || tab !== 'one' || !analysisKey) return;
    let live = true;
    setError(null);
    const timer = window.setTimeout(() => {
      setProgress({ stage: 'Starting', fraction: 0 });
      client.request('analyze', dataId, save, { target, options }, (stage, fraction) => { if (live) setProgress({ stage, fraction }); })
        .then((result) => {
          if (!live) return;
          setAnalysis({ key: analysisKey, result });
          setDetails({ [result.detail.key]: result.detail });
          setSwap(null);
          setSelected((current) => (result.cards.some((card) => card.key === current) ? current : result.cards.find((card) => card.key === 'owned')?.key ?? 'live'));
          setProgress(null);
        })
        .catch((reason: unknown) => {
          if (!live || reason instanceof CancelledError) return;
          setProgress(null);
          setError(reason instanceof Error ? reason.message : String(reason));
        });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
    // analysisKey stands in for target and options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, dataId, save, catalog, tab, analysisKey]);

  // Remember recent fights for the quick picks.
  useEffect(() => {
    if (!target) return;
    const entry = targetRoute(target);
    setRecent((list) => {
      const next = [entry, ...list.filter((item) => item !== entry)].slice(0, 6);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, [target?.kind, target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where to train, dungeons and Slayer: a quick ranking with your own loadouts.
  const overviewKey = tab !== 'one' ? `${tab}|${goalKey(options.goal)}|${options.onSlayerTask}` : null;
  useEffect(() => {
    if (!dataId || !save || !catalog || tab === 'one' || !overviewKey) return;
    let live = true;
    client.request('overview', dataId, save, { tab, options })
      .then((rows) => { if (live) setOverview({ key: overviewKey, rows }); })
      .catch((reason: unknown) => { if (live && !(reason instanceof CancelledError)) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, dataId, save, catalog, overviewKey]);

  const result = analysis && analysis.key === analysisKey ? analysis.result : analysis?.result ?? null;
  const stale = Boolean(analysis && analysis.key !== analysisKey);
  const card = result?.cards.find((entry) => entry.key === selected) ?? result?.cards[0] ?? null;

  // Piece by piece and other choices for whichever card is selected.
  useEffect(() => {
    if (!dataId || !save || !target || !result || !card || details[card.key]) return;
    let live = true;
    setDetailBusy(true);
    client.request('detail', dataId, save, { target, options, key: card.key, setup: card.setup, pool: card.pool, change: null })
      .then((detail) => { if (live) setDetails((current) => ({ ...current, [detail.key]: detail })); })
      .catch(() => {})
      .finally(() => { if (live) setDetailBusy(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, card?.key, result]);

  const detail = swap && card && swap.base === card.key ? swap.detail : card ? details[card.key] ?? null : null;
  const shownSetup: Setup | null = detail?.setup ?? card?.setup ?? null;
  const shownSim = detail?.sim ?? card?.sim ?? null;
  const dungeon = target?.kind === 'dungeon';
  const enemyCount = result?.target.enemies.reduce((sum, enemy) => sum + enemy.count, 0) ?? 1;

  function update(change: Partial<CombatOptions>) {
    setOptions((current) => ({ ...current, ...change }));
  }

  function toggle<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
  }

  function trySwap(id: string, choice: string | null, pool: PoolKind) {
    if (!dataId || !save || !target || !card || !detail) return;
    setDetailBusy(true);
    const label = `${detail.choices.find((entry) => entry.id === id)?.label ?? id}: ${choice && catalog ? nameOf(catalog, choice) : 'nothing'}`;
    client.request('detail', dataId, save, { target, options, key: `swap:${card.key}`, setup: detail.setup, pool, change: { id, choice } })
      .then((next) => setSwap({ base: card.key, detail: next, label: swap && swap.base === card.key ? `${swap.label}, ${label}` : label }))
      .catch(() => {})
      .finally(() => setDetailBusy(false));
  }

  function viewLoadout(setup: Setup, title: string) {
    if (!dataId || !save || !target || !card) return;
    setDetailBusy(true);
    client.request('detail', dataId, save, { target, options, key: `swap:${card.key}`, setup, pool: 'owned', change: null })
      .then((next) => { setSelected('owned'); setSwap({ base: 'owned', detail: next, label: title }); })
      .catch(() => {})
      .finally(() => setDetailBusy(false));
  }

  const ready = Boolean(save && gameData);
  return <div className="content-wrap cbt-view">
    <section className="page-heading">
      <div className="heading-icon"><Swords size={21} /></div>
      <div>
        <p className="eyebrow">SIMULATED FROM YOUR SAVE</p>
        <h1>Combat simulator</h1>
        <p className="heading-subtitle">Pick a fight. It simulates your loadouts, then finds the best one from your bank, from gear you could farm, and at every level.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {ready && <>
        <section className="cbt-setup" aria-label="Fight setup">
          <div className="target-mode cbt-tabs" role="tablist" aria-label="What to look at">
            {TABS.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} className={tab === entry.id ? 'selected' : ''}
              onClick={() => onRoute(entry.id === 'one' ? (target ? targetRoute(target) : recent[0] ?? null) : entry.id)}>{entry.label}</button>)}
          </div>
          <div className="cbt-setup-row">
            {tab === 'one' && <TargetPicker catalog={catalog} target={target} recent={recent} onPick={(next) => onRoute(targetRoute(next))} />}
            <label className="cbt-field">
              <span className="field-label">Goal</span>
              <span className="select-wrap"><select value={goalKey(options.goal)} onChange={(event) => update({ goal: parseGoal(event.target.value) })}>
                {GOALS.map((goal) => <option key={goal.value} value={goal.value}>{goal.label}</option>)}
              </select><ChevronDown size={14} /></span>
            </label>
            {tab === 'one' && <label className="cbt-field">
              <span className="field-label">Style</span>
              <span className="select-wrap"><select value={options.style} onChange={(event) => update({ style: event.target.value as StyleChoice })}>
                <option value="any">Any style</option><option value="Melee">Melee</option><option value="Ranged">Ranged</option><option value="Magic">Magic</option>
              </select><ChevronDown size={14} /></span>
            </label>}
          </div>
          {tab === 'one' && <div className="cbt-setup-row cbt-setup-secondary">
            <div className="cbt-field">
              <span className="field-label">When two loadouts are close</span>
              <div className="target-mode with-knowledge cbt-prefer">
                {([['fastest', 'Fastest'], ['food', 'Save food'], ['prayer', 'Save prayer']] as [Preference, string][]).map(([value, label]) =>
                  <button key={value} type="button" className={options.prefer === value ? 'selected' : ''} aria-pressed={options.prefer === value}
                    onClick={() => update({ prefer: value })}>{label}</button>)}
              </div>
            </div>
            <label className="cbt-toggle">
              <input type="checkbox" className="setting-checkbox" checked={result ? result.onSlayerTask : options.onSlayerTask ?? false}
                onChange={(event) => update({ onSlayerTask: event.target.checked })} />
              <span>On a Slayer task{result?.target.task && options.onSlayerTask === null ? ' (from your save)' : ''}</span>
            </label>
            <button type="button" className={`cbt-more${showOptions ? ' open' : ''}`} aria-expanded={showOptions} onClick={() => setShowOptions(!showOptions)}>
              <SlidersHorizontal size={13} aria-hidden="true" /> More options
              {(options.mustUse.length + options.dontUse.length + options.dontUseKinds.length > 0 || options.bisLevels) && <span className="cbt-dot" aria-label="Some are set" />}
            </button>
          </div>}
          {tab === 'one' && showOptions && catalog && <MoreOptions catalog={catalog} options={options} update={update} toggle={toggle} />}
        </section>

        {error && <p className="import-error" role="alert">{error}</p>}

        {tab !== 'one' && catalog && (overview && overview.key === overviewKey
          ? <OverviewTable rows={overview.rows} goal={options.goal} tab={tab}
            onOpen={(row) => onRoute(`${row.kind}:${row.id}`)} />
          : <p className="cbt-waiting" role="status">Ranking every fight with your loadouts…</p>)}

        {tab === 'one' && !target && catalog && <QuickPicks catalog={catalog} recent={recent} onPick={(next) => onRoute(targetRoute(next))} />}

        {tab === 'one' && target && <>
          {result && <TargetStrip result={result} />}
          {progress && <div className="cbt-progress" role="status" aria-live="polite">
            <span>{progress.stage}…</span>
            <div className="progress-track"><span style={{ width: `${Math.round(progress.fraction * 100)}%` }} /></div>
          </div>}
          {!result && !progress && !error && <p className="cbt-waiting" role="status">Getting ready…</p>}
          {result && catalog && card && shownSetup && shownSim && <div className={stale ? 'cbt-stale' : ''}>
            <LoadoutLadder cards={result.cards} catalog={catalog} goal={options.goal} dungeon={dungeon} selected={card.key}
              onSelect={(key) => { setSelected(key); }} />

            <section className="cbt-panel cbt-loadout" aria-labelledby="cbt-loadout-title">
              <header className="cbt-panel-head">
                <div>
                  <h2 id="cbt-loadout-title">{swap && swap.base === card.key ? 'Trying a change' : card.title}</h2>
                  <p>{swap && swap.base === card.key ? swap.label : card.note}</p>
                </div>
                <div className="cbt-head-value">
                  <strong>{formatGoal(detail?.value ?? card.value, options.goal)}</strong><small>{goalUnit(options.goal, dungeon)}</small>
                  {swap && swap.base === card.key && <button type="button" className="secondary-button cbt-reset" onClick={() => setSwap(null)}>
                    <RotateCcw size={12} aria-hidden="true" /> Back to {card.title}</button>}
                </div>
              </header>
              {card.leftOut.length > 0 && !(swap && swap.base === card.key) && <p className="cbt-leftout">
                Leaves out {card.leftOut.map((entry, index) => <span key={entry.item}>{index > 0 ? ', ' : ''}<strong>{nameOf(catalog, entry.item)}</strong>
                  {entry.reason === 'dontUse' ? ' (marked don\'t use)' : ` (${formatWhole(entry.have)} left, uses ${formatWhole(entry.perHour)} an hour)`}</span>)}.
                {card.leftOut.some((entry) => entry.reason === 'lowStock') && <> <button type="button" className="cbt-link" onClick={() => update({ includeLowStock: true })}>Include low stock</button></>}
              </p>}
              <DangerMeter sim={shownSim} catalog={catalog} />
              <div className="cbt-loadout-body">
                <GearGrid setup={shownSetup} catalog={catalog} />
                <LoadoutNumbers sim={shownSim} setup={shownSetup} catalog={catalog} dungeon={dungeon} enemyCount={enemyCount} />
              </div>
              <TimeCalculator sim={shownSim} dungeon={dungeon} catalog={catalog} />
              {card.toGet.length > 0 && !(swap && swap.base === card.key) && <div className="cbt-toget">
                <h3>To get for this loadout</h3>
                <ul>{card.toGet.map((entry) => <li key={entry.item}>
                  <button type="button" className="cbt-link" onClick={() => onOpenItem(entry.item)}>{nameOf(catalog, entry.item)}</button>
                  <span className={entry.status === 'locked' ? 'cbt-warn' : 'cbt-muted'}>{entry.status === 'locked' ? 'Locked' : entry.hours === null ? '' : ` ${formatHoursShort(entry.hours)}`}</span>
                  <small>{entry.how}</small>
                </li>)}</ul>
              </div>}
            </section>

            <div className="cbt-pair">
              <section className="cbt-panel" aria-labelledby="cbt-pieces-title">
                <header className="cbt-panel-head"><div><h2 id="cbt-pieces-title">Piece by piece</h2><p>What each piece adds, against the same loadout without it. Estimated, then scaled to the simulation above.</p></div></header>
                {detail ? <PieceByPiece detail={detail} catalog={catalog} goal={options.goal} dontUse={options.dontUse}
                  onToggleDontUse={(item) => update({ dontUse: toggle(options.dontUse, item) })} />
                  : <p className="cbt-waiting">Working it out…</p>}
              </section>
              <section className="cbt-panel" aria-labelledby="cbt-choices-title">
                <header className="cbt-panel-head"><div><h2 id="cbt-choices-title">Try a swap</h2><p>The best other choices for each slot, estimated the same way. Try one to simulate it.</p></div></header>
                {detail ? <SlotChoices key={`${card.key}:${detail.key}`} detail={detail} catalog={catalog} goal={options.goal} busy={detailBusy}
                  onTry={(id, choice) => trySwap(id, choice, card.pool)} />
                  : <p className="cbt-waiting">Working it out…</p>}
              </section>
            </div>

            <section className="cbt-panel" aria-labelledby="cbt-others-title">
              <header className="cbt-panel-head"><div><h2 id="cbt-others-title">Other loadouts</h2><p>From your bank, ranked by the quick estimate. Open one to simulate it.</p></div></header>
              <div className="cbt-lists">
                <LoadoutList title="Best of each style" loadouts={result.bestPerStyle} catalog={catalog} goal={options.goal} dungeon={dungeon}
                  onView={(loadout) => viewLoadout(loadout.setup, `Best ${loadout.style}`)} empty="Nothing found." />
                <LoadoutList title="Your saved loadouts" loadouts={result.saved} catalog={catalog} goal={options.goal} dungeon={dungeon}
                  onView={(loadout) => viewLoadout(loadout.setup, loadout.title)} empty="You have no other saved loadouts." />
                <LoadoutList title="Other good weapons" loadouts={result.otherLoadouts} catalog={catalog} goal={options.goal} dungeon={dungeon}
                  onView={(loadout) => viewLoadout(loadout.setup, loadout.title)} empty="No other weapon comes close." />
              </div>
            </section>

            <div className="cbt-pair">
              <section className="cbt-panel" aria-labelledby="cbt-improve-title">
                <header className="cbt-panel-head"><div><h2 id="cbt-improve-title">Improve this fight</h2><p>Against your best loadout from the bank.</p></div></header>
                <ImprovePanel improve={result.improve} catalog={catalog} goal={options.goal} onOpenItem={onOpenItem} />
              </section>
              <section className="cbt-panel" aria-labelledby="cbt-drops-title">
                <header className="cbt-panel-head"><div><h2 id="cbt-drops-title">Drops per hour</h2><p>With this loadout, at sell prices. A chest counts as what's inside.</p></div></header>
                <DropsTable sim={shownSim} catalog={catalog} />
              </section>
            </div>
            <p className="cbt-footnote cbt-method">Simulated {formatWhole(shownSim.runs)} {dungeon ? 'runs' : 'kills'} ({shownSim.simulatedHours.toFixed(1)} h of fighting) per loadout, after a search of {formatWhole(result.evaluations)} loadouts in {(result.ms / 1000).toFixed(1)} s.
              Food is assumed to last; the tables show how long yours does.</p>
          </div>}
        </>}
      </>}
    </SetupPanel>
  </div>;
}

function formatHoursShort(hours: number): string {
  if (hours <= 0) return 'now';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return hours < 48 ? `${hours.toFixed(hours < 10 ? 1 : 0)} h` : `${(hours / 24).toFixed(1)} days`;
}

function TargetPicker({ catalog, target, recent, onPick }: { catalog: Catalog | null; target: Target | null; recent: string[]; onPick: (target: Target) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const matches = useMemo(() => {
    if (!catalog) return [];
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = [
      ...catalog.dungeons.map((entry) => ({ target: { kind: 'dungeon' as const, id: entry.id }, name: entry.name, detail: `Dungeon, ${entry.enemies} enemies`, unlocked: entry.unlocked })),
      ...catalog.enemies.map((entry) => ({ target: { kind: 'enemy' as const, id: entry.id }, name: entry.name, detail: `${entry.area ?? 'No area'}, ${formatWhole(entry.hp)} HP ${entry.style}`, unlocked: entry.unlocked })),
    ];
    if (words.length === 0) {
      return recent.map((route) => all.find((entry) => `${entry.target.kind}:${entry.target.id}` === route)).filter((entry): entry is (typeof all)[number] => Boolean(entry));
    }
    return all.filter((entry) => words.every((word) => `${entry.name} ${entry.detail}`.toLowerCase().includes(word)))
      .sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || a.name.length - b.name.length).slice(0, 12);
  }, [catalog, query, recent]);
  const current = target && catalog ? (target.kind === 'dungeon' ? catalog.dungeons.find((entry) => entry.id === target.id)?.name : catalog.enemies.find((entry) => entry.id === target.id)?.name) ?? target.id : null;
  return <div className="cbt-field cbt-target">
    <span className="field-label">Enemy or dungeon</span>
    <div className="cbt-target-box">
      <label className="item-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder={current ?? 'Search, e.g. harpy or murkwood'} aria-label="Search enemies and dungeons"
          onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
          onKeyDown={(event) => { if (event.key === 'Enter' && matches[0]) { onPick(matches[0].target); setQuery(''); setOpen(false); } if (event.key === 'Escape') setOpen(false); }} />
        {query && <button type="button" className="cbt-clear" aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></button>}
      </label>
      {open && matches.length > 0 && <ul className="cbt-target-list" role="listbox">
        {!query && <li className="cbt-target-heading">Recent</li>}
        {matches.map((match) => <li key={`${match.target.kind}:${match.target.id}`}>
          <button type="button" role="option" aria-selected={target?.id === match.target.id} onMouseDown={(event) => event.preventDefault()}
            onClick={() => { onPick(match.target); setQuery(''); setOpen(false); }}>
            <GameIcon kind="Enemy" id={match.target.kind === 'enemy' ? match.target.id : null} size={28} className="cbt-target-icon" />
            <strong>{match.name}</strong><small>{match.detail}{match.unlocked ? '' : ', locked'}</small>
          </button>
        </li>)}
      </ul>}
    </div>
  </div>;
}

function QuickPicks({ catalog, recent, onPick }: { catalog: Catalog; recent: string[]; onPick: (target: Target) => void }) {
  const tasks = catalog.slayerTasks.filter((task) => task.done < task.total);
  const named = (route: string) => {
    const [kind, id] = route.split(':');
    return kind === 'dungeon' ? catalog.dungeons.find((entry) => entry.id === id)?.name : catalog.enemies.find((entry) => entry.id === id)?.name;
  };
  return <section className="cbt-panel cbt-picks">
    <h2>Pick a fight</h2>
    <p>Search above for any enemy or dungeon{tasks.length > 0 ? ', or start with a Slayer task' : ''}.</p>
    {tasks.length > 0 && <ul className="item-matches">{tasks.map((task) => <li key={task.enemy}>
      <button type="button" onClick={() => onPick({ kind: 'enemy', id: task.enemy })}><GameIcon kind="Enemy" id={task.enemy} size={22} />{nameOf(catalog, task.enemy)} <small>{task.done}/{task.total}, {task.master}</small></button>
    </li>)}</ul>}
    {recent.length > 0 && <><h3>Recent</h3><ul className="item-matches">{recent.map((route) => <li key={route}>
      <button type="button" onClick={() => { const [kind, id] = route.split(':'); onPick({ kind: kind as Target['kind'], id }); }}>{named(route) ?? route}</button>
    </li>)}</ul></>}
  </section>;
}

function TargetStrip({ result }: { result: Analysis }) {
  const { target } = result;
  return <div className="cbt-strip">
    <div className="cbt-strip-main">
      <strong>{target.name}</strong>
      <span>{target.kind === 'dungeon' ? 'Dungeon' : target.area ?? 'No area'}{target.darkness > 0 ? `, darkness ${target.darkness}` : ''}</span>
      {!target.unlocked && <span className="cbt-warn">Locked: {target.lockedReason}</span>}
      {target.task && <span className="cbt-task">Slayer task {target.task.done}/{target.task.total} from {target.task.master}</span>}
    </div>
    <ol className="cbt-lineup">
      {target.enemies.map((enemy) => <li key={enemy.id}><GameIcon kind="Enemy" id={enemy.id} size={40} className="cbt-lineup-icon" />
        <span>{enemy.count > 1 ? `${enemy.count}× ` : ''}{enemy.name}</span>
        <small>{formatWhole(enemy.hp)} HP, {enemy.style}</small></li>)}
    </ol>
  </div>;
}

function MoreOptions({ catalog, options, update, toggle }: {
  catalog: Catalog;
  options: CombatOptions;
  update: (change: Partial<CombatOptions>) => void;
  toggle: <T>(list: T[], value: T) => T[];
}) {
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    return [...catalog.equipment.map((item) => ({ id: item.id, name: item.name, slot: item.slot })), ...catalog.tools.map((tool) => ({ id: tool.id, name: tool.name, slot: tool.slot.replace('Combat', '') }))]
      .filter((item) => words.every((word) => item.name.toLowerCase().includes(word)))
      .sort((a, b) => Number((catalog.owned[b.id] ?? 0) > 0) - Number((catalog.owned[a.id] ?? 0) > 0) || a.name.length - b.name.length)
      .slice(0, 10);
  }, [catalog, query]);
  const bis = options.bisLevels;
  return <div className="cbt-options-panel">
    <div className="cbt-option-block">
      <span className="field-label">Must use</span>
      <label className="item-search">
        <Search size={13} aria-hidden="true" />
        <input type="search" value={query} placeholder="Add an item, e.g. rune scimitar" aria-label="Find an item to use" onChange={(event) => setQuery(event.target.value)} />
      </label>
      {matches.length > 0 && <ul className="item-matches">{matches.map((item) => <li key={item.id}>
        <button type="button" onClick={() => { update({ mustUse: toggle(options.mustUse, item.id) }); setQuery(''); }}>{item.name} <small>{item.slot}{(catalog.owned[item.id] ?? 0) > 0 ? '' : ', not owned'}</small></button>
      </li>)}</ul>}
      {options.mustUse.length > 0 && <ul className="cbt-chips">{options.mustUse.map((item) => <li key={item}>
        {nameOf(catalog, item)}<button type="button" aria-label={`Stop requiring ${nameOf(catalog, item)}`} onClick={() => update({ mustUse: toggle(options.mustUse, item) })}><X size={11} /></button>
      </li>)}</ul>}
    </div>
    <div className="cbt-option-block">
      <span className="field-label">Don't use</span>
      <div className="cbt-kinds">
        {DONT_USE.map((entry) => <button key={entry.kind} type="button" aria-pressed={options.dontUseKinds.includes(entry.kind)}
          className={options.dontUseKinds.includes(entry.kind) ? 'selected' : ''} onClick={() => update({ dontUseKinds: toggle(options.dontUseKinds, entry.kind) })}>{entry.label}</button>)}
      </div>
      {options.dontUse.length > 0 && <ul className="cbt-chips">{options.dontUse.map((item) => <li key={item}>
        {nameOf(catalog, item)}<button type="button" aria-label={`Allow ${nameOf(catalog, item)} again`} onClick={() => update({ dontUse: toggle(options.dontUse, item) })}><X size={11} /></button>
      </li>)}</ul>}
    </div>
    <div className="cbt-option-block cbt-option-row">
      <label>
        <span className="field-label">Most time to get one item</span>
        <span className="number-input-wrap"><input type="number" min={0} step={1} value={options.farmHours}
          onChange={(event) => update({ farmHours: Math.max(0, Number(event.target.value) || 0) })} /><span>hours</span></span>
      </label>
      <label className="cbt-toggle">
        <input type="checkbox" className="setting-checkbox" checked={options.includeLowStock} onChange={(event) => update({ includeLowStock: event.target.checked })} />
        <span>Include low stock<small>Use items you have less than an hour of</small></span>
      </label>
    </div>
    <div className="cbt-option-block">
      <span className="field-label">Best in slot at</span>
      <div className="target-mode cbt-bis-mode">
        <button type="button" className={!bis ? 'selected' : ''} onClick={() => update({ bisLevels: null })}>Every level at {MAX_LEVEL}</button>
        <button type="button" className={bis ? 'selected' : ''} onClick={() => update({ bisLevels: bis ?? Object.fromEntries(BIS_SKILLS.map((skill) => [skill, Math.min(MAX_LEVEL, (catalog.levels[skill] ?? 1) + 10)])) })}>Levels I choose</button>
      </div>
      {bis && <div className="cbt-bis-levels">{BIS_SKILLS.map((skill) => <label key={skill}>
        <span className="field-label">{skill}</span>
        <span className="number-input-wrap"><input type="number" min={1} max={MAX_LEVEL} value={bis[skill] ?? MAX_LEVEL}
          onChange={(event) => update({ bisLevels: { ...bis, [skill]: Math.min(MAX_LEVEL, Math.max(1, Math.round(Number(event.target.value) || 1))) } })} /></span>
        <small>now {catalog.levels[skill] ?? 1}</small>
      </label>)}</div>}
    </div>
  </div>;
}

export default CombatView;
