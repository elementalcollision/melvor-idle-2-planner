import { Feather } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { analyzeJournal, huntingCatalog, huntingLifetime, type FindKind, type JournalFind } from '../gamedata/hunting';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { huntingJournalStore, type StoredJournal } from '../storage/hunting-journal';
import { GameIcon, IconLabel } from './GameIcon';
import { formatChance, formatHours, SetupPanel } from './progress-ui';

interface HuntingJournalViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  /** Changes whenever the journal has recorded something new. */
  revision: number;
  onImportSave: () => void;
  onOpenSettings: () => void;
}

const kindLabel: Record<FindKind, string> = { rare: 'Rare species', collectable: 'Collectable', 'first-item': 'First find' };
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function when(find: JournalFind): string {
  if (!find.approximate) return timeFormat.format(new Date(find.at));
  return `between ${timeFormat.format(new Date(find.previousAt))} and ${timeFormat.format(new Date(find.at))}`;
}

function took(find: JournalFind): string {
  if (find.trapsSince === null) return '';
  const traps = `${find.trapsSince.toLocaleString()} trap${find.trapsSince === 1 ? '' : 's'}`;
  const time = find.huntingMsSince ? ` / ${formatHours(find.huntingMsSince)} hunting` : '';
  return `${traps}${time} since ${find.since === 'previous' ? 'the previous one' : 'the journal began'}`;
}

