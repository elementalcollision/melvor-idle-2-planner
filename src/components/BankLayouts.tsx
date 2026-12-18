import { Check, ChevronDown, Copy } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SORT_ORDERS, type BankClassifier } from '../gamedata/bank';
import {
  BankStringError, configEffect, configFromSave, MAX_BANK_TABS, readBankString, writeBankString, type BankConfig,
} from '../gamedata/bank-config';
import {
  CUSTOM_SORT, lockNeeded, rebuildTabs, sortIntoTabs, tidyPlaceholders, type LockOptions, type RebuildOptions, type TidyOptions,
} from '../gamedata/bank-layout';
import type { GameDataPackage } from '../gamedata/game-data';
import type { ProgressContext } from '../gamedata/requirements';
import type { DecodedSave } from '../schemas/save';
import { IconLabel } from './GameIcon';

interface BankLayoutsProps {
  save: DecodedSave;
  data: GameDataPackage;
  context: ProgressContext;
  classifier: BankClassifier;
  /** Bumped by the "Make room" plan: start from your bank and remove placeholders that keep a slot for nothing. */
  makeRoom?: number;
}

type Source = 'bank' | 'paste';
interface Settings { automaticPlaceholders?: boolean; autoSort?: boolean; sorting?: number }

const count = (value: number) => value.toLocaleString('en-US');
const plural = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
const FEW = 6;

function NameList({ ids, context }: { ids: string[]; context: ProgressContext }) {
  const names = ids.slice(0, FEW).map((id) => context.name('Item', id));
  return <>{names.join(', ')}{ids.length > FEW ? ` and ${count(ids.length - FEW)} more` : ''}</>;
}

function Toggle({ checked, onChange, children, disabled }: { checked: boolean; onChange: (value: boolean) => void; children: React.ReactNode; disabled?: boolean }) {
  return <label className={`bank-toggle${disabled ? ' disabled' : ''}`}>
    <input type="checkbox" className="setting-checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    <span>{children}</span>
  </label>;
}

