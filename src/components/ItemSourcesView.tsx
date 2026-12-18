import { Network, PackageSearch, Search, Timer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { combatData } from '../combat/data';
import type { ItemTiming } from '../combat/engine';
import { familyLadder, familyOf, findFamilies, itemFamilies } from '../combat/families';
import { combatProfile } from '../combat/profile';
import { CancelledError } from '../combat/protocol';
import { itemIndex, rankedSources, timesFound } from '../gamedata/item-sources';
import { typeLabel } from '../gamedata/quests';
import { ProgressContext, shortId } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { FamilyMap } from './FamilyMap';
import { GameIcon } from './GameIcon';
import { fastestSource, SetupPanel, SourceList, timeText } from './progress-ui';
import { useCombatClient } from './use-combat-client';

/** Item Sources shows a family ladder for a route detail of "family:<key>". */
const FAMILY_PREFIX = 'family:';

/** The most the "How many?" box takes. */
const MAX_COUNT = 1_000_000;

/** How long getting more of the shown items takes, worked out in the combat worker from your own rates and bank. */
function useItemTimings(save: DecodedSave | null, dataId: string | null, items: string[], count: number) {
  const client = useCombatClient();
  const itemsKey = items.join(',');
  const key = `${itemsKey}|${count}`;
  const [state, setState] = useState<{ save: DecodedSave; key: string; timings: Record<string, ItemTiming> | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!dataId || !save || !itemsKey) return;
    let live = true;
    // Typing in the "How many?" box asks once it settles, not on every key.
    const timer = window.setTimeout(() => {
      client.request('acquire', dataId, save, { items: itemsKey.split(','), count })
        .then((timings) => { if (live) setState({ save, key: `${itemsKey}|${count}`, timings, error: null }); })
        .catch((reason: unknown) => {
          if (live && !(reason instanceof CancelledError)) setState({ save, key: `${itemsKey}|${count}`, timings: null, error: reason instanceof Error ? reason.message : String(reason) });
        });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [client, dataId, save, itemsKey, count]);
  const current = state?.save === save && state.key === key;
  return {
    timings: current ? state.timings : null,
    error: current ? state.error : null,
    pending: !!save && !!dataId && items.length > 0 && !current,
  };
}

interface ItemSourcesViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  item: string | null;
  onSelectItem: (id: string) => void;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

function ItemSourcesView({ save, gameData, item, onSelectItem, onImportSave, onOpenSettings }: ItemSourcesViewProps) {
  const index = useMemo(() => (gameData ? itemIndex(gameData.data) : null), [gameData]);
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const [query, setQuery] = useState('');
  const families = useMemo(() => (gameData ? itemFamilies(combatData(gameData.data)) : []), [gameData]);
  const profile = useMemo(() => (save && gameData ? combatProfile(save, gameData.data) : null), [save, gameData]);
  const familyMatches = useMemo(() => findFamilies(families, query).slice(0, 8), [families, query]);
  const matches = useMemo(() => {
    if (!index) return [];
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    return index.items
      .map((entry) => ({ id: entry.Id, name: index.itemName(entry.Id) }))
      .filter(({ id, name }) => words.every((word) => name.toLowerCase().includes(word) || id.toLowerCase().includes(word)))
      .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
      .slice(0, 30);
  }, [index, query]);

  const familyKey = item?.startsWith(FAMILY_PREFIX) ? item.slice(FAMILY_PREFIX.length) : null;
  const family = familyKey ? families.find((entry) => entry.key === familyKey) ?? null : null;
  const [fromItem, setFromItem] = useState<string | null>(null);
  const selected = item && !familyKey ? shortId(item) : null;
  const selectedFamily = selected ? familyOf(families, selected) : undefined;
  const ladder = family && profile ? familyLadder(family, profile.levels) : null;
  const openFamily = (key: string, from: string | null) => { setFromItem(from); onSelectItem(`${FAMILY_PREFIX}${key}`); setQuery(''); };
  // The "How many?" box starts at one for each item.
  const [countEntry, setCountEntry] = useState<{ item: string | null; text: string }>({ item: null, text: '1' });
  const countText = countEntry.item === selected ? countEntry.text : '1';
  const setCountText = (text: string) => setCountEntry({ item: selected, text });
  const count = Math.min(MAX_COUNT, Math.max(1, Math.floor(Number(countText)) || 1));
  const timedItems = useMemo(() => (selected ? [selected] : family ? family.members.map((member) => member.item) : []), [selected, family]);
  const { timings, error: timingError, pending: timingPending } = useItemTimings(save, gameData?.id ?? null, timedItems, selected ? count : 1);
  const timing = selected ? timings?.[selected] : undefined;
  const timingByKey = useMemo(() => (timing ? Object.fromEntries(timing.sources.map((entry) => [entry.key, entry])) : undefined), [timing]);
  const fastest = timing ? fastestSource(timing.sources) : null;
  const timedCount = timing ? timing.sources.filter((entry) => entry.hours !== null && entry.status !== 'locked').length : 0;
  // On a ladder, a card for something you do not have names the quickest way to get it once the times are in.
  const sourceOf = (id: string) => {
    if (!index || !context) return undefined;
    const all = rankedSources(index, id, context);
    const quickest = timings?.[id]?.owned ? null : timings?.[id]?.next.source;
    return (quickest && all.find((source) => source.type === quickest.type && source.id === quickest.id)) ?? all[0];
  };
  const sources = index && context && selected ? rankedSources(index, selected, context) : [];
  const uses = index && selected ? index.uses(selected) : [];
  const found = context && selected ? timesFound(context, selected) : undefined;
  const banked = context && selected ? context.banked(selected) : 0;

  return <div className="content-wrap item-sources-view">
    <section className="page-heading">
      <div className="heading-icon"><PackageSearch size={21} /></div>
      <div>
        <p className="eyebrow">FROM THE GAME DATA</p>
        <h1>Item sources</h1>
        <p className="heading-subtitle">Where any item comes from, whether you can get it there yet, and what uses it.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      <label className="item-search">
        <Search size={15} aria-hidden="true" />
        <input type="search" value={query} placeholder="Search items or gear, e.g. bird nest or bow" aria-label="Search items"
          onChange={(event) => setQuery(event.target.value)} />
      </label>
      {familyMatches.length > 0 && <ul className="item-matches family-matches" aria-label="Gear by level">
        {familyMatches.map((match) => <li key={match.key}>
          <button type="button" className={match.key === familyKey ? 'selected' : ''} onClick={() => openFamily(match.key, null)}>
            <Network size={12} aria-hidden="true" /> {match.label} by level <small>{match.members.length}</small>
          </button>
        </li>)}
      </ul>}
      {matches.length > 0 && <ul className="item-matches">
        {matches.map((match) => <li key={match.id}>
          <button type="button" className={match.id === selected ? 'selected' : ''} onClick={() => { onSelectItem(match.id); setQuery(''); }}><GameIcon id={match.id} size={18} />{match.name}</button>
        </li>)}
      </ul>}
      {selected && index && <>
        <div className="unlock-summary">
          <span className="item-summary-name"><GameIcon id={selected} size={48} /><strong>{index.itemName(selected)}</strong>item</span>
          <span><strong>{banked.toLocaleString()}</strong>in your bank</span>
          <span><strong>{found === undefined ? '—' : found.toLocaleString()}</strong>found in total</span>
          <span><strong>{sources.filter((source) => source.access.status === 'met').length} / {sources.length}</strong>sources open to you</span>
        </div>
        {selectedFamily && <p className="family-link">
          <button type="button" className="inline-button" onClick={() => openFamily(selectedFamily.key, selected)}>
            <Network size={12} aria-hidden="true" /> See every one of the {selectedFamily.members.length} {selectedFamily.label.toLowerCase()} by {selectedFamily.skill} level
          </button>
        </p>}
        <section className="settings-section" aria-labelledby="item-sources-title">
          <div className="settings-section-heading item-sources-heading">
            <h2 id="item-sources-title">How to get it</h2>
            {sources.length > 0 && <label className="item-count">
              How many?
              <input type="number" min={1} max={MAX_COUNT} step={1} inputMode="numeric" value={countText}
                onChange={(event) => setCountText(event.target.value)} onBlur={() => setCountText(String(count))} />
            </label>}
          </div>
          {sources.length > 0 && <p className="item-time-summary" aria-live="polite">
            <Timer size={14} aria-hidden="true" />
            {timingError ? <span>Times could not be worked out: {timingError}</span>
              : timingPending || !timing ? <span>Working out how long each way takes you…</span>
                : fastest ? <span>
                  {count === 1 ? 'One more' : `${count.toLocaleString()} more`} {fastest.hours! <= 0 ? 'right now' : <>in about <strong>{timeText(fastest.hours!)}</strong></>}: {fastest.how}.
                </span>
                  : <span>None of the ways open to you can be timed yet.</span>}
          </p>}
          <SourceList sources={sources} limit={40} onOpenItem={onSelectItem} timing={timingByKey} count={count}
            fastest={fastest && timedCount > 1 ? fastest.key : null} />
          {timing && <p className="item-time-note">Times use your best saved loadouts for fights, and your tools and bonuses for skills; what your bank already holds counts first.</p>}
        </section>
        <section className="settings-section" aria-labelledby="item-uses-title">
          <div className="settings-section-heading"><h2 id="item-uses-title">What uses it</h2></div>
          {uses.length === 0 ? <p className="unlock-empty">Nothing in the game data uses this item.</p> : <ul className="adv-inline-list">
            {uses.map((use) => <li key={`${use.type}:${use.id}`}>
              <span className="quest-unlock-type">{use.skill ?? typeLabel(use.type)}</span> {use.name} <small>×{use.quantity.toLocaleString()}</small>
            </li>)}
          </ul>}
        </section>
      </>}
      {ladder && profile && <FamilyMap key={ladder.family.key} ladder={ladder} levels={profile.levels} owned={profile.owned} sourceOf={sourceOf}
        timeOf={(id) => timings?.[id]?.next} selected={fromItem} onOpenItem={(id) => { onSelectItem(id); setQuery(''); }} />}
      {familyKey && !family && <p className="unlock-empty">This game data has no such family of gear.</p>}
      {!selected && !familyKey && <p className="unlock-empty">Search for an item, or a kind of gear such as “bow” or “platebody” to see all of it by level.</p>}
    </SetupPanel>
  </div>;
}

export default ItemSourcesView;
