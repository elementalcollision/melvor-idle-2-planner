import { Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { StoredGameData } from '../gamedata/store';
import type { Route } from '../navigation';
import type { SearchEntry } from '../search-index';
import { GameIcon } from './GameIcon';

type SearchModule = typeof import('../search-index');

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** One search for the whole planner: pages, skills, guilds, quests and items. Ctrl+K or ⌘K jumps to it. */
export default function GlobalSearch({ gameData, onNavigate }: { gameData: StoredGameData | null; onNavigate: (route: Route) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [module, setModule] = useState<SearchModule | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // The index pulls in the game-data modules, so load it the first time the search is used.
  const load = () => {
    if (!module) void import('../search-index').then(setModule);
  };
  const entries = useMemo(() => (module ? module.buildSearchIndex(gameData?.data ?? null) : []), [module, gameData]);
  const results: SearchEntry[] = useMemo(() => (module ? module.searchEntries(entries, query) : []), [module, entries, query]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => setActive(0), [query]);

  const choose = (entry: SearchEntry | undefined) => {
    if (!entry) return;
    onNavigate(entry.route);
    setQuery('');
    setOpen(false);
    inputRef.current?.blur();
  };

  const showList = open && query.trim().length > 0;
  return <div className={`global-search${showList ? ' open' : ''}`}>
    <Search size={15} aria-hidden="true" className="global-search-icon" />
    <input
      ref={inputRef}
      type="search"
      value={query}
      placeholder="Search items, quests, skills"
      aria-label="Search the planner"
      role="combobox"
      aria-expanded={showList}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
      onFocus={() => { load(); setOpen(true); }}
      onBlur={() => setOpen(false)}
      onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setActive((index) => Math.min(index + 1, Math.max(results.length - 1, 0))); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((index) => Math.max(index - 1, 0)); }
        else if (event.key === 'Enter') { event.preventDefault(); choose(results[active]); }
        else if (event.key === 'Escape') { setQuery(''); inputRef.current?.blur(); }
      }}
    />
    {!query && <kbd className="global-search-key" aria-hidden="true">{isMac ? '⌘K' : 'Ctrl K'}</kbd>}
    {showList && <ul className="global-search-results" id={listId} role="listbox" aria-label="Search results">
      {!module && <li className="global-search-empty" role="presentation">Loading…</li>}
      {module && results.length === 0 && <li className="global-search-empty" role="presentation">
        {gameData ? `Nothing matches “${query.trim()}”.` : 'Nothing matches. Import game data in Settings to search items and quests.'}
      </li>}
      {results.map((entry, index) => <li
        key={entry.key}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === active}
        className={index === active ? 'active' : ''}
        // Keep focus in the input so the click lands before the list closes.
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setActive(index)}
        onClick={() => choose(entry)}
      >
        <span className={`global-search-kind ${entry.kind.toLowerCase()}`}>{entry.kind}</span>
        <span className="global-search-label">{entry.kind === 'Item' && <GameIcon id={entry.key} size={16} />}{entry.label}</span>
        <span className="global-search-hint">{entry.hint}</span>
      </li>)}
    </ul>}
  </div>;
}
