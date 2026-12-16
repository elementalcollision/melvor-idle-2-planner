import { AlertTriangle, Check, Copy, FileUp, FolderOpen, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type DragEvent } from 'react';
import { levelForXp } from '../data/xp-table';
import type { CharacterProfile, DecodedSave, SaveDirectoryPreference } from '../schemas/save';
import { decodeCompressedSave, decodeSaveBase64, isSaveFileName, saveCompatibility } from '../save/decoder';
import {
  describeFolderError,
  folderFromDrop,
  hasFolderPermission,
  listSaveFiles,
  loadSaveFromFolder,
  MAC_SAVE_FOLDER,
  pickSaveFolder,
  readSaveBytes,
  rememberedSaveFolder,
  rememberSaveFolder,
  supportsFolderAccess,
  type FolderHandle,
  type SaveFolderFile,
} from '../save/save-folder';
import { deleteCharacterProfile, listCharacterProfiles, saveCharacterProfile } from '../storage/profiles';

interface SaveImportDialogProps {
  onClose: () => void;
  initialLocation: SaveDirectoryPreference | null;
  onLocationChange: (location: SaveDirectoryPreference) => void;
  onLoaded: (save: DecodedSave, source?: 'profile', fileModifiedAt?: number) => void;
  onUseWoodcuttingXp: (xp: number) => void;
  /** Present when the planner's server can read the game's saves on this computer. */
  localSave?: { folder: string; onUseLatest: () => void };
}

