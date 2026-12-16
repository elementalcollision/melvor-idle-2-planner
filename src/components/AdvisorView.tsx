import { Compass } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildAdvice } from '../gamedata/advisor';
import { ProgressContext } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { CheckLine, formatChance, ProgressBar, RequirementList, SetupPanel, SourceList } from './progress-ui';

interface AdvisorViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  onImportSave: () => void;
  onOpenSettings: () => void;
  onOpenQuest: (id: string) => void;
  onOpenItem: (id: string) => void;
  onOpenGuild: (skill: string) => void;
}

function More({ total, shown, onMore }: { total: number; shown: number; onMore: () => void }) {
  if (total <= shown) return null;
  return <button type="button" className="inline-button adv-more-button" onClick={onMore}>Show more ({total - shown} left)</button>;
}

function AdvisorView({ save, gameData, onImportSave, onOpenSettings, onOpenQuest, onOpenItem, onOpenGuild }: AdvisorViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const advice = useMemo(() => (context && gameData ? buildAdvice(gameData.data, context) : null), [context, gameData]);
  const [limits, setLimits] = useState({ unlocks: 10, guilds: 6, shop: 6, items: 12 });
  const more = (key: keyof typeof limits) => setLimits((current) => ({ ...current, [key]: current[key] + 20 }));

  return <div className="content-wrap advisor-view">
    <section className="page-heading">
      <div className="heading-icon"><Compass size={21} /></div>
      <div>
        <p className="eyebrow">FROM YOUR SAVE AND THE GAME’S OWN RULES</p>
        <h1>Next steps</h1>
        <p className="heading-subtitle">What to work on, what is close to unlocking, and how to get what you are missing.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {advice && context && <div className="advisor-grid">
        <section className="settings-section adv-card adv-wide" aria-labelledby="adv-quest">
          <div className="settings-section-heading"><span className="section-kicker">QUEST</span><h2 id="adv-quest">Your current quest</h2></div>
          {advice.focus.length === 0 && <p className="unlock-empty">
            {advice.nextQuests.length ? 'No quest in progress. You can start one below.' : save?.quests ? 'No quest in progress, and none is ready to start.' : 'Quest progress could not be read from this save.'}
          </p>}
          {advice.focus.map((focus) => <div key={focus.quest.id} className="adv-focus">
            <div className="adv-focus-heading">
              <button type="button" className="inline-button" onClick={() => onOpenQuest(focus.quest.id)}><strong>{focus.quest.name}</strong></button>
              <span>Step {focus.step.number} of {focus.quest.steps.length}: {focus.step.description}</span>
            </div>
            <ul className="adv-goals">
              {focus.goals.map(({ goal, access, sources, places }) => <li key={goal.id}>
                <div className="adv-goal-line">
                  <span>{goal.label}</span>
                  <ProgressBar value={goal.progress} max={goal.max} label={goal.label} />
                  <span className="quest-goal-count">{Math.floor(goal.progress).toLocaleString()} / {goal.max.toLocaleString()}</span>
                </div>
                {places.length > 0 && <p className="adv-note">Fight in {places.join(' or ')}</p>}
                {access && access.status !== 'met' && <RequirementList groups={access.groups} hideMet />}
                {sources.length > 0 && <SourceList sources={sources} limit={3} onOpenItem={onOpenItem} />}
              </li>)}
              {focus.costs.filter((cost) => cost.short > 0).map(({ cost, short, sources }) => <li key={cost.item}>
                <div className="adv-goal-line">
                  <span>Hand in {cost.name} ×{cost.quantity.toLocaleString()} <small>({short.toLocaleString()} short)</small></span>
                  <ProgressBar value={cost.banked} max={cost.quantity} />
                  <span className="quest-goal-count">{cost.banked.toLocaleString()} / {cost.quantity.toLocaleString()}</span>
                </div>
                <SourceList sources={sources} limit={3} onOpenItem={onOpenItem} />
              </li>)}
              {focus.conditions.filter((check) => check.status !== 'met').map((check, index) => <li key={`c${index}`}><CheckLine check={check} /></li>)}
            </ul>
          </div>)}
          {advice.nextQuests.length > 0 && <div className="adv-next-quests">
            <span className="section-kicker">READY TO START</span>
            <ul className="adv-inline-list">
              {advice.nextQuests.map((quest) => <li key={quest.id}>
                <button type="button" className="inline-button" onClick={() => onOpenQuest(quest.id)}>{quest.name}</button>
                {quest.recommended.status !== 'met' && quest.recommended.groups.length > 0 && <small> — recommended: {quest.recommended.groups.filter((group) => group.status !== 'met').map((group) => group.options[0].label).join(', ')}</small>}
              </li>)}
            </ul>
          </div>}
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-unlocks">
          <div className="settings-section-heading"><span className="section-kicker">CLOSE</span><h2 id="adv-unlocks">Nearly unlocked</h2></div>
          {advice.nearUnlocks.length === 0 && <p className="unlock-empty">Nothing is one small step away right now.</p>}
          <ul className="adv-list">
            {advice.nearUnlocks.slice(0, limits.unlocks).map(({ entry, blockers }) => <li key={`${entry.type}:${entry.id}`}>
              <div className="adv-row-heading"><strong>{entry.name}</strong><span className="level-chip">{entry.skill}</span></div>
              <ul className="adv-blockers">
                {blockers.map((blocker, index) => <li key={index} className={blocker.check.status}>{blocker.action}
                  {blocker.check.type === 'QuestComplete' && <> — <button type="button" className="inline-button"
                    onClick={() => onOpenQuest(String(blocker.check.data?.Quest ?? '').replace(/^.*:/, ''))}>{blocker.check.label}</button></>}
                </li>)}
              </ul>
            </li>)}
          </ul>
          <More total={advice.nearUnlocks.length} shown={limits.unlocks} onMore={() => more('unlocks')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-guilds">
          <div className="settings-section-heading"><span className="section-kicker">MASTERY GUILD</span><h2 id="adv-guilds">Next guild ranks</h2></div>
          {advice.guilds.length === 0 && <p className="unlock-empty">Mastery Guild progress could not be read from this save.</p>}
          <ul className="adv-list">
            {advice.guilds.slice(0, limits.guilds).map(({ guild, next, pointsToGo, nearest, bonuses, unlocks }) => <li key={guild.entity}>
              <div className="adv-row-heading">
                <button type="button" className="inline-button" onClick={() => onOpenGuild(guild.entity)}><strong>{guild.skill}</strong></button>
                <span>{next.name}: {pointsToGo} point{pointsToGo === 1 ? '' : 's'} to go</span>
              </div>
              <ProgressBar value={guild.earned} max={next.threshold} label={`${guild.skill} guild points`} />
              {bonuses.length > 0 && <p className="adv-note">Gives {bonuses.join('; ')}</p>}
              {unlocks.length > 0 && <p className="adv-note">Unlocks {unlocks.slice(0, 6).map((unlock) => unlock.name).join(', ')}{unlocks.length > 6 ? ` and ${unlocks.length - 6} more` : ''}</p>}
              {nearest.length > 0 && <ul className="adv-blockers">
                {nearest.slice(0, 3).map((task) => <li key={task.id}>{task.label} <small>
                  ({(task.progress ?? task.check?.have ?? 0).toLocaleString()} / {(task.max ?? task.check?.need ?? 0).toLocaleString()}, {task.points} pt{task.points === 1 ? '' : 's'})</small></li>)}
              </ul>}
            </li>)}
          </ul>
          <More total={advice.guilds.length} shown={limits.guilds} onMore={() => more('guilds')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-shop">
          <div className="settings-section-heading"><span className="section-kicker">SHOP</span><h2 id="adv-shop">Upgrades you can buy</h2></div>
          {advice.shop.length === 0 && <p className="unlock-empty">No upgrade is available to buy right now.</p>}
          <ul className="adv-list">
            {advice.shop.slice(0, limits.shop).map((purchase) => <li key={purchase.id} className={purchase.affordable ? '' : 'adv-dim'}>
              <div className="adv-row-heading">
                <strong>{purchase.name}{purchase.copies > 1 && <small> ×{purchase.copies} available</small>}</strong>
                <span>{[purchase.gp > 0 ? `${purchase.gp.toLocaleString()} GP` : '', purchase.affordable ? '' : 'not enough yet'].filter(Boolean).join(' · ')}</span>
              </div>
              {purchase.bonuses.length > 0 && <p className="adv-note">{purchase.bonuses.join('; ')}</p>}
              {purchase.unlocks > 0 && <p className="adv-note">Needed for {purchase.unlocks} other thing{purchase.unlocks === 1 ? '' : 's'}</p>}
              {purchase.itemCosts.length > 0 && <p className="adv-note">Costs {purchase.itemCosts.map((cost) => `${cost.name} ×${cost.quantity.toLocaleString()} (have ${cost.banked.toLocaleString()})`).join(', ')}</p>}
            </li>)}
          </ul>
          <More total={advice.shop.length} shown={limits.shop} onMore={() => more('shop')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-items">
          <div className="settings-section-heading"><span className="section-kicker">COLLECTION</span><h2 id="adv-items">New items within reach</h2></div>
          {advice.itemsNeverFound === null ? <p className="unlock-empty">This save has no item statistics, so items never found cannot be told apart.</p>
            : <p className="adv-note">{advice.itemsNeverFound.toLocaleString()} items never found; {advice.newItems.length.toLocaleString()} of them you can get now.</p>}
          <ul className="adv-list adv-compact">
            {advice.newItems.slice(0, limits.items).map(({ id, name, source }) => <li key={id}>
              <button type="button" className="inline-button" onClick={() => onOpenItem(id)}><strong>{name}</strong></button>
              <small> — {source.name}{source.skill && source.skill !== 'Combat' ? ` (${source.skill})` : ''}{source.chance !== null && source.chance < 1 ? `, ${formatChance(source.chance)}${source.chanceNote ? ` ${source.chanceNote}` : ''}` : ''}</small>
            </li>)}
          </ul>
          <More total={advice.newItems.length} shown={limits.items} onMore={() => more('items')} />
        </section>

        {advice.quests.some((quest) => quest.status === 'locked') && <section className="settings-section adv-card" aria-labelledby="adv-locked">
          <div className="settings-section-heading"><span className="section-kicker">LATER</span><h2 id="adv-locked">Quests still locked</h2></div>
          <ul className="adv-list adv-compact">
            {advice.quests.filter((quest) => quest.status === 'locked').slice(0, 5).map((quest) => <li key={quest.id}>
              <button type="button" className="inline-button" onClick={() => onOpenQuest(quest.id)}><strong>{quest.name}</strong></button>
              <RequirementList groups={quest.requirements.groups} hideMet />
            </li>)}
          </ul>
        </section>}
      </div>}
      {advice && advice.quests.length > 0 && <p className="adv-footnote">
        Checked against your save: quests and quest steps, levels, shop purchases, Mastery Guild ranks, lifetime statistics, pets and equipment.
      </p>}
    </SetupPanel>
  </div>;
}

export default AdvisorView;
