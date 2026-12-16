import {
  Activity, Anvil, ArrowUpRight, Axe, ChefHat, Circle, Crosshair, Dumbbell, Fish, Flame, Footprints,
  Hammer, Heart, Leaf, PawPrint, Pickaxe, Shield, Skull, Sparkles, Sprout, Sword, Trees, WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense } from 'react';
import { findSkillId, passiveSkills, skillGroups, skillProgress, type SkillId } from '../data/skills';
import { hasSkillCalculator } from '../data/skill-calculators';
import { progressionSkills, type ProgressionSkill } from '../data/progression-skills';
import { woodcuttingActions } from '../data/woodcutting';
import { resolveWoodcuttingRates } from '../data/woodcutting-modifiers';
import type { StoredGameData } from '../gamedata/store';
import type { Route } from '../navigation';
import type { DecodedSave } from '../schemas/save';

export const skillIcons: Record<SkillId, LucideIcon> = {
  Woodcutting: Axe, Fishing: Fish, Mining: Pickaxe, Firemaking: Flame, Cooking: ChefHat,
  Smithing: Anvil, Fletching: ArrowUpRight, Crafting: Hammer, Runecrafting: Circle, Herblore: Leaf,
  Thieving: Crosshair, Farming: Sprout, Ranching: Trees, Hunting: PawPrint, Beastcrafting: PawPrint,
  Agility: Footprints, Astrology: Sparkles, Attack: Sword, Strength: Dumbbell, Defence: Shield,
  Hitpoints: Heart, Ranged: Crosshair, Magic: WandSparkles, Prayer: Sparkles, Slayer: Skull,
};
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

const DashboardOverview = lazy(() => import('./DashboardOverview'));

function savedAgo(savedAt: string): string {
  const minutes = Math.round((Date.now() - Date.parse(savedAt)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (Math.abs(minutes) < 1) return 'saved just now';
  if (Math.abs(minutes) < 60) return `saved ${relative.format(-minutes, 'minute')}`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return `saved ${relative.format(-hours, 'hour')}`;
  return `saved ${relative.format(-Math.round(hours / 24), 'day')}`;
}

export default function SkillDashboard({ save, gameData, journalRevision, onImport, onSelect, onOpenPlanner, onNavigate, refreshError }: {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  journalRevision: number;
  onImport: () => void;
  onSelect: (id: SkillId) => void;
  onOpenPlanner: (skill: ProgressionSkill) => void;
  onNavigate: (route: Route) => void;
  refreshError: string | null;
}) {
  const activeSkill = findSkillId(save?.activity.kind ?? null);
  const woodcutting = save ? resolveWoodcuttingRates(woodcuttingActions[0], save, true) : null;
  const woodcuttingBonuses = woodcutting ? [
    ...(woodcutting.xpPercentage > 0 ? [`+${number.format(woodcutting.xpPercentage)}% XP`] : []),
    ...(woodcutting.doublingPercentage > 0 ? [`${number.format(woodcutting.doublingPercentage)}% doubling`] : []),
  ] : [];

  return <div className="content-wrap dashboard">
    <section className="page-heading dashboard-heading">
      <div className="heading-icon"><Activity size={21} /></div>
      <div>
        <h1>{save ? save.name : 'Dashboard'}</h1>
        <p className="heading-subtitle">{save
          ? [`${save.mode} mode`, `total level ${whole.format(save.totalLevel)}`, savedAgo(save.savedAt)].filter(Boolean).join(', ')
          : 'Import a character to see what to do next, your quests and every skill.'}</p>
      </div>
      <button className="secondary-button dashboard-import" type="button" onClick={onImport}>
        {save ? 'Change character' : 'Import character'}
      </button>
    </section>
    {refreshError && <p className="refresh-error" role="alert">{refreshError}</p>}
    {save && gameData && <Suspense fallback={<div className="today-hero today-loading" role="status">Working out what to do next…</div>}>
      <DashboardOverview save={save} gameData={gameData} journalRevision={journalRevision} onNavigate={onNavigate} />
    </Suspense>}
    {save && !gameData && <p className="today-setup">Import game data in <a href="#settings" onClick={(event) => { event.preventDefault(); onNavigate({ view: 'settings', detail: null }); }}>Settings</a> to see your next quest step, the closest unlocks and guild ranks here.</p>}
    {skillGroups.map(({ name, skills }) => (
      <section className="dashboard-group" aria-label={`${name} skills`} key={name}>
        <h2>{name} skills</h2>
        <ul className="skill-rows">
          {skills.map((skill) => {
            const Icon = skillIcons[skill];
            const progress = skillProgress(save?.skills ?? [], skill);
            const ready = hasSkillCalculator(skill);
            const activity = activeSkill === skill ? save?.activity.target : null;
            const plannerSkill = progressionSkills.find((option) => option === skill);
            const toNext = progress
              ? progress.xpToNext === null ? 'Maximum level' : `${whole.format(Math.ceil(progress.xpToNext))} XP to ${progress.level + 1}`
              : 'XP unavailable';
            const bonuses = skill === 'Woodcutting' && woodcuttingBonuses.length > 0 ? `Known bonuses for Normal Tree: ${woodcuttingBonuses.join(', ')}` : undefined;

            return <li className={`skill-row${activeSkill === skill ? ' skill-row-active' : ''}`} key={skill} title={bonuses}>
              <button className="skill-row-main" type="button" disabled={!ready} aria-label={ready ? `Open ${skill} calculator` : `${skill}: ${passiveSkills.has(skill) ? 'passive skill' : 'calculator planned'}`}
                onClick={() => onSelect(skill)}>
                <span className="skill-row-icon"><Icon size={16} aria-hidden="true" /></span>
                <span className="skill-row-name">{skill}</span>
                <span className="skill-row-level">{progress ? progress.level : '—'}</span>
                <span className="skill-row-detail">
                  {activity ? <><span className="skill-row-now">Now: {activity}</span> <span>{toNext}</span></> : toNext}
                </span>
                <span className="skill-row-progress" aria-hidden="true"><span style={{ width: `${progress?.progressPercent ?? 0}%` }} /></span>
              </button>
              {plannerSkill && <button className="skill-row-plan" type="button" aria-label={`Open ${skill} progression plan`} onClick={() => onOpenPlanner(plannerSkill)}>Plan</button>}
            </li>;
          })}
        </ul>
      </section>
    ))}
  </div>;
}
