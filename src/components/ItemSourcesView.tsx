import { PackageSearch, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { itemIndex, rankedSources, timesFound } from '../gamedata/item-sources';
import { typeLabel } from '../gamedata/quests';
import { ProgressContext, shortId } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { SetupPanel, SourceList } from './progress-ui';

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

  const selected = item ? shortId(item) : null;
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
        <input type="search" value={query} placeholder="Search items, e.g. bird nest" aria-label="Search items"
          onChange={(event) => setQuery(event.target.value)} />
      </label>
      {matches.length > 0 && <ul className="item-matches">
        {matches.map((match) => <li key={match.id}>
          <button type="button" className={match.id === selected ? 'selected' : ''} onClick={() => { onSelectItem(match.id); setQuery(''); }}>{match.name}</button>
        </li>)}
      </ul>}
      {selected && index && <>
        <div className="unlock-summary">
          <span><strong>{index.itemName(selected)}</strong>item</span>
          <span><strong>{banked.toLocaleString()}</strong>in your bank</span>
          <span><strong>{found === undefined ? '—' : found.toLocaleString()}</strong>found in total</span>
          <span><strong>{sources.filter((source) => source.access.status === 'met').length} / {sources.length}</strong>sources open to you</span>
        </div>
        <section className="settings-section" aria-labelledby="item-sources-title">
          <div className="settings-section-heading"><span className="section-kicker">HOW TO GET IT</span><h2 id="item-sources-title">Sources</h2></div>
          <SourceList sources={sources} limit={40} onOpenItem={onSelectItem} />
        </section>
        <section className="settings-section" aria-labelledby="item-uses-title">
          <div className="settings-section-heading"><span className="section-kicker">WHAT IT IS FOR</span><h2 id="item-uses-title">Used in</h2></div>
          {uses.length === 0 ? <p className="unlock-empty">Nothing in the game data uses this item.</p> : <ul className="adv-inline-list">
            {uses.map((use) => <li key={`${use.type}:${use.id}`}>
              <span className="quest-unlock-type">{use.skill ?? typeLabel(use.type)}</span> {use.name} <small>×{use.quantity.toLocaleString()}</small>
            </li>)}
          </ul>}
        </section>
      </>}
      {!selected && <p className="unlock-empty">Search for an item, or pick one from Next steps or Quests.</p>}
    </SetupPanel>
  </div>;
}

export default ItemSourcesView;
