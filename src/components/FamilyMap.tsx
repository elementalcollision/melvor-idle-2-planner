import { Check, Lock } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { FamilyLadder, FamilyMember } from '../combat/families';
import type { RankedSource } from '../gamedata/item-sources';
import { formatChance, kindLabel } from './progress-ui';

/** Which way of getting an item a card is coloured by: making it, stealing it, fighting for it, or anything else. */
const SOURCE_GROUP: Record<RankedSource['kind'], 'skill' | 'thieving' | 'combat' | 'other'> = {
  gather: 'skill', make: 'skill', upgrade: 'skill', thieving: 'thieving', combat: 'combat', dungeon: 'combat',
  chest: 'other', shop: 'other', quest: 'other', other: 'other',
};
const GROUP_LABEL = { skill: 'Make or gather', thieving: 'Thieving', combat: 'Fight for it', other: 'Chests, shops and quests' };

function sourceLine(source: RankedSource): string {
  const where = source.kind === 'make' || source.kind === 'gather' ? source.skill ?? source.name : source.name;
  const chance = source.chance !== null && source.chance < 1 ? `, ${formatChance(source.chance)}` : '';
  return `${kindLabel[source.kind]}: ${where}${chance}`;
}

function YouMarker({ skill, level }: { skill: string; level: number }) {
  return <li className="family-you" aria-label={`Your ${skill} level: ${level}`}><span>You</span><strong>{level}</strong></li>;
}

/**
 * A family of gear from level 1 to the next step above your level, as a row of level columns: what you own, what you
 * can wear, what the next levels open, and how each is got, so the skill that unlocks it is plain to see.
 */
export function FamilyMap({ ladder, levels, owned, sourceOf, selected, onOpenItem }: {
  ladder: FamilyLadder;
  levels: Record<string, number>;
  owned: Record<string, number>;
  /** The best way to get an item, if there is one. */
  sourceOf: (item: string) => RankedSource | undefined;
  /** An item to pick out, such as the one you came from. */
  selected: string | null;
  onOpenItem: (id: string) => void;
}) {
  const { family, current, next, tiers } = ladder;
  const [showAll, setShowAll] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  // Open with your level in view: the steps you have behind it, the next ones ahead.
  useEffect(() => {
    const wrap = trackRef.current;
    const you = wrap?.querySelector<HTMLElement>('.family-you');
    if (wrap && you) wrap.scrollLeft = Math.max(0, you.offsetLeft - wrap.offsetLeft - wrap.clientWidth * 0.55);
  }, [family.key, current]);
  const cutoff = next ?? Infinity;
  const shown = showAll ? tiers : tiers.filter((tier) => tier.level <= cutoff);
  const hidden = tiers.length - shown.length;
  const last = tiers.at(-1)?.level ?? current;
  const opensNext = next === null ? [] : family.members.filter((member) => member.level === next && member.skill === family.skill);
  const groups = new Map<string, number>();
  for (const member of family.members) {
    const source = sourceOf(member.item);
    const group = source ? SOURCE_GROUP[source.kind] : 'other';
    groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const meets = (member: FamilyMember) => member.needs.every((need) => (levels[need.skill] ?? 1) >= need.level);
  const youAfter = [...tiers].reverse().find((tier) => tier.level <= current)?.level ?? null;

  return <section className="settings-section family-map" aria-labelledby="family-map-title">
    <div className="settings-section-heading">
      <h2 id="family-map-title">{family.label} by {family.skill} level</h2>
    </div>
    <p className="family-lead">
      You have {family.skill} {current}.{' '}
      {next === null ? `That is past every one of the ${family.members.length} ${family.label.toLowerCase()}.`
        : <>{family.skill} {next} opens {opensNext.map((member) => member.name).join(', ')}.</>}
    </p>
    <ul className="family-legend" aria-label="How they are got">
      {(['skill', 'thieving', 'combat', 'other'] as const).filter((group) => groups.has(group)).map((group) =>
        <li key={group} className={`family-src-${group}`}>{GROUP_LABEL[group]} <span>{groups.get(group)}</span></li>)}
    </ul>
    <div className="family-track-wrap" ref={trackRef}>
      <ol className="family-track">
        {youAfter === null && <YouMarker skill={family.skill} level={current} />}
        {shown.map((tier) => {
          const state = tier.level <= current ? 'reached' : tier.level === next ? 'next' : 'later';
          const skills = new Set(tier.members.map((member) => member.skill));
          return <Fragment key={tier.level}><li className={`family-tier ${state}`}>
            <div className="family-tier-head">
              <span>{skills.size === 1 ? [...skills][0] : 'Level'} {tier.level}</span>
              {state === 'next' && <em>Next</em>}
            </div>
            <ul className="family-cards">
              {tier.members.map((member) => {
                const source = sourceOf(member.item);
                const group = source ? SOURCE_GROUP[source.kind] : 'other';
                const have = (owned[member.item] ?? 0) > 0;
                const wearable = meets(member);
                const blocker = source?.access.status === 'unmet'
                  ? source.access.groups.filter((check) => check.status !== 'met').flatMap((check) => check.options.slice(0, 1))[0]
                  : undefined;
                const extra = member.needs.filter((need) => !(need.skill === member.skill && need.level === member.level));
                return <li key={member.item} className={`family-card family-src-${group}${have ? ' owned' : ''}${member.item === selected ? ' selected' : ''}`}>
                  <button type="button" className="family-card-name" onClick={() => onOpenItem(member.item)}>{member.name}</button>
                  {extra.length > 0 && <span className="family-card-needs">
                    {extra.map((need) => <span key={need.skill} className={(levels[need.skill] ?? 1) >= need.level ? '' : 'unmet'}>{need.skill} {need.level}</span>)}
                  </span>}
                  <span className="family-card-source">{source ? sourceLine(source) : 'No known source'}</span>
                  <span className={`family-card-state${have ? ' owned' : wearable ? '' : ' locked'}`}>
                    {have ? <><Check size={11} aria-hidden="true" /> In your bank</>
                      : blocker ? <><Lock size={11} aria-hidden="true" /> {blocker.label}</>
                        : source?.access.status === 'met' ? (wearable ? 'You can get it now' : 'You can get it; wear it later')
                          : wearable ? 'You can wear it' : `Needs ${member.needs.filter((need) => (levels[need.skill] ?? 1) < need.level).map((need) => `${need.skill} ${need.level}`).join(', ')}`}
                  </span>
                </li>;
              })}
            </ul>
          </li>
          {tier.level === youAfter && <YouMarker skill={family.skill} level={current} />}
          </Fragment>;
        })}
        {hidden > 0 && <li className="family-tier family-more">
          <button type="button" onClick={() => setShowAll(true)}>{hidden} more {hidden === 1 ? 'step' : 'steps'}, up to {family.skill} {last}</button>
        </li>}
      </ol>
    </div>
    {showAll && next !== null && <button type="button" className="family-less" onClick={() => setShowAll(false)}>Show up to {family.skill} {next} only</button>}
  </section>;
}
