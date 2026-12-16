import { ChevronDown, ExternalLink, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildGameDatabase, type DatabaseAction } from '../data/game-database';
import { useCalculatorData } from '../gamedata/calculator-data';
import { skillCatalog, type SkillId } from '../data/skills';
import { xpAtLevelTable, xpTableSource } from '../data/xp-table';
import type { DecodedSave } from '../schemas/save';

const categories = ['Items', 'Actions', 'Skills', 'XP table'] as const;
type Category = (typeof categories)[number];
const pageSize = 20;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 });

type Props = {
  save: DecodedSave | null;
  onOpenSkill: (skill: SkillId, actionId?: string) => void;
  onPlanItem: (itemId: string) => void;
  formatDuration: (seconds: number) => string;
};

function ActionList({ title, actions, onSelect }: {
  title: string;
  actions: DatabaseAction[];
  onSelect: (action: DatabaseAction) => void;
}) {
  return <section className="database-relations">
    <h3>{title}</h3>
    {actions.length ? <ul>{actions.map((action) => <li key={action.key}>
      <button className="database-link" type="button" onClick={() => onSelect(action)}>{action.name}</button>
      <span className="planner-note"> · {action.skill}{action.skill !== 'Shop' && action.hasLevelRequirement !== false && ` level ${action.requiredLevel}`}</span>
    </li>)}</ul> : <p className="planner-note">None recorded in the planner data.</p>}
  </section>;
}