function HuntingJournalView({ save, gameData, revision, onImportSave, onOpenSettings }: HuntingJournalViewProps) {
  const catalog = useMemo(() => (gameData ? huntingCatalog(gameData.data) : null), [gameData]);
  const lifetime = useMemo(() => (save && catalog ? huntingLifetime(save, catalog) : []), [save, catalog]);
  const [stored, setStored] = useState<StoredJournal | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [cleared, setCleared] = useState(0);
  const uuid = save?.uuid;

  useEffect(() => {
    if (!uuid) return;
    let cancelled = false;
    huntingJournalStore().load(uuid).then((journal) => { if (!cancelled) setStored(journal); }).catch(() => { if (!cancelled) setStored(null); });
    return () => { cancelled = true; };
  }, [uuid, revision, cleared]);

  const clearJournal = () => {
    if (!uuid || !window.confirm('Clear this character’s Hunting journal? Its finds and times cannot be recovered. Lifetime totals are not affected.')) return;
    huntingJournalStore().clear(uuid).then(() => setCleared((value) => value + 1)).catch((error: unknown) => console.warn('The Hunting journal could not be cleared.', error));
  };

  const journal = useMemo(() => (stored && catalog ? analyzeJournal(stored.baseline, stored.deltas, catalog) : null), [stored, catalog]);
  const rareFound = save?.huntingJournal?.uniqueRareSpecies ?? lifetime.reduce((sum, animal) => sum + animal.speciesFound.filter((species) => species.caught > 0).length, 0);
  const speciesTotal = lifetime.reduce((sum, animal) => sum + animal.species.length, 0);
  const collectablesTotal = lifetime.reduce((sum, animal) => sum + animal.species.reduce((count, species) => count + species.collectables.length, 0), 0);
  const collectablesFound = save?.huntingJournal?.uniqueCollectables
    ?? lifetime.reduce((sum, animal) => sum + animal.speciesFound.reduce((count, species) => count + species.collectablesFound.filter((entry) => entry.found > 0).length, 0), 0);
  const shownAnimals = showAll ? lifetime : lifetime.filter((animal) => animal.trapped > 0 || animal.discovered);

  return <div className="content-wrap hunting-view">
    <section className="page-heading">
      <div className="heading-icon"><Feather size={21} /></div>
      <div>
        <p className="eyebrow">LIFETIME TOTALS AND A JOURNAL OF FINDS</p>
        <h1>Hunting journal</h1>
        <p className="heading-subtitle">Ordinary catches, rare species and collectables for every animal, and when each find happened.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {save && !save.statistics && <p className="unlock-warning">This save has no lifetime statistics, so Hunting totals cannot be shown.</p>}
      <div className="unlock-summary">
        <span><strong>{lifetime.filter((animal) => animal.discovered).length} / {lifetime.length}</strong>animals discovered</span>
        <span><strong>{rareFound} / {speciesTotal}</strong>rare species found</span>
        <span><strong>{collectablesFound} / {collectablesTotal}</strong>collectables found</span>
        <span><strong>{lifetime.reduce((sum, animal) => sum + animal.trapped, 0).toLocaleString()}</strong>animals trapped</span>
      </div>

      <section className="settings-section hunting-journal" aria-labelledby="journal-title">
        <div className="settings-section-heading"><h2 id="journal-title">Finds since the journal began</h2></div>
        {!journal ? <p className="unlock-empty">The journal starts with the next save the planner loads. Keep “Follow my latest save” on while you hunt, and each rare species, collectable and first find is logged with its time.</p> : <>
          <p className="adv-note">
            Started {timeFormat.format(new Date(journal.startedAt))}; last change {timeFormat.format(new Date(journal.lastAt))}.
            {' '}{formatHours(journal.huntingMs)} of hunting recorded. Times are exact to the autosave the planner saw (about 15 seconds) while it was open.
          </p>
          {journal.finds.length === 0 ? <p className="unlock-empty">No rare species, collectables or new items yet.</p> : <ul className="hunting-finds">
            {journal.finds.slice(0, 200).map((find, index) => <li key={`${find.at}:${find.ref}:${index}`} className={find.kind}>
              <span className={`hunting-kind ${find.kind}`}>{kindLabel[find.kind]}</span>
              <span className="hunting-find-main"><GameIcon kind={find.kind === 'rare' ? 'HuntingAnimalSpecies' : 'Item'} id={find.ref} size={22} /><strong>{find.name}</strong>{find.quantity > 1 && ` ×${find.quantity}`} <small>from {find.animalName}</small></span>
              <span className="hunting-find-when">{when(find)}</span>
              {find.kind !== 'first-item' && <span className="hunting-find-took">{took(find)}</span>}
            </li>)}
          </ul>}
          {journal.animals.length > 0 && <table className="hunting-table">
            <caption>Since the journal began</caption>
            <thead><tr><th scope="col">Animal</th><th scope="col">Traps</th><th scope="col">Hunting time</th><th scope="col">Traps / hour</th><th scope="col">Rare</th><th scope="col">Collectables</th><th scope="col">Ordinary items / hour</th></tr></thead>
            <tbody>{journal.animals.map((animal) => {
              const hours = animal.huntingMs / 3_600_000;
              const items = Object.values(animal.items).reduce((sum, count) => sum + count, 0);
              return <tr key={animal.id}>
                <th scope="row">{animal.name}</th>
                <td>{animal.traps.toLocaleString()}</td>
                <td>{formatHours(animal.huntingMs)}</td>
                <td>{hours > 0 ? Math.round(animal.traps / hours).toLocaleString() : '—'}</td>
                <td>{animal.rares}</td>
                <td>{animal.collectables}</td>
                <td>{hours > 0 && items > 0 ? <span className="hunting-item-rates">{Object.entries(animal.items).sort((a, b) => b[1] - a[1]).map(([item, count]) =>
                  <span key={item}>{catalog?.itemName(item) ?? item} {Math.round(count / hours).toLocaleString()}</span>)}</span> : '—'}</td>
              </tr>;
            })}</tbody>
          </table>}
          <button type="button" className="secondary-button hunting-clear" onClick={clearJournal}>Clear journal</button>
        </>}
      </section>

      <section className="settings-section hunting-lifetime" aria-labelledby="lifetime-title">
        <div className="settings-section-heading"><h2 id="lifetime-title">Every animal, lifetime totals</h2></div>
        <p className="adv-note">Base odds come from the game data, before journal and other bonuses, so real odds are usually better.</p>
        <label className="adv-toggle"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show animals not discovered yet</label>
        <ul className="hunting-animals">
          {shownAnimals.map((animal) => <li key={animal.id}>
            <div className="adv-row-heading">
              <strong>{animal.name}</strong>
              <span>{animal.locationName}</span>
            </div>
            <p className="adv-note">
              {animal.trapped.toLocaleString()} trapped{animal.escaped > 0 && `, ${animal.escaped.toLocaleString()} escaped (${Math.round(animal.trapped / (animal.trapped + animal.escaped) * 100)}% success)`}
              {animal.products.length > 0 && <> · each catch gives {animal.products.map((product) => `${product.name} ×${product.quantity}${product.chance < 1 ? ` (${formatChance(product.chance)})` : ''}`).join(', ')}</>}
            </p>
            {animal.speciesFound.length > 0 && <table className="hunting-table compact">
              <thead><tr><th scope="col">Rare species</th><th scope="col">Caught</th><th scope="col">Your rate</th><th scope="col">Base odds</th><th scope="col">Collectables</th></tr></thead>
              <tbody>{animal.speciesFound.map((species) => <tr key={species.id} className={species.caught > 0 ? 'found' : ''}>
                <th scope="row"><IconLabel kind="HuntingAnimalSpecies" id={species.id} size={22}>{species.name}</IconLabel></th>
                <td>{species.caught.toLocaleString()}</td>
                <td>{species.trapsPerCatch !== null ? `1 in ${Math.round(species.trapsPerCatch).toLocaleString()}` : '—'}</td>
                <td>{species.baseChance > 0 ? formatChance(species.baseChance) : '—'}</td>
                <td>{species.collectablesFound.length === 0 ? '—' : species.collectablesFound.map((entry) =>
                  `${entry.name}: ${entry.found > 0 ? `${entry.found} found` : 'not yet'} (${formatChance(entry.chance)} per catch)`).join('; ')}</td>
              </tr>)}</tbody>
            </table>}
          </li>)}
        </ul>
      </section>
    </SetupPanel>
  </div>;
}

export default HuntingJournalView;
