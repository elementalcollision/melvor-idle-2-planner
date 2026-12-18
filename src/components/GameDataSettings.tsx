import { AlertTriangle, Check, Copy, Database, Trash2 } from 'lucide-react';
import { useState, type ChangeEvent, type DragEvent } from 'react';
import type { CalculatorData } from '../gamedata/calculator-data';
import { gameDataLabel, type GameDataState } from '../gamedata/useGameData';

/** Where Steam installs the game's data pack on a Mac. */
const MAC_PACK_PATH = '~/Library/Application Support/Steam/steamapps/common/Melvor Idle 2/Melvor2.app/Contents/Resources/Melvor2.pck';

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

function CalculatorChanges({ data }: { data: CalculatorData }) {
  const [open, setOpen] = useState(false);
  if (data.error) return <p className="import-error" role="alert"><AlertTriangle size={15} />{data.error}</p>;
  if (!data.sourceId) return null;
  const { updated, added, notAdded, missing } = data.summary;
  const parts = [
    updated > 0 && `${updated} updated`,
    added > 0 && `${added} added`,
    notAdded > 0 && `${notAdded} not modelled yet`,
    missing > 0 && `${missing} no longer in the game data`,
  ].filter(Boolean);
  const changed = data.reports.filter((report) => report.updated.length + report.added.length + report.notAdded.length + report.missing.length > 0);
  return <div className="game-data-changes">
    <strong>Calculator recipes: {parts.length > 0 ? parts.join(', ') : 'the game data matches the bundled recipes'}</strong>
    {changed.length > 0 && <button type="button" className="text-button" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide details' : 'Show details'}</button>}
    {open && <ul>{changed.flatMap((report) => [
      ...report.updated.map(({ name, notes }) => <li key={`${report.skill}-u-${name}`}>{report.skill} · {name}: {notes.join('; ')}</li>),
      ...report.added.map((name) => <li key={`${report.skill}-a-${name}`}>{report.skill} · {name}: new</li>),
      ...report.notAdded.map((name, index) => <li key={`${report.skill}-n-${name}-${index}`}>{report.skill} · {name}: in the game, not modelled by this calculator yet</li>),
      ...report.missing.map((name) => <li key={`${report.skill}-m-${name}`}>{report.skill} · {name}: not in the game data, bundled values kept</li>),
    ])}</ul>}
  </div>;
}

interface IconSettings {
  /** Objects shown with a picture now. */
  shown: number;
  /** Pictures imported from the game. */
  available: number;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

function IconSetting({ icons }: { icons: IconSettings }) {
  const status = icons.available === 0
    ? 'None imported yet. Import Melvor2.pck above, or run npm run ingest, to read them from your install.'
    : `${icons.available.toLocaleString()} pictures from your install. They are the game's own art, kept on this computer and never uploaded.`;
  return <label className="setting-row" htmlFor="show-game-icons">
    <span className="setting-copy"><strong>Show the game's icons</strong><small>{status}</small></span>
    <input id="show-game-icons" className="setting-checkbox" type="checkbox" checked={icons.enabled} disabled={icons.available === 0}
      onChange={(event) => icons.onToggle(event.target.checked)} />
  </label>;
}

function GameDataSettings({ state, bundledBuild, calculatorData, icons }: { state: GameDataState; bundledBuild: string; calculatorData: CalculatorData; icons: IconSettings }) {
  const { active, packs, busy, error, lastImport } = state;
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void state.importFile(file);
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void state.importFile(file);
  }

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(MAC_PACK_PATH);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="game-data-title">
      <div className="settings-section-heading"><span className="section-kicker">GAME VERSION</span><h2 id="game-data-title">Game data</h2></div>
      <div className="setting-detail"><span>IN USE</span><strong>{active
        ? `${gameDataLabel(active)} · ${active.summary.totalObjects.toLocaleString()} objects · imported ${new Date(active.importedAt).toLocaleDateString()}`
        : `Bundled planner data (game build ${bundledBuild})`}</strong></div>
      <p className="setting-hint">Import the data from your installed game after each update so new items, recipes and requirements appear the same day. It is read from your own copy and stays in this browser.</p>
      <CalculatorChanges data={calculatorData} />

      <label
        className={`save-file-picker game-data-picker${dragging ? ' drop-active' : ''}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <Database size={21} />
        <strong>{busy ? 'Reading game data…' : 'Choose or drop Melvor2.pck'}</strong>
        <span>or MelvorBase.json · only the data package and item and monster pictures are read</span>
        <input type="file" accept=".pck,.json,application/json,application/octet-stream" onChange={handleFile} disabled={busy} />
      </label>

      {isMac && <div className="save-path-hint">
        <span>On a Mac the game data is inside the app bundle:</span>
        <code>{MAC_PACK_PATH}</code>
        <button className="text-icon-button" type="button" onClick={() => void copyPath()} title="Copy path" aria-label="Copy game data path">
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        <small>In the file dialog press ⌘⇧G and paste the path. Developers can instead run <code>npm run ingest</code>, which finds the game and loads the data on the next page load.</small>
      </div>}

      {error && <p className="import-error" role="alert"><AlertTriangle size={15} />{error}</p>}
      {lastImport && <div className="game-data-changes" role="status">
        <strong>{lastImport.alreadyKnown ? `${lastImport.label} was already imported; it is now in use.` : `Imported ${lastImport.label}.`}</strong>
        {lastImport.changes && <ul>{lastImport.changes.map((line) => <li key={line}>{line}</li>)}</ul>}
        {lastImport.icons ? <span>Read {lastImport.icons.toLocaleString()} icons from the pack.</span> : null}
      </div>}
      <IconSetting icons={icons} />

      {packs.length > 0 && <ul className="game-data-list">
        {packs.map((pack) => <li key={pack.id}>
          <button type="button" className={pack.id === active?.id ? 'selected' : ''} onClick={() => void state.activate(pack.id)} disabled={busy || pack.id === active?.id}>
            <strong>{gameDataLabel(pack)}</strong>
            <span>{pack.source.fileName} · {pack.summary.totalObjects.toLocaleString()} objects · {new Date(pack.importedAt).toLocaleString()}</span>
          </button>
          <button type="button" className="profile-delete-button" title={`Delete ${gameDataLabel(pack)}`} aria-label={`Delete ${gameDataLabel(pack)}`} onClick={() => void state.remove(pack.id)} disabled={busy}><Trash2 size={14} /></button>
        </li>)}
        {active && <li><button type="button" onClick={() => void state.activate(null)} disabled={busy}><strong>Use bundled planner data</strong><span>Switch back if an import misbehaves</span></button></li>}
      </ul>}
    </section>
  );
}

export default GameDataSettings;
