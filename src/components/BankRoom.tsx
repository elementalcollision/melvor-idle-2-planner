import { Wand2 } from 'lucide-react';
import type { BankReport } from '../gamedata/bank';
import { roomPlan, type RoomPlan, type RoomStep } from '../gamedata/bank-room';
import { formatGp } from './combat-ui';
import { IconLabel } from './GameIcon';

const count = (value: number) => value.toLocaleString('en-US');
const plural = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;

function stepText(step: RoomStep, upgradeTitle: (step: RoomStep['upgrades'][number]) => string): { title: string; how: string } {
  switch (step.kind) {
    case 'placeholders':
      return {
        title: `Remove ${plural(step.slots, 'empty placeholder')}`,
        how: 'They hold nothing and keep a place for items nothing uses or gear you have outgrown. Importing the layout string removes them.',
      };
    case 'outgrown':
      return {
        title: `Sell ${plural(step.slots, 'stack')} of gear you have outgrown`,
        how: 'For each, you own gear for the same slot that is as good or better on every stat, and you can wear it. Gear with special effects or a set bonus is never counted.',
      };
    case 'noUse':
      return {
        title: `Sell ${plural(step.slots, 'stack')} nothing uses`,
        how: 'No recipe, quest, upgrade or unlock in this version of the game uses them. Mastery Guild tasks count items you gain, not items you keep, so selling undoes none of them. The game is in alpha, so an update may give some a use: keep any you are unsure of.',
      };
    case 'upgrades':
      return {
        title: `Buy ${plural(step.upgrades.length, 'bank upgrade')}`,
        how: `With the GP you have and what selling raises, cheapest per slot first: ${step.upgrades.map((upgrade) => `${upgradeTitle(upgrade)} (+${count(upgrade.slots)})`).join(', ')}.`,
      };
  }
}

/** The free slots after a step, drawn against the free slots after the last one. */
function StepBar({ step, most }: { step: RoomStep; most: number }) {
  if (step.freeAfter === null || most <= 0) return null;
  const before = Math.max(0, step.freeAfter - step.slots);
  return <span className="bank-room-bar" aria-hidden="true">
    <span style={{ width: `${(before / most) * 100}%` }} />
    <span style={{ width: `${(step.slots / most) * 100}%` }} />
  </span>;
}

export function BankRoom({ report, upgradeTitle, onSetUpString }: {
  report: BankReport;
  upgradeTitle: (upgrade: RoomStep['upgrades'][number]) => string;
  onSetUpString: () => void;
}) {
  const plan: RoomPlan = roomPlan(report);
  const last = plan.steps.at(-1);
  const most = last?.freeAfter ?? 0;
  const needsString = plan.steps.some((step) => step.kind === 'placeholders' || step.flagged > 0);
  const next = plan.shortOf[0];

  return <section className="settings-section adv-wide bank-room" aria-labelledby="bank-room">
    <div className="settings-section-heading"><h2 id="bank-room">Make room</h2></div>
    {plan.steps.length === 0 ? <p className="unlock-empty">Nothing to clear: every slot holds something you still use, and no upgrade is open to you.</p> : <>
      <p className="bank-headline">
        <strong>+{count(plan.slots)}</strong> slots in {plural(plan.steps.length, 'step')}
        {plan.free !== null && last && last.freeAfter !== null && <span className="bank-free">{count(Math.max(0, plan.free))} free now, {count(last.freeAfter)} after</span>}
      </p>
      <ol className="bank-room-steps">
        {plan.steps.map((step) => {
          const { title, how } = stepText(step, upgradeTitle);
          return <li key={step.kind}>
            <div className="bank-room-step-text">
              <strong>{title}</strong>
              <p>{how}</p>
              {step.flagged > 0 && <p className="bank-room-catch">{step.flagged === step.slots ? 'All of them are' : `${count(step.flagged)} of them are`} flagged as
                placeholders, so selling leaves their slots taken until the flag is off. The layout string turns it off.</p>}
              {step.locked > 0 && <p className="bank-room-catch">{plural(step.locked, 'stack is', 'stacks are')} locked. Unlock them in the game to sell.</p>}
            </div>
            <div className="bank-room-figures">
              <span className="slots">+{count(step.slots)} slots</span>
              {step.gp !== 0 && <span className={step.gp < 0 ? 'gp spend' : 'gp'}>{step.gp < 0 ? '−' : '+'}{formatGp(Math.abs(step.gp))} GP</span>}
              {step.freeAfter !== null && <span className="after">{count(step.freeAfter)} free after</span>}
            </div>
            <StepBar step={step} most={most} />
            {step.items.length > 0 && <details className="bank-verdict">
              <summary>The {plural(step.items.length, 'item')}</summary>
              <ul className="adv-inline-list">
                {step.items.map((item) => <li key={item.item}><IconLabel id={item.item}>{item.name}</IconLabel>
                  {item.quantity > 0 && <small>{count(item.quantity)}{item.gp > 0 ? `, ${formatGp(item.gp)} GP` : ''}</small>}</li>)}
              </ul>
            </details>}
          </li>;
        })}
      </ol>
      {next && <p className="adv-note">After that, {upgradeTitle(next.upgrade)} adds {count(next.upgrade.slots)} slots and needs {formatGp(next.gpShort)} GP more.</p>}
      {needsString && <div className="bank-room-actions">
        <button type="button" className="secondary-button" onClick={onSetUpString}><Wand2 size={14} aria-hidden="true" /> Set up the layout string</button>
        <small>Removes these placeholders and turns the flag off on what you sell. Your tabs stay as they are.</small>
      </div>}
    </>}
  </section>;
}
