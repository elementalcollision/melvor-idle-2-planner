import { Search, Vault } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BANK_ROLES, bankClassifier, bankReport, SORT_ORDERS, type BankEntry, type BankRole, type BankUpgrade, type EmptyPlaceholder } from '../gamedata/bank';
import { ProgressContext } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { formatGp } from './combat-ui';
import { BankLayouts } from './BankLayouts';
import { BankRoom } from './BankRoom';
import { IconLabel } from './GameIcon';
import { RequirementList, SetupPanel } from './progress-ui';

interface BankViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  onImportSave: () => void;
  onOpenSettings: () => void;
  onOpenItem?: (id: string) => void;
}

const ROLE_ORDER: BankRole[] = ['now', 'later', 'quest', 'key', 'consumable', 'open', 'gear', 'tool', 'keepsake', 'outgrown', 'sell'];
const PAGE = 50;
const UPGRADES_SHOWN = 5;
const count = (value: number) => value.toLocaleString('en-US');
const plural = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;

const VERDICTS: Record<EmptyPlaceholder['verdict'], { label: string; hint: string }> = {
  worn: { label: 'Gear you have on', hint: 'Keep these: the item returns here when you take it off.' },
  useful: { label: 'Items you still use', hint: 'Keep these if you will make or find the item again.' },
  spare: { label: 'Gear you are not wearing', hint: 'Only worth keeping if you plan to wear it again.' },
  outgrown: { label: 'Gear you have outgrown', hint: 'You own something for the slot that is as good or better on every stat. Removing these frees their slots.' },
  'no use': { label: 'Items nothing uses', hint: 'Removing these placeholders frees their slots.' },
};

function upgradeCost(upgrade: BankUpgrade): string {
  const parts = upgrade.gp > 0 ? [`${count(upgrade.gp)} GP`] : [];
  for (const item of upgrade.items) parts.push(`${count(item.quantity)} ${item.name} (you have ${count(item.banked)})`);
  if (upgrade.otherCurrency) parts.push('another currency');
  return parts.join(' and ') || 'Free';
}

/** The game names these by size alone ("+30 Bank Slots"), so tell them apart by what unlocks them. */
const upgradeTitle = (upgrade: BankUpgrade) => upgrade.unlockedBy || upgrade.name;

function SpaceMeter({ used, holding, empty, capacity, buyable }: { used: number; holding: number; empty: number; capacity: number; buyable: number }) {
  const total = Math.max(capacity, used) + buyable;
  const share = (value: number) => `${(Math.max(0, value) / total) * 100}%`;
  const free = Math.max(0, capacity - used);
  return <div className="bank-meter" role="img"
    aria-label={`${count(used)} of ${count(capacity)} slots used: ${count(holding)} hold items, ${count(empty)} are empty placeholders, ${count(free)} free${buyable ? `, and ${count(buyable)} more from upgrades open to you` : ''}.`}>
    <span className="bank-meter-holding" style={{ width: share(holding) }} />
    <span className="bank-meter-empty" style={{ width: share(empty) }} />
    <span className="bank-meter-free" style={{ width: share(free) }} />
    {buyable > 0 && <span className="bank-meter-buyable" style={{ width: share(buyable) }} />}
  </div>;
}

function EntryRow({ entry, tabLabel, onOpenItem }: { entry: BankEntry; tabLabel: string | null; onOpenItem?: (id: string) => void }) {
  const name = <IconLabel id={entry.item}>{entry.name}</IconLabel>;
  return <li className={`bank-entry ${entry.role}`}>
    <span className="bank-entry-name">
      {onOpenItem ? <button type="button" className="inline-button" onClick={() => onOpenItem(entry.item)}>{name}</button> : name}
      <small>{count(entry.quantity)}{tabLabel ? ` in ${tabLabel}` : ''}{entry.locked ? ', locked' : ''}</small>
    </span>
    <span className="bank-entry-role">{BANK_ROLES[entry.role].label}</span>
    <span className="bank-entry-reason">{entry.reason}</span>
    <span className="bank-entry-value">{entry.value > 0 ? `${formatGp(entry.value * entry.quantity)} GP` : '—'}</span>
  </li>;
}

