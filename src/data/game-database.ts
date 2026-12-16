import type { ItemAmount, SkillAction } from '../calculator';
import { farmingCrops, farmingSource } from './farming';
import { ranchAnimals, ranchingSource } from './ranching';
import { recipeItemAmount } from './recipe-items';
import { resourceRecipesForCharacter } from './resource-recipes';
import { expectedExtraProducts, skillCalculators, type CalculatorSkill, type SkillCalculators } from './skill-calculators';
import type { SkillId } from './skills';
import { thievingLoot } from './thieving-loot';

interface DatabaseProduct extends ItemAmount {
  note?: string;
  chance?: number;
}

export interface DatabaseAction extends Omit<SkillAction, 'inputs' | 'outputs' | 'intervalSeconds'> {
  key: string;
  skill: SkillId | 'Shop';
  source: string;
  group?: string;
  prerequisite?: string;
  hasLevelRequirement?: boolean;
  timing?: { label: string; seconds: number };
  inputs: (ItemAmount & { note?: string })[];
  outputs: DatabaseProduct[];
  costs?: readonly { name: string; quantity: number }[];
}

export interface DatabaseItem {
  id: string;
  name: string;
  sources: DatabaseAction[];
  uses: DatabaseAction[];
  canPlan: boolean;
}

function calculatorActions(calculators: SkillCalculators): DatabaseAction[] {
  return (Object.keys(calculators) as CalculatorSkill[]).flatMap((skill) => {
    const calculator = calculators[skill];
    return calculator.actions.map((action): DatabaseAction => {
      const outputs: DatabaseProduct[] = action.outputs.map((output) => ({
        ...output,
        note: 'chances' in action ? 'average per cast' : undefined,
      }));
      outputs.push(...expectedExtraProducts(action).map((output) => ({ ...output, note: 'average bonus yield' })));
      if ('hunt' in action) {
        outputs.push(...action.hunt.catchDrops.map((drop) => ({ ...drop, note: 'per successful catch' })));
      }
      if (skill === 'Thieving') {
        const loot = thievingLoot[action.id];
        for (const phase of ['stage', 'completion'] as const) {
          for (const [name, quantity, chance, id] of loot?.[phase] ?? []) {
            outputs.push({ ...recipeItemAmount([name, quantity, id]), chance, note: `average stack on a successful ${phase} drop` });
          }
        }
      }
      const timing = 'hunt' in action ? { label: 'Average trapping time', seconds: action.intervalSeconds }
        : 'brewTiming' in action ? { label: 'Bottling time', seconds: action.brewTiming.bottling }
        : { label: 'Base interval', seconds: action.intervalSeconds };
      return {
        ...action, key: `${skill}:${action.id}`, skill, outputs, timing,
        inputs: 'hunt' in action && action.hunt.bait
          ? [...action.inputs, { ...action.hunt.bait, note: 'optional bait' }]
          : action.inputs,
        source: 'source' in action ? action.source : 'recipeUrl' in calculator ? calculator.recipeUrl : calculator.dataUrl,
        group: 'recipeGroup' in action ? action.recipeGroup : undefined,
        prerequisite: 'prerequisiteNote' in action ? action.prerequisiteNote : undefined,
      };
    });
  });
}

export interface GameDatabase {
  actions: DatabaseAction[];
  items: DatabaseItem[];
}

/** Every action and item the planner knows, from the bundled calculators or ones updated from game data. */
export function buildGameDatabase(calculators: SkillCalculators = skillCalculators): GameDatabase {
  const plannerRecipes = resourceRecipesForCharacter(null, false, calculators);
  const plannable = new Set(plannerRecipes.flatMap(({ outputs }) => outputs.map(({ itemId }) => itemId)));

  const databaseActions: DatabaseAction[] = [
    ...calculatorActions(calculators),
    ...farmingCrops.map((crop): DatabaseAction => ({
      ...crop, key: `Farming:${crop.id}`, skill: 'Farming', group: crop.category,
      baseXp: crop.xp, outputs: [crop.output], source: farmingSource,
      timing: { label: 'Initial growth time', seconds: crop.growSeconds },
    })),
    ...ranchAnimals.map((animal): DatabaseAction => ({
      ...animal, key: `Ranching:${animal.id}`, skill: 'Ranching', requiredLevel: animal.level,
      baseXp: animal.xp, inputs: animal.feed,
      outputs: animal.products.map((output) => ({ ...output, note: 'per production hour' })),
      source: ranchingSource, prerequisite: animal.requirement,
      timing: { label: 'Maturity time', seconds: animal.maturityMinutes * 60 },
      costs: [{ name: 'GP', quantity: animal.gold }],
    })),
    ...plannerRecipes.filter(({ kind }) => kind === 'purchase').map((recipe): DatabaseAction => ({
      ...recipe, key: `Shop:${recipe.id}`, skill: 'Shop',
      prerequisite: recipe.prerequisiteNote, costs: recipe.currencyCosts,
    })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.skill.localeCompare(b.skill));

  const itemsById = new Map<string, DatabaseItem>();
  for (const action of databaseActions) {
    for (const [amounts, relationship] of [[action.inputs, 'uses'], [action.outputs, 'sources']] as const) {
      for (const { itemId, itemName } of amounts) {
        let item = itemsById.get(itemId);
        if (!item) {
          item = { id: itemId, name: itemName, sources: [], uses: [], canPlan: plannable.has(itemId) };
          itemsById.set(itemId, item);
        }
        if (item[relationship].at(-1) !== action) item[relationship].push(action);
      }
    }
  }

  const databaseItems = [...itemsById.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { actions: databaseActions, items: databaseItems };
}

const bundledDatabase = buildGameDatabase();
export const databaseActions = bundledDatabase.actions;
export const databaseItems = bundledDatabase.items;