export default function GameDatabaseView({ save, onOpenSkill, onPlanItem, formatDuration }: Props) {
  const [category, setCategory] = useState<Category>('Items');
  const [query, setQuery] = useState('');
  const [skillFilter, setSkillFilter] = useState('');
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<{ category: 'Items' | 'Actions'; id: string } | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const { calculators } = useCalculatorData();
  const { databaseActions, databaseItems, actionsByKey, itemsById } = useMemo(() => {
    const { actions, items } = buildGameDatabase(calculators);
    return {
      databaseActions: actions,
      databaseItems: items,
      actionsByKey: new Map(actions.map((action) => [action.key, action])),
      itemsById: new Map(items.map((item) => [item.id, item])),
    };
  }, [calculators]);
  const selectedItem = selection?.category === 'Items' ? itemsById.get(selection.id) : undefined;
  const selectedAction = selection?.category === 'Actions' ? actionsByKey.get(selection.id) : undefined;
  const actionSkill = selectedAction?.skill === 'Shop' ? undefined : selectedAction?.skill;
  useEffect(() => {
    if (selection) detailHeading.current?.focus();
  }, [selection]);

  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = (value: string) => terms.every((term) => value.toLowerCase().includes(term));
  const results = category === 'Items' ? databaseItems.filter(({ name, id }) => matches(`${name} ${id}`))
    : category === 'Actions' ? databaseActions
      .filter(({ name, skill, group }) => (!skillFilter || skill === skillFilter) && matches(`${name} ${skill} ${group ?? ''}`))
      .map(({ key, name, skill }) => ({ id: key, name, skill }))
    : skillCatalog.filter(matches).map((skill) => ({ id: skill, name: skill }));
  const visibleResults = results.slice(page * pageSize, (page + 1) * pageSize);

  function browse(nextCategory: Category, nextSkill = '') {
    setCategory(nextCategory);
    setQuery('');
    setSkillFilter(nextSkill);
    setPage(0);
    setSelection(null);
  }

  function follow(nextCategory: 'Items' | 'Actions', id: string) {
    browse(nextCategory);
    const entry = nextCategory === 'Items' ? itemsById.get(id) : actionsByKey.get(id);
    setQuery(entry?.name ?? '');
    setSelection({ category: nextCategory, id });
  }

  return <div className="content-wrap">
    <section className="page-heading">
      <div className="heading-icon"><Search size={21} /></div>
      <div><h1>Game database</h1><p className="heading-subtitle">Browse the game data bundled with the planner.</p></div>
    </section>
    <div className="target-mode database-tabs" role="group" aria-label="Database category">
      {categories.map((name) => <button key={name} type="button" className={name === category ? 'selected' : undefined}
        aria-pressed={name === category} onClick={() => browse(name)}>{name}</button>)}
    </div>
    {category === 'XP table' ? <section className="planner-checklist">
      <h2>Level requirements</h2>
      <div className="planner-table-wrap"><table className="planner-table">
        <thead><tr><th scope="col">Level</th><th scope="col">Total XP</th><th scope="col">XP from previous level</th></tr></thead>
        <tbody>{xpAtLevelTable.map((xp, index) => <tr key={index}>
          <th scope="row">{index + 1}</th><td>{number.format(xp)}</td>
          <td>{index === 0 ? '—' : number.format(xp - xpAtLevelTable[index - 1])}</td>
        </tr>)}</tbody>
      </table></div>
      <a className="database-link" href={xpTableSource.url} target="_blank" rel="noreferrer">XP table source</a>
    </section> : <section className="calculator-grid">
      <div className="input-panel database-results">
        <label><span className="field-label">SEARCH {category.toUpperCase()}</span>
          <span className="search-input-wrap"><input type="search" value={query}
            placeholder={`Search ${category.toLowerCase()}`} onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }} /></span>
        </label>
        {category === 'Actions' && <label><span className="field-label">SKILL</span>
          <span className="select-wrap target-select database-select">
            <select value={skillFilter} onChange={(event) => { setSkillFilter(event.target.value); setPage(0); }}>
              <option value="">All skills</option>
              {[...skillCatalog, 'Shop'].map((skill) => <option key={skill}>{skill}</option>)}
            </select><ChevronDown size={16} aria-hidden="true" />
          </span>
        </label>}
        <p className="planner-note" role="status">{results.length
          ? `${number.format(page * pageSize + 1)}–${number.format(page * pageSize + visibleResults.length)} of ${number.format(results.length)}`
          : 'No matches.'}</p>
        <ul className="database-results-list">{visibleResults.map((result) => <li key={result.id}>
          {category === 'Skills' ? <div className="database-skill-row">
            <button className="database-link" type="button" onClick={() => onOpenSkill(result.id as SkillId)}>{result.name}</button>
            {databaseActions.some(({ skill }) => skill === result.id) && <button className="secondary-button"
              type="button" aria-label={`Browse ${result.name} actions`} onClick={() => browse('Actions', result.id)}>Browse actions</button>}
          </div> : <button className="database-result" type="button" aria-pressed={selection?.id === result.id}
            onClick={() => setSelection({ category, id: result.id })}>
            {result.name}{'skill' in result && typeof result.skill === 'string' && <small>{result.skill}</small>}
          </button>}
        </li>)}</ul>
        {results.length > pageSize && <div className="profile-actions">
          <button className="secondary-button" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="secondary-button" type="button" disabled={(page + 1) * pageSize >= results.length}
            onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </div>
      <div className="results-panel database-detail">
        <h2 ref={detailHeading} tabIndex={-1}>{selectedItem?.name ?? selectedAction?.name ?? category}</h2>
        {selectedItem ? <>
          <p className="planner-note">{save ? `${number.format(save.bank.items[selectedItem.id] ?? 0)} in ${save.name || 'your character'}’s bank` : 'Import a character to see how many are in your bank.'}</p>
          {selectedItem.canPlan && <button className="primary-button" type="button" onClick={() => onPlanItem(selectedItem.id)}>Plan this item</button>}
          <ActionList title="Known sources" actions={selectedItem.sources} onSelect={(action) => follow('Actions', action.key)} />
          <ActionList title="Used by" actions={selectedItem.uses} onSelect={(action) => follow('Actions', action.key)} />
        </> : selectedAction ? <>
          <p className="planner-note">{[selectedAction.skill, selectedAction.group,
            selectedAction.skill === 'Shop' || selectedAction.hasLevelRequirement === false ? undefined : `Level ${selectedAction.requiredLevel}`]
            .filter(Boolean).join(' · ')}</p>
          {selectedAction.prerequisite && <p className="planner-warning">{selectedAction.prerequisite}</p>}
          {selectedAction.gameDataStatus && <p className={`planner-note game-data-note ${selectedAction.gameDataStatus}`}>
            {selectedAction.gameDataStatus === 'added' ? 'New in the imported game data.'
              : selectedAction.gameDataStatus === 'missing' ? 'Not in the imported game data; shown with the bundled values.'
              : `Updated from the imported game data: ${selectedAction.gameDataNotes?.join('; ')}.`}
          </p>}
          {selectedAction.skill !== 'Shop' && <p className="planner-note">
            {number.format(selectedAction.baseXp)} base XP
            {selectedAction.timing && ` · ${selectedAction.timing.label} ${formatDuration(selectedAction.timing.seconds)}`}
          </p>}
          {selectedAction.costs?.map((cost) => <p className="planner-note" key={cost.name}>{number.format(cost.quantity)} {cost.name}</p>)}
          {([['Inputs', selectedAction.inputs], ['Outputs and drops', selectedAction.outputs]] as const).map(([label, amounts]) => (
            amounts.length > 0 && <section className="database-relations" key={label}>
              <h3>{label}</h3><ul>{amounts.map((item, index) => <li key={`${item.itemId}:${index}`}>
                <button className="database-link" type="button" onClick={() => follow('Items', item.itemId)}>{item.itemName}</button>
                <span className="planner-note"> · {number.format(item.quantity)}{item.note && ` (${item.note})`}
                  {'chance' in item && typeof item.chance === 'number' && item.chance < 1 && ` · ${number.format(item.chance * 100)}% chance`}
                </span>
              </li>)}</ul>
            </section>
          ))}
          <div className="profile-actions">
            {actionSkill && <button className="primary-button" type="button"
              onClick={() => onOpenSkill(actionSkill, selectedAction.id)}>Open calculator</button>}
            <a className="secondary-button profile-action" href={selectedAction.source} target="_blank" rel="noreferrer">Source data <ExternalLink size={13} aria-hidden="true" /></a>
          </div>
        </> : <p className="planner-note">{category === 'Skills' ? 'Open a skill calculator or browse its documented actions.' : 'Select a result to see its details.'}</p>}
      </div>
    </section>}
  </div>;
}