function formatInteger(value: string): string {
  try {
    return BigInt(value).toLocaleString('en-US');
  } catch {
    return value;
  }
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KiB` : `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatModified(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

function SaveImportDialog({ onClose, initialLocation, onLocationChange, onLoaded, onUseWoodcuttingXp, localSave }: SaveImportDialogProps) {
  const folderAccess = supportsFolderAccess();
  const [mode, setMode] = useState<'folder' | 'file' | 'paste'>(folderAccess ? 'folder' : 'file');
  const [folder, setFolder] = useState<FolderHandle | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [fileName, setFileName] = useState(initialLocation?.fileName ?? '');
  const [saveFiles, setSaveFiles] = useState<SaveFolderFile[]>([]);
  const [saveString, setSaveString] = useState('');
  const [decoded, setDecoded] = useState<DecodedSave | null>(null);
  const [profiles, setProfiles] = useState<CharacterProfile[]>([]);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const woodcutting = decoded?.skills.find((skill) => skill.name.toLowerCase() === 'woodcutting');
  const compatibility = decoded ? saveCompatibility(decoded) : null;

  function showDecoded(save: DecodedSave, fileModifiedAt?: number) {
    setDecoded(save);
    onLoaded(save, undefined, fileModifiedAt);
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (reason) {
      setError(describeFolderError(reason));
    } finally {
      setBusy(false);
    }
  }

  const decodeFile = (file: File) => run(async () => {
    setDecoded(null);
    showDecoded(await decodeCompressedSave(await readSaveBytes(file)), undefined);
  });

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void decodeFile(file);
  }

  const decodePasted = () => run(async () => {
    setDecoded(null);
    showDecoded(await decodeSaveBase64(saveString));
  });

  async function useFolder(handle: FolderHandle, preferredFile = '') {
    setFolder(handle);
    setNeedsReconnect(false);
    const files = await listSaveFiles(handle);
    const selected = files.some((file) => file.name === preferredFile) ? preferredFile : files[0]?.name ?? '';
    setSaveFiles(files);
    setFileName(selected);
    onLocationChange({ directory: handle.name, fileName: selected });
    if (files.length === 0) {
      setError(`No save_*.sav files were found in “${handle.name}”. Choose the “Melvor Idle 2” folder or its saves folder.`);
    }
  }

  const chooseFolder = () => run(async () => {
    const handle = await pickSaveFolder();
    await rememberSaveFolder(handle);
    await useFolder(handle);
  });

  const reconnectFolder = () => run(async () => {
    if (!folder) return;
    if (!(await hasFolderPermission(folder, true))) throw new Error('Access to the save folder was not granted.');
    await useFolder(folder, fileName);
  });

  const loadSelectedSave = () => run(async () => {
    if (!folder || !fileName) return;
    setDecoded(null);
    const result = await loadSaveFromFolder(folder, fileName);
    if (!result) return;
    onLocationChange({ directory: folder.name, fileName: result.file.name });
    showDecoded(result.save, result.file.lastModified);
  });

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
    const files = [...event.dataTransfer.files];
    // Handles must be requested before the drop event returns.
    const pendingFolders = items.map((item) => folderFromDrop(item).catch(() => null));
    void run(async () => {
      const dropped = (await Promise.all(pendingFolders)).find(Boolean);
      if (dropped) {
        await rememberSaveFolder(dropped);
        setMode('folder');
        await useFolder(dropped);
        return;
      }
      const saveFile = files.find((file) => isSaveFileName(file.name) || file.name.endsWith('.sav'));
      if (!saveFile) throw new Error('Drop the game’s save folder or a .sav file.');
      setDecoded(null);
      showDecoded(await decodeCompressedSave(await readSaveBytes(saveFile)), undefined);
    });
  }

  async function copySavePath() {
    try {
      await navigator.clipboard.writeText(MAC_SAVE_FOLDER);
      setPathCopied(true);
      window.setTimeout(() => setPathCopied(false), 2000);
    } catch {
      setPathCopied(false);
    }
  }

  useEffect(() => {
    void loadProfiles();
    void (async () => {
      try {
        const remembered = await rememberedSaveFolder();
        if (!remembered) return;
        setFolder(remembered);
        if (await hasFolderPermission(remembered, false)) await useFolder(remembered, initialLocation?.fileName ?? '');
        else setNeedsReconnect(true);
      } catch (reason) {
        setError(describeFolderError(reason));
      }
    })();
  }, []);

  async function loadProfiles() {
    try {
      setProfiles(await listCharacterProfiles());
    } catch (reason) {
      setProfileMessage(describeFolderError(reason));
    }
  }

  async function persistDecodedProfile() {
    if (!decoded) return;
    setProfileBusy(true);
    setProfileMessage(null);
    try {
      await saveCharacterProfile(decoded);
      await loadProfiles();
      setProfileMessage('Profile saved on this device.');
    } catch (reason) {
      setProfileMessage(describeFolderError(reason));
    } finally {
      setProfileBusy(false);
    }
  }

  function loadSavedProfile(profile: CharacterProfile) {
    setDecoded(profile.data);
    onLoaded(profile.data, 'profile');
    setProfileMessage(null);
  }

  async function removeSavedProfile(profile: CharacterProfile) {
    setProfileBusy(true);
    setProfileMessage(null);
    try {
      await deleteCharacterProfile(profile.id);
      await loadProfiles();
      if (decoded?.uuid === profile.id) setDecoded(null);
    } catch (reason) {
      setProfileMessage(describeFolderError(reason));
    } finally {
      setProfileBusy(false);
    }
  }

  const macHint = isMac && <div className="save-path-hint">
    <span>On a Mac the saves are in</span>
    <code>{MAC_SAVE_FOLDER}</code>
    <button className="text-icon-button" type="button" onClick={() => void copySavePath()} title="Copy folder path" aria-label="Copy save folder path">
      {pathCopied ? <Check size={13} /> : <Copy size={13} />}
    </button>
    <small>That folder is hidden in Finder dialogs. In the picker press ⌘⇧G and paste the path, or drag the folder here from Finder.</small>
  </div>;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section
        className={`save-dialog${dragging ? ' drop-active' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-dialog-title"
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
        onDrop={handleDrop}
      >
        <header className="save-dialog-header">
          <div><p className="section-kicker">LOCAL CHARACTER DATA</p><h2 id="save-dialog-title">Import save</h2></div>
          <button className="icon-button" type="button" title="Close" aria-label="Close save import" onClick={onClose}><X size={17} /></button>
        </header>

        {localSave && !decoded && <section className="local-save-callout">
          <div><strong>Your latest save loads by itself</strong><span>The planner reads the game's newest save from {localSave.folder} and keeps it current while the game autosaves. Loading something here pauses that until you go back.</span></div>
          <button className="primary-button" type="button" onClick={localSave.onUseLatest}>Use latest local save</button>
        </section>}
        {profiles.length > 0 && !decoded && <section className="saved-profiles">
          <div className="profiles-heading"><span className="field-label">SAVED PROFILES</span><span>{profiles.length}</span></div>
          <ul>
            {profiles.map((profile) => <li key={profile.id}>
              <button className="profile-load-button" type="button" onClick={() => loadSavedProfile(profile)} disabled={profileBusy}>
                <strong>{profile.name || 'Unnamed character'}</strong>
                <span>{profile.mode} · {profile.data.skills.length} skills · saved {new Date(profile.importedAt).toLocaleDateString()}</span>
              </button>
              <button className="profile-delete-button" type="button" title={`Delete ${profile.name}`} aria-label={`Delete ${profile.name}`} onClick={() => void removeSavedProfile(profile)} disabled={profileBusy}><Trash2 size={14} /></button>
            </li>)}
          </ul>
        </section>}
        {!decoded && <>
          <div className="target-mode import-mode" role="group" aria-label="Save input method">
            <button type="button" className={mode === 'folder' ? 'selected' : ''} aria-pressed={mode === 'folder'} onClick={() => { setMode('folder'); setError(null); }}>Save folder</button>
            <button type="button" className={mode === 'file' ? 'selected' : ''} aria-pressed={mode === 'file'} onClick={() => { setMode('file'); setError(null); }}>Choose .sav</button>
            <button type="button" className={mode === 'paste' ? 'selected' : ''} aria-pressed={mode === 'paste'} onClick={() => { setMode('paste'); setError(null); }}>Paste string</button>
          </div>

          {mode === 'folder' ? <div className="save-directory-picker">
            {!folderAccess ? <p className="import-warning"><AlertTriangle size={14} />This browser cannot keep access to a folder, so automatic refresh is unavailable. Use Chrome, Edge, Brave or Arc for that, or choose the .sav file instead.</p> : <>
              {needsReconnect && folder ? <button className="primary-button choose-directory-button" type="button" onClick={() => void reconnectFolder()} disabled={busy}>
                <FolderOpen size={15} />Allow access to “{folder.name}” again
              </button> : <button className="secondary-button choose-directory-button" type="button" onClick={() => void chooseFolder()} disabled={busy}>
                <FolderOpen size={15} />{folder ? 'Choose a different folder' : 'Choose save folder'}
              </button>}
              {folder && !needsReconnect && <div className="directory-path" title={folder.name}>{folder.name}</div>}
              {folder && !needsReconnect && <button className="refresh-list-button" type="button" onClick={() => void run(() => useFolder(folder, fileName))} disabled={busy}>
                <RefreshCw size={13} className={busy ? 'spinning' : ''} />Refresh file list
              </button>}
              {saveFiles.length > 0 && <>
                <label className="field-label" htmlFor="save-file-select">CHARACTER SAVE</label>
                <span className="select-wrap save-file-select-wrap">
                  <select id="save-file-select" value={fileName} onChange={(event) => {
                    setFileName(event.target.value);
                    if (folder) onLocationChange({ directory: folder.name, fileName: event.target.value });
                  }} disabled={busy}>
                    {saveFiles.map((file) => <option key={file.name} value={file.name}>{file.name} · {formatBytes(file.sizeBytes)} · {formatModified(file.lastModified)}</option>)}
                  </select>
                  <span className="select-caret" aria-hidden="true">⌄</span>
                </span>
                <button className="primary-button decode-button" type="button" onClick={() => void loadSelectedSave()} disabled={busy || !fileName}>
                  {busy ? 'Reading save…' : 'Import selected save'}
                </button>
              </>}
            </>}
            {macHint}
          </div> : mode === 'file' ? <>
            <label className="save-file-picker">
              <FileUp size={21} />
              <strong>Choose or drop a save file</strong>
              <span>save_*.sav, up to 16 MiB</span>
              <input type="file" accept=".sav,application/octet-stream" onChange={handleFileChange} disabled={busy} />
            </label>
            {macHint}
          </> : <>
            <label className="field-label" htmlFor="save-string-input">EXPORTED SAVE STRING</label>
            <textarea
              id="save-string-input"
              className="save-string-input"
              value={saveString}
              onChange={(event) => setSaveString(event.target.value)}
              placeholder="Paste the exported Base64 save string"
              spellCheck={false}
              disabled={busy}
            />
            <button className="primary-button decode-button" type="button" onClick={() => void decodePasted()} disabled={busy || !saveString.trim()}>
              {busy ? 'Decoding…' : 'Decode save'}
            </button>
          </>}
        </>}

        {busy && <p className="import-status" role="status">Reading save locally…</p>}
        {error && <p className="import-error" role="alert"><AlertTriangle size={15} />{error}</p>}
        {profileMessage && <p className="profile-message" role="status">{profileMessage}</p>}

        {decoded && <div className="decoded-save" aria-live="polite">
          <div className="decoded-save-heading"><span className="decoded-check"><Check size={15} /></span><div><strong>{decoded.name || 'Unnamed character'}</strong><span>{decoded.mode || 'Unknown mode'} · Save version {decoded.version}</span></div></div>
          <dl className="save-facts">
            <div><dt>SAVED</dt><dd>{new Date(decoded.savedAt).toLocaleString()}</dd></div>
            <div><dt>TOTAL LEVEL</dt><dd>{decoded.totalLevel.toLocaleString('en-US')}</dd></div>
            <div><dt>SKILLS</dt><dd>{decoded.skills.length}</dd></div>
            <div><dt>BANK ITEMS</dt><dd>{Object.keys(decoded.bank.items).length}</dd></div>
            <div><dt>GOLD PIECES</dt><dd>{formatInteger(decoded.gp)}</dd></div>
            <div><dt>BANK STACKS</dt><dd>{decoded.bank.stacks}</dd></div>
          </dl>
          {woodcutting && <p className="woodcutting-found">Woodcutting: level {woodcutting.level ?? levelForXp(woodcutting.xp)} · {woodcutting.xp.toLocaleString('en-US')} XP</p>}
          {compatibility && !compatibility.verified && <p className="import-warning"><AlertTriangle size={14} />{compatibility.message}</p>}
          <details className="import-skills">
            <summary>Skills ({decoded.skills.length})</summary>
            <ul>{decoded.skills.map((skill) => <li key={skill.name}><span>{skill.name}</span><span>Lv. {skill.level ?? levelForXp(skill.xp)} · {skill.xp.toLocaleString('en-US')} XP</span></li>)}</ul>
          </details>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onClose}>Close</button>
            <button className="secondary-button" type="button" onClick={() => void persistDecodedProfile()} disabled={profileBusy}><Save size={14} />{profileBusy ? 'Saving…' : 'Save profile'}</button>
            <button className="primary-button" type="button" disabled={!woodcutting} onClick={() => woodcutting && onUseWoodcuttingXp(woodcutting.xp)}>Use Woodcutting XP</button>
          </div>
        </div>}
        <p className="dialog-privacy">Read-only: the planner never writes to your save, and it skips the folder that holds your account token. Decoding happens in this browser; nothing is uploaded.</p>
      </section>
    </div>
  );
}

export default SaveImportDialog;
