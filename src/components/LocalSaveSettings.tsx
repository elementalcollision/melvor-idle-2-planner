import { AlertTriangle, ChevronDown, RefreshCw } from 'lucide-react';
import type { LocalSaveState } from '../save/useLocalSave';

const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

/** How often the planner asks its server whether the game wrote a newer save. */
export const localSaveCheckSeconds = 15;

function LocalSaveSettings({ state }: { state: LocalSaveState }) {
  const { status, follow, path, paused, active, loading, error, lastLoaded } = state;
  return (
    <section className="settings-section" aria-labelledby="local-save-title">
      <div className="settings-section-heading"><span className="section-kicker">AUTOSAVE</span><h2 id="local-save-title">Latest local save</h2></div>
      {status === undefined ? <p className="setting-hint" role="status">Checking for the planner's local server…</p>
        : status === null ? <p className="setting-hint">Not available in this copy of the planner. When the planner runs on the same computer as the game (<code>npm run dev</code> or <code>npm run preview</code>), it reads the newest save from the game's save folder by itself, in any browser and without choosing a folder.</p>
        : <>
          <label className="setting-row" htmlFor="follow-local-save">
            <span className="setting-copy"><strong>Always use the latest local save</strong><small>Loads the game's save when the planner opens and again whenever the game writes it. Checked every {localSaveCheckSeconds} seconds and when you switch back to the planner.</small></span>
            <input id="follow-local-save" className="setting-checkbox" type="checkbox" checked={follow} onChange={(event) => state.setFollow(event.target.checked)} />
          </label>
          <label className="setting-row">
            <span className="setting-copy"><strong>Save to follow</strong><small>The newest save follows whichever character the game saved last.</small></span>
            <span className="select-wrap compact-select">
              <select value={path ?? ''} onFocus={() => void state.reloadStatus()} onChange={(event) => state.setPath(event.target.value || null)}>
                <option value="">Newest save</option>
                {path && !status.saves.some((entry) => entry.path === path) && <option value={path}>{path} (missing)</option>}
                {status.saves.map((entry) => <option key={entry.path} value={entry.path}>
                  {entry.path} · {sizeFormat.format(entry.sizeBytes / 1024)} KB · {new Date(entry.lastModified).toLocaleString()}
                </option>)}
              </select>
              <ChevronDown size={16} aria-hidden="true" />
            </span>
          </label>
          <div className="setting-detail"><span>FOLDER</span><strong className="setting-path">{status.folder}</strong></div>
          <div className="setting-detail"><span>LOADED</span><strong className="setting-path">{lastLoaded
            ? `${lastLoaded.path} · saved by the game ${new Date(lastLoaded.lastModified).toLocaleString()} · checked ${new Date(lastLoaded.checkedAt).toLocaleTimeString()}`
            : 'Nothing loaded from the save folder yet'}</strong></div>
          {!status.exists && <p className="setting-hint">The save folder was not found. If the game keeps its saves somewhere else, start the planner with <code>MELVOR_SAVE_DIR=/path/to/folder npm run dev</code>.</p>}
          {status.exists && status.saves.length === 0 && <p className="setting-hint">No saves in the folder yet. Start a character in the game and it appears here after its first autosave.</p>}
          {follow && paused && <p className="setting-hint">Paused because you loaded another save or a profile. <button type="button" className="inline-button" onClick={() => void state.loadLatest()}>Go back to the latest local save</button></p>}
          {error && <p className="import-error" role="alert"><AlertTriangle size={15} />{error}</p>}
          {!active && !paused && <button type="button" className="secondary-button" onClick={() => void state.loadLatest()} disabled={loading}><RefreshCw size={14} /> Load the latest save now</button>}
        </>}
    </section>
  );
}

export default LocalSaveSettings;
