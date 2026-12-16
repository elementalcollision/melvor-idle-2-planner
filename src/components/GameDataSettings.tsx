import { AlertTriangle, Check, Copy, Database, Trash2 } from 'lucide-react';
import { useState, type ChangeEvent, type DragEvent } from 'react';
import { gameDataLabel, type GameDataState } from '../gamedata/useGameData';

/** Where Steam installs the game's data pack on a Mac. */
const MAC_PACK_PATH = '~/Library/Application Support/Steam/steamapps/common/Melvor Idle 2/Melvor2.app/Contents/Resources/Melvor2.pck';

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

function GameDataSettings({ state, bundledBuild }: { state: GameDataState; bundledBuild: string }) {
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

      <label
        className={`save-file-picker game-data-picker${dragging ? ' drop-active' : ''}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <Database size={21} />
        <strong>{busy ? 'Reading game data…' : 'Choose or drop Melvor2.pck'}</strong>
        <span>or MelvorBase.json · only the data package is read</span>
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
      </div>}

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