/** Read a layout string, change it, and write one the game imports. Needs only the save and the game data. */
export function BankLayouts({ save, data, context, classifier, makeRoom = 0 }: BankLayoutsProps) {
  const current = useMemo(() => configFromSave(save, ''), [save]);
  const [source, setSource] = useState<Source>(current ? 'bank' : 'paste');
  const [pasteText, setPasteText] = useState('');
  const [pasted, setPasted] = useState<BankConfig | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [rebuild, setRebuild] = useState(false);
  const [rebuildOptions, setRebuildOptions] = useState<Omit<RebuildOptions, 'maxTabs'> & { maxTabs: number | null }>(
    { maxTabs: null, gearApart: true, sellApart: true, orderByUse: false });
  const [tidy, setTidy] = useState(false);
  const [tidyOptions, setTidyOptions] = useState<TidyOptions>({ noUse: true, outgrown: true, spare: false, worn: false });
  const [sort, setSort] = useState(false);
  const [lock, setLock] = useState(false);
  const [lockOptions, setLockOptions] = useState<LockOptions>({ using: false, unlockRest: false });
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (makeRoom === 0) return;
    if (current) setSource('bank');
    setTidy(true);
    setTidyOptions((options) => ({ ...options, noUse: true, outgrown: true }));
    sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [makeRoom, current]);
  const [settings, setSettings] = useState<Settings>({});
  const [name, setName] = useState('Planner layout');
  const [output, setOutput] = useState<{ text: string; error: string | null }>({ text: '', error: null });
  const [copied, setCopied] = useState<'no' | 'yes' | 'selected'>('no');
  const outputRef = useRef<HTMLTextAreaElement>(null);

  // Read a pasted string as it changes; a later paste wins over an earlier one still unpacking.
  useEffect(() => {
    let live = true;
    if (!pasteText.trim()) {
      setPasted(null);
      setPasteError(null);
      return;
    }
    readBankString(pasteText).then(
      (config) => { if (live) { setPasted(config); setPasteError(null); } },
      (error: unknown) => { if (live) { setPasted(null); setPasteError(error instanceof BankStringError ? error.message : 'This string could not be read.'); } },
    );
    return () => { live = false; };
  }, [pasteText]);

  const base = source === 'paste' ? pasted : current;
  // How many tabs the rebuild makes when every skill gets its own; the slider goes up to that.
  const { gearApart, sellApart } = rebuildOptions;
  const naturalTabs = useMemo(() => (base && rebuild
    ? rebuildTabs(base, data, save, classifier, { gearApart, sellApart, orderByUse: false, maxTabs: MAX_BANK_TABS }).tabs.length
    : 0), [base, rebuild, data, save, classifier, gearApart, sellApart]);
  const fixedTabs = (rebuildOptions.gearApart ? 2 : 0) + (rebuildOptions.sellApart ? 1 : 0) + 1;
  const maxTabs = Math.min(rebuildOptions.maxTabs ?? naturalTabs, naturalTabs);

  const result = useMemo(() => {
    if (!base) return null;
    let config: BankConfig = base;
    if (rebuild) config = rebuildTabs(config, data, save, classifier, { ...rebuildOptions, maxTabs });
    else if (sort) config = sortIntoTabs(config, data);
    if (tidy) config = tidyPlaceholders(config, save, classifier, tidyOptions);
    if (lock) config = lockNeeded(config, save, classifier, lockOptions);
    return {
      ...config,
      name: name.trim() || 'Planner layout',
      automaticPlaceholders: settings.automaticPlaceholders ?? config.automaticPlaceholders,
      autoSort: settings.autoSort ?? config.autoSort,
      sorting: settings.sorting ?? config.sorting,
    };
  }, [base, rebuild, rebuildOptions, maxTabs, sort, tidy, tidyOptions, lock, lockOptions, settings, name, data, save, classifier]);
  // How many items sorting would move, for its label.
  const moves = useMemo(() => {
    if (!base) return 0;
    const sorted = sortIntoTabs(base, data);
    return sorted.items.filter((entry, index) => entry.tab !== base.items[index].tab).length;
  }, [base, data]);
  const effect = useMemo(() => (result ? configEffect(result, data, save) : null), [result, data, save]);

  useEffect(() => {
    let live = true;
    setCopied('no');
    if (!result) {
      setOutput({ text: '', error: null });
      return;
    }
    writeBankString(result).then(
      (text) => { if (live) setOutput({ text, error: null }); },
      () => { if (live) setOutput({ text: '', error: 'This browser could not compress the layout.' }); },
    );
    return () => { live = false; };
  }, [result]);

  // Some browsers and app windows refuse the clipboard API; then select the string and try the
  // older copy command, and if that fails too, leave it selected for the player to copy.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output.text);
      setCopied('yes');
    } catch {
      outputRef.current?.focus();
      outputRef.current?.select();
      let done = false;
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
      setCopied(done ? 'yes' : 'selected');
    }
  };

  const used = save.bank.stacks;
  const layoutLocked = save.bank.layout?.settings?.configurationLocked === true;
  const tabName = (index: number) => effect?.tabs[index]?.label || `Tab ${index + 1}`;

  return <section ref={sectionRef} className="settings-section adv-wide bank-layout" aria-labelledby="bank-layout">
    <div className="settings-section-heading"><h2 id="bank-layout">Layout string</h2></div>
    <p className="adv-note">The game can import a whole bank layout from one string: its tabs, which skills each tab collects,
      where every item goes, and the bank’s settings. Start from your bank or a string someone shared, choose what to change, and copy the result into the game.</p>

    <div className="bank-layout-grid">
      <div className="bank-layout-controls">
        <div className="bank-layout-step">
          <span className="field-label">Start from</span>
          <div className="bank-roles" role="group" aria-label="Start from">
            <button type="button" className={source === 'bank' ? 'selected' : ''} aria-pressed={source === 'bank'} disabled={!current}
              onClick={() => setSource('bank')}>Your bank</button>
            <button type="button" className={source === 'paste' ? 'selected' : ''} aria-pressed={source === 'paste'}
              onClick={() => setSource('paste')}>A pasted string</button>
          </div>
          {!current && <p className="adv-note">Import your save again so the planner can read your bank’s layout. You can still paste a string.</p>}
          {source === 'paste' && <>
            <textarea className="save-string-input bank-string-input" value={pasteText} spellCheck={false} aria-label="Bank layout string"
              placeholder="Paste a bank layout string from the game" onChange={(event) => setPasteText(event.target.value)} />
            {pasteError && <p className="import-error" role="alert">{pasteError}</p>}
            {pasted && <p className="adv-note">Read {pasted.name ? <strong>{pasted.name}</strong> : 'a layout'}: {plural(pasted.tabs.length, 'tab')} and {plural(pasted.items.length, 'item')}.</p>}
          </>}
        </div>

        <fieldset className="bank-layout-step" disabled={!base}>
          <legend className="field-label">Change</legend>
          <Toggle checked={rebuild} onChange={setRebuild}>
            <strong>Rebuild the tabs by skill</strong>
            <small>Each tab holds what one or more skills make and collects those skills, so new items land in the same tab.</small>
          </Toggle>
          {rebuild && <div className="bank-layout-options">
            <label className="bank-range">
              <span>At most <strong>{plural(maxTabs, 'tab')}</strong></span>
              <input type="range" min={Math.min(fixedTabs + 1, naturalTabs)} max={Math.max(naturalTabs, 1)} value={maxTabs}
                onChange={(event) => setRebuildOptions({ ...rebuildOptions, maxTabs: Number(event.target.value) })} />
              <small>{maxTabs < naturalTabs ? 'Skills that share the most items share a tab.' : 'Every skill gets its own tab.'}</small>
            </label>
            <Toggle checked={rebuildOptions.gearApart} onChange={(value) => setRebuildOptions({ ...rebuildOptions, gearApart: value })}>
              Gear and tools in tabs of their own <small>Potions and other toolbelt items you use up stay with the skill that makes them.</small>
            </Toggle>
            <Toggle checked={rebuildOptions.sellApart} onChange={(value) => setRebuildOptions({ ...rebuildOptions, sellApart: value })}>
              Items to sell in a last tab <small>Items nothing uses and gear you have outgrown, so you can select the tab and sell.</small>
            </Toggle>
            <Toggle checked={rebuildOptions.orderByUse} onChange={(value) => {
              setRebuildOptions({ ...rebuildOptions, orderByUse: value });
              // The custom order only holds if the string asks for it, so drop any order picked below.
              if (value) setSettings(({ sorting: _sorting, ...rest }) => rest);
            }}>
              Order each tab by what items are for <small>Switches the bank to custom order so it holds.</small>
            </Toggle>
          </div>}

          <Toggle checked={sort && !rebuild} onChange={setSort} disabled={rebuild}>
            <strong>Sort items into your tabs</strong>
            <small>{rebuild ? 'Rebuilding already puts every item in the tab that collects it.'
              : moves === 0 ? 'Keeps your tabs. Every item already sits in the tab that collects its skill.'
                : `Keeps your tabs and moves ${plural(moves, 'item')} to the first tab that collects their skill, the tab the game sends new ones to.`}</small>
          </Toggle>

          <Toggle checked={tidy} onChange={setTidy}>
            <strong>Remove placeholders that keep a slot for nothing</strong>
            <small>An empty placeholder whose flag goes off is removed when you import, which frees its slot.</small>
          </Toggle>
          {tidy && <div className="bank-layout-options">
            <Toggle checked={tidyOptions.noUse} onChange={(value) => setTidyOptions({ ...tidyOptions, noUse: value })}>
              Items nothing uses, and collectables <small>Held ones free their slot when you sell them.</small>
            </Toggle>
            <Toggle checked={tidyOptions.outgrown} onChange={(value) => setTidyOptions({ ...tidyOptions, outgrown: value })}>
              Gear you have outgrown <small>You own gear for the slot that is as good or better on every stat. Held ones free their slot when you sell them.</small>
            </Toggle>
            <Toggle checked={tidyOptions.spare} onChange={(value) => setTidyOptions({ ...tidyOptions, spare: value })}>
              Gear and tools you aren’t wearing
            </Toggle>
            <Toggle checked={tidyOptions.worn} onChange={(value) => setTidyOptions({ ...tidyOptions, worn: value })}>
              Gear you wear and toolbelt items <small>When you take one off, it returns to the tab this layout gives it.</small>
            </Toggle>
          </div>}

          <Toggle checked={lock} onChange={setLock}>
            <strong>Lock items you must keep</strong>
            <small>Quest hand-ins, keys, gear you wear and collectables. The game won’t sell a locked item, and selling selected items skips it.</small>
          </Toggle>
          {lock && <div className="bank-layout-options">
            <Toggle checked={lockOptions.using} onChange={(value) => setLockOptions({ ...lockOptions, using: value })}>
              Items you still use too <small>Ingredients, food, potions and chests. You’ll have to unlock one to sell some of it.</small>
            </Toggle>
            <Toggle checked={lockOptions.unlockRest} onChange={(value) => setLockOptions({ ...lockOptions, unlockRest: value })}>
              Unlock everything else
            </Toggle>
          </div>}
        </fieldset>

        {result && <fieldset className="bank-layout-step">
          <legend className="field-label">Bank settings in the string</legend>
          <Toggle checked={result.automaticPlaceholders} onChange={(value) => setSettings({ ...settings, automaticPlaceholders: value })}>
            Automatic placeholders <small>Off stops the game keeping a slot for each item that runs out.</small>
          </Toggle>
          <Toggle checked={result.autoSort} onChange={(value) => setSettings({ ...settings, autoSort: value })}>Auto-sort</Toggle>
          <label className="bank-select">
            <span>Order</span>
            <span className="select-wrap"><select value={result.sorting} onChange={(event) => setSettings({ ...settings, sorting: Number(event.target.value) })}>
              {SORT_ORDERS.map((label, index) => <option key={label} value={index}>{label}</option>)}
              {!(result.sorting in SORT_ORDERS) && <option value={result.sorting}>Unknown ({result.sorting})</option>}
            </select><ChevronDown size={14} /></span>
          </label>
          {result.sorting !== CUSTOM_SORT && <p className="adv-note">Items in a tab follow the order above; only custom order keeps the layout’s own order.</p>}
          <label className="bank-name">
            <span>Name</span>
            <span className="number-input-wrap"><input type="text" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} aria-label="Layout name" /></span>
          </label>
        </fieldset>}
      </div>

      <div className="bank-layout-result" aria-live="polite">
        {!result || !effect ? <p className="unlock-empty">{source === 'paste' ? 'Paste a layout string to see what it would do to your bank.' : 'Your bank’s layout could not be read.'}</p> : <>
          <p className="bank-headline">
            <strong>{count(effect.usedAfter)}</strong> slots used after importing
            {effect.freed.length > 0 && <span className="bank-free">{plural(effect.freed.length, 'slot')} freed</span>}
          </p>
          <ul className="bank-layout-facts">
            <li>{plural(effect.tabs.length, 'tab')}, {plural(result.items.length, 'item')} listed; your bank uses {count(used)} slots now.</li>
            {effect.sameAsBank && <li className="good">This is your bank as it stands. Keep the string as a backup you can import later.</li>}
            {effect.placeholdersOff > 0 && <li>{plural(effect.placeholdersOff, 'more slot')} free up as you sell or use up items whose placeholder is now off.</li>}
            {lock && <li>{plural(result.items.filter((entry) => entry.locked).length, 'item')} locked.</li>}
            {effect.notHeld > 0 && <li>{plural(effect.notHeld, 'listed item')} you don’t have yet; each goes to its tab when you get it.</li>}
          </ul>
          {(effect.notListed.length > 0 || effect.unknownItems.length > 0 || effect.unknownSkills.length > 0 || effect.badTabs > 0
            || effect.duplicates > 0 || effect.tooManyTabs || effect.rerouted.length > 0) && <ul className="bank-warnings">
            {effect.notListed.length > 0 && <li>{plural(effect.notListed.length, 'item')} in your bank aren’t in this layout and will sit in {tabName(0)}: <NameList ids={effect.notListed} context={context} />.</li>}
            {effect.unknownItems.length > 0 && <li>The game doesn’t know {plural(effect.unknownItems.length, 'listed item')} and will skip them: {effect.unknownItems.slice(0, FEW).join(', ')}{effect.unknownItems.length > FEW ? '…' : ''}.</li>}
            {effect.unknownSkills.length > 0 && <li>The bank can’t collect {effect.unknownSkills.join(', ')}, so those are dropped from their tabs.</li>}
            {effect.badTabs > 0 && <li>{plural(effect.badTabs, 'item')} point at a tab that doesn’t exist and will go to {tabName(0)}.</li>}
            {effect.duplicates > 0 && <li>{plural(effect.duplicates, 'item')} are listed twice; only the first counts.</li>}
            {effect.tooManyTabs && <li>The game makes at most {MAX_BANK_TABS} tabs; the rest are left out.</li>}
            {effect.rerouted.length > 0 && <li>{plural(effect.rerouted.length, 'item')} without a placeholder will come back to another tab after running out, because an earlier tab collects their skill: <NameList ids={effect.rerouted.map((entry) => entry.item)} context={context} />.
              {!rebuild && !sort && ' Sort items into your tabs puts them there now.'}</li>}
          </ul>}

          <div className="bank-string">
            <span className="field-label">Layout string</span>
            <textarea ref={outputRef} className="save-string-input bank-string-output" value={output.text} readOnly spellCheck={false}
              aria-label="Layout string to import" onFocus={(event) => event.target.select()} />
            {output.error && <p className="import-error" role="alert">{output.error}</p>}
            <div className="bank-string-actions">
              <button type="button" className="primary-button" disabled={!output.text} onClick={() => void copy()}>
                {copied === 'yes' ? <><Check size={14} aria-hidden="true" /> Copied</> : <><Copy size={14} aria-hidden="true" /> Copy layout string</>}
              </button>
              <small>{copied === 'selected' ? 'Selected: press ⌘C or Ctrl+C to copy it.' : `${count(output.text.length)} characters`}</small>
            </div>
          </div>
          {layoutLocked && <ul className="bank-warnings"><li>Your bank’s layout is locked, and the game won’t import a string while it is. Turn the lock off in the bank’s layout settings first.</li></ul>}
          <ol className="bank-steps">
            <li>In the game, export your current layout first, so you can go back to it.</li>
            <li>Copy this string and paste it into the game’s bank layout import.</li>
            <li>Importing moves every item, rebuilds the tabs and locks the layout. Unlock it before you import another string.</li>
          </ol>
        </>}
      </div>
    </div>

    {effect && <>
      <h3 className="bank-layout-subhead">Tabs after importing</h3>
      <ul className="bank-tab-list">
        {effect.tabs.map((tab, index) => {
          const counts = [plural(tab.holding, 'item')];
          if (tab.empty) counts.push(plural(tab.empty, 'empty placeholder'));
          if (tab.freed) counts.push(`${plural(tab.freed, 'placeholder')} removed`);
          if (tab.toCome) counts.push(`${count(tab.toCome)} to come`);
          return <li key={index}>
            <span className="bank-tab-name"><IconLabel id={tab.icon}>{tab.label || `Tab ${index + 1}`}</IconLabel></span>
            <span className="bank-tab-skills">{tab.collects.length === 0 ? <small>Collects nothing</small>
              : tab.collects.map((skill) => <span key={skill.tag}>{skill.tag}<small>{skill.products && skill.ingredients ? 'made and used' : skill.products ? 'made' : skill.ingredients ? 'used' : 'none'}</small></span>)}</span>
            <span className="bank-tab-counts">{counts.join('; ')}</span>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