function BankView({ save, gameData, onImportSave, onOpenSettings, onOpenItem }: BankViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const report = useMemo(() => (context && gameData ? bankReport(gameData.data, context) : null), [context, gameData]);
  const classifier = useMemo(() => (context && gameData ? bankClassifier(gameData.data, context) : null), [context, gameData]);
  const [role, setRole] = useState<BankRole | 'all'>('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [allUpgrades, setAllUpgrades] = useState(false);
  const [makeRoom, setMakeRoom] = useState(0);

  const tabLabel = (index: number | null) => (index === null ? null : report?.tabs[index]?.label ?? `Tab ${index + 1}`);
  const roles = useMemo(() => {
    const totals = new Map<BankRole, { stacks: number; gp: number }>();
    for (const entry of report?.entries ?? []) {
      const total = totals.get(entry.role) ?? { stacks: 0, gp: 0 };
      total.stacks++;
      total.gp += entry.value * entry.quantity;
      totals.set(entry.role, total);
    }
    return totals;
  }, [report]);
  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (report?.entries ?? [])
      .filter((entry) => (role === 'all' || entry.role === role) && (!needle || `${entry.name} ${entry.reason}`.toLowerCase().includes(needle)))
      .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || b.value * b.quantity - a.value * a.quantity || a.name.localeCompare(b.name));
  }, [report, role, query]);

  const space = report?.space;
  const open = space?.upgrades.filter((upgrade) => upgrade.status === 'open' && !upgrade.alphaOnly) ?? [];
  const alpha = space?.upgrades.filter((upgrade) => upgrade.status === 'open' && upgrade.alphaOnly) ?? [];
  const locked = space?.upgrades.filter((upgrade) => upgrade.status === 'locked') ?? [];
  const openSlots = open.reduce((sum, upgrade) => sum + upgrade.slots, 0);
  const openGp = open.reduce((sum, upgrade) => sum + upgrade.gp, 0);
  const openItems = open.flatMap((upgrade) => upgrade.items.map((item) => `${count(item.quantity)} ${item.name}`));
  const settings = report?.settings;
  const verdicts = (Object.keys(VERDICTS) as EmptyPlaceholder['verdict'][])
    .map((verdict) => ({ verdict, list: report?.empty.filter((entry) => entry.verdict === verdict) ?? [] }))
    .filter((group) => group.list.length > 0);
  const sell = roles.get('sell');
  const outgrown = roles.get('outgrown');

  return <div className="content-wrap bank-view">
    <section className="page-heading">
      <div className="heading-icon"><Vault size={21} /></div>
      <div>
        <p className="eyebrow">FROM YOUR SAVE’S BANK LAYOUT</p>
        <h1>Bank</h1>
        <p className="heading-subtitle">How full your bank is, a plan to make room, what each item is still for, and a layout string to tidy it in the game.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {report && space && <div className="advisor-grid">
        <section className="settings-section adv-wide bank-space" aria-labelledby="bank-space">
          <div className="settings-section-heading"><h2 id="bank-space">Space</h2></div>
          {space.capacity === null ? <p className="unlock-empty">Bank upgrades could not be read from this save, so the bank’s size is unknown. {count(space.used)} slots are in use.</p> : <>
            <p className="bank-headline">
              <strong>{count(space.used)}</strong> of {count(space.capacity)} slots used
              <span className={space.free !== null && space.free < 25 ? 'bank-free low' : 'bank-free'}>{plural(Math.max(0, space.free ?? 0), 'slot')} free</span>
            </p>
            <SpaceMeter used={space.used} holding={space.holding} empty={space.emptyPlaceholders} capacity={space.capacity} buyable={openSlots} />
            <ul className="bank-legend">
              <li className="holding">{count(space.holding)} hold items</li>
              <li className="empty">{plural(space.emptyPlaceholders, 'empty placeholder')}</li>
              <li className="free">{count(Math.max(0, space.free ?? 0))} free</li>
              {openSlots > 0 && <li className="buyable">{count(openSlots)} more from upgrades open to you</li>}
            </ul>
            <p className="adv-note">{space.boughtSlots > 0 ? `The bank starts with 100 slots and your upgrades add ${count(space.boughtSlots)}.` : 'The bank starts with 100 slots and you have bought no upgrades yet.'}
              {' '}An empty placeholder keeps an item’s place and still takes a slot.</p>
          </>}
          {settings && <p className="bank-settings">
            <span>Automatic placeholders <strong>{settings.automaticPlaceholders ? 'on' : 'off'}</strong></span>
            <span>Auto-sort <strong>{settings.autoSort ? 'on' : 'off'}</strong></span>
            <span>Order <strong>{SORT_ORDERS[settings.sorting] ?? 'Unknown'}</strong></span>
            {settings.configurationLocked && <span>Layout <strong>locked</strong></span>}
          </p>}
          {settings?.automaticPlaceholders && <p className="adv-note">With automatic placeholders on, an item you sell or use up keeps its slot until you remove its placeholder.</p>}
        </section>

        <BankRoom report={report} upgradeTitle={upgradeTitle} onSetUpString={() => setMakeRoom((value) => value + 1)} />

        <section className="settings-section bank-upgrades" aria-labelledby="bank-upgrades">
          <div className="settings-section-heading"><h2 id="bank-upgrades">More room</h2></div>
          {open.length === 0 ? <p className="unlock-empty">No bank upgrade is open to you right now.</p> : <>
            <p className="adv-note">{plural(open.length, 'upgrade')} open to you add <strong>{count(openSlots)}</strong> slots
              for {formatGp(openGp)} GP{openItems.length ? ` and ${openItems.join(', ')}` : ''}. Each is named by what unlocked it; cheapest per slot first.</p>
            <ul className="adv-list bank-upgrade-list">
              {(allUpgrades ? open : open.slice(0, UPGRADES_SHOWN)).map((upgrade) => <li key={upgrade.id} className={upgrade.affordable ? '' : 'adv-dim'}>
                <span className="adv-row-heading"><strong>{upgradeTitle(upgrade)}</strong><span>+{count(upgrade.slots)} slots</span></span>
                <small>{upgradeCost(upgrade)}: {formatGp(upgrade.costPerSlot)} GP a slot{upgrade.affordable ? '' : '. You cannot pay for it yet.'}</small>
              </li>)}
            </ul>
            {open.length > UPGRADES_SHOWN && <button type="button" className="inline-button adv-more-button" onClick={() => setAllUpgrades(!allUpgrades)}>
              {allUpgrades ? 'Show the cheapest only' : `Show all ${open.length}`}
            </button>}
          </>}
          {alpha.map((upgrade) => <p key={upgrade.id} className="adv-note bank-alpha">
            {upgrade.name} adds {count(upgrade.slots)} slots for {upgradeCost(upgrade)}. The game marks it as an alpha-test purchase that will be removed.
          </p>)}
          {locked.length > 0 && <details className="bank-locked">
            <summary>{plural(locked.length, 'upgrade')} for later, {count(locked.reduce((sum, upgrade) => sum + upgrade.slots, 0))} slots</summary>
            <ul className="adv-list">
              {locked.map((upgrade) => <li key={upgrade.id}>
                <span className="adv-row-heading"><strong>{upgradeTitle(upgrade)}</strong><span>+{count(upgrade.slots)} slots</span></span>
                <small>{upgradeCost(upgrade)}</small>
                <RequirementList groups={upgrade.requirements.groups} hideMet />
              </li>)}
            </ul>
          </details>}
        </section>

        <section className="settings-section bank-placeholders" aria-labelledby="bank-placeholders">
          <div className="settings-section-heading"><h2 id="bank-placeholders">Empty placeholders</h2></div>
          {report.empty.length === 0 ? <p className="unlock-empty">{save?.bank.layout ? 'None: every slot holds something.' : 'Import your save again to see placeholders.'}</p> : <>
            <p className="adv-note">{plural(report.empty.length, 'slot')} hold nothing but keep an item’s place.</p>
            {verdicts.map(({ verdict, list }) => <details key={verdict} className="bank-verdict" open={verdict === 'no use'}>
              <summary><strong>{count(list.length)}</strong> {VERDICTS[verdict].label.toLowerCase()}</summary>
              <p className="adv-note">{VERDICTS[verdict].hint}</p>
              <ul className="adv-inline-list">
                {list.map((entry) => <li key={entry.item}><IconLabel id={entry.item}>{entry.name}</IconLabel> <small>{tabLabel(entry.tab)}: {entry.reason}</small></li>)}
              </ul>
            </details>)}
          </>}
        </section>

        {save && gameData && context && classifier && <BankLayouts save={save} data={gameData.data} context={context} classifier={classifier} makeRoom={makeRoom} />}

        <section className="settings-section adv-wide bank-items" aria-labelledby="bank-items">
          <div className="settings-section-heading"><h2 id="bank-items">What your items are for</h2></div>
          {(sell || outgrown) && <p className="adv-note">
            {sell && <>Nothing in the game uses <strong>{plural(sell.stacks, 'stack')}</strong>: they sell for {formatGp(sell.gp)} GP. </>}
            {outgrown && <>You have outgrown <strong>{plural(outgrown.stacks, 'stack')}</strong> of gear, worth {formatGp(outgrown.gp)} GP. </>}
            Other combat and skilling gear is listed apart, since you may want to wear it again.</p>}
          <div className="bank-filters">
            <div className="bank-roles" role="group" aria-label="Show items">
              <button type="button" className={role === 'all' ? 'selected' : ''} aria-pressed={role === 'all'} onClick={() => { setRole('all'); setShown(PAGE); }}>
                All <small>{count(report.entries.length)}</small>
              </button>
              {ROLE_ORDER.filter((key) => roles.has(key)).map((key) => <button key={key} type="button" className={role === key ? 'selected' : ''}
                aria-pressed={role === key} title={BANK_ROLES[key].hint} onClick={() => { setRole(key); setShown(PAGE); }}>
                {BANK_ROLES[key].label} <small>{count(roles.get(key)!.stacks)}</small>
              </button>)}
            </div>
            <label className="item-search bank-search">
              <Search size={14} aria-hidden="true" />
              <input type="search" value={query} placeholder="Find an item or use" aria-label="Find an item or use"
                onChange={(event) => { setQuery(event.target.value); setShown(PAGE); }} />
            </label>
          </div>
          {role !== 'all' && <p className="adv-note">{BANK_ROLES[role].hint} {plural(roles.get(role)?.stacks ?? 0, 'stack')}, worth {formatGp(roles.get(role)?.gp ?? 0)} GP if sold.</p>}
          {entries.length === 0 ? <p className="unlock-empty">Nothing matches.</p> : <ul className="bank-entries">
            {entries.slice(0, shown).map((entry) => <EntryRow key={entry.item} entry={entry} tabLabel={tabLabel(entry.tab)} onOpenItem={onOpenItem} />)}
          </ul>}
          {entries.length > shown && <button type="button" className="inline-button adv-more-button" onClick={() => setShown(shown + PAGE)}>
            Show more ({count(entries.length - shown)} left)
          </button>}
        </section>

        {report.tabs.length > 0 && <section className="settings-section adv-wide bank-tabs" aria-labelledby="bank-tabs">
          <div className="settings-section-heading"><h2 id="bank-tabs">Your tabs</h2></div>
          <p className="adv-note">A tab that collects a skill gets new items that skill makes or uses. Each tab shows how many of its items belong to the skills it collects.</p>
          <ul className="bank-tab-list">
            {report.tabs.map((tab) => <li key={tab.index}>
              <span className="bank-tab-name"><IconLabel id={tab.icon}>{tab.label}</IconLabel>{save?.bank.layout?.newItemTab === tab.index && <small>new items go here</small>}</span>
              <span className="bank-tab-skills">{tab.collects.length === 0 ? <small>Collects nothing</small>
                : tab.collects.map((skill) => <span key={skill.skill}>{skill.skill}<small>{skill.products && skill.ingredients ? 'made and used' : skill.products ? 'made' : skill.ingredients ? 'used' : 'none'}</small></span>)}</span>
              <span className="bank-tab-counts">{plural(tab.holding, 'item')}{tab.collects.length ? `, ${count(tab.matching)} of them its skills’` : ''}{tab.empty ? `; ${plural(tab.empty, 'empty placeholder')}` : ''}</span>
            </li>)}
          </ul>
        </section>}
      </div>}
    </SetupPanel>
  </div>;
}

export default BankView;
