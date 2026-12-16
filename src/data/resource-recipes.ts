import type { ItemAmount } from '../calculator';
import type { ResourceRecipe } from '../resource-planner';
import type { DecodedSave } from '../schemas/save';
import { expectedArtisanSteps } from './artisan';
import { resolveBeastcraftingStations } from './beastcrafting';
import { skillCalculators, type SkillCalculators } from './skill-calculators';
import { woodcuttingSource } from './woodcutting';
import { resolveWoodcuttingRates } from './woodcutting-modifiers';
import { miningResourceRecipes } from './mining';

const item = (itemId: string, itemName: string, quantity = 1): ItemAmount => ({ itemId, itemName, quantity });
const bowstring = item('Bowstring', 'Bowstring');
const feathers = item('Feathers', 'Feathers');
const sand = item('BucketofSand', 'Bucket of Sand');

const artisanRecipeIds = new Map([
  ['Bowstring', 'crafting-bowstring'],
  ['String', 'crafting-string'],
  ['Leather', 'crafting-leather'],
  ['ReinforcedString', 'crafting-reinforced-string'],
  ['FortifiedString', 'crafting-fortified-string'],
  ['EmptyVial', 'crafting-pack-of-vials'],
  ['NormalBow', 'fletching-normal-bow'],
  ['ArrowShaft', 'fletching-arrow-shaft'],
  ['HeadlessArrows', 'fletching-headless-arrows'],
  ['CopperArrows', 'fletching-copper-arrows'],
  ['CopperBar', 'smithing-copper-bar'],
  ['CopperArrowtips', 'smithing-copper-arrowtips'],
  ['MoltenGlass', 'smithing-molten-glass'],
]);
function artisanSources(calculators: SkillCalculators): ResourceRecipe[] {
  return (['Crafting', 'Fletching', 'Smithing'] as const).flatMap((skill) => calculators[skill].actions.flatMap((recipe) => {
    const id = skill === 'Smithing' && recipe.recipeGroup === 'Smelting'
      ? `smithing-${recipe.id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`
      : artisanRecipeIds.get(recipe.id);
    return id ? [{ ...recipe, id, skill }] : [];
  }));
}

function firemakingSources(calculators: SkillCalculators): ResourceRecipe[] {
  const actions = calculators.Firemaking.actions;
  const normalBurn = actions.find(({ id }) => id === 'NormalLog') ?? actions[0];
  return normalBurn.drops.map(({ chance, ...drop }) => ({
    id: `firemaking-normal-${drop.itemId}`,
    skill: 'Firemaking',
    name: `Burn Normal Logs for ${drop.itemName}`,
    kind: 'gathering',
    requiredLevel: normalBurn.requiredLevel,
    baseXp: normalBurn.baseXp,
    intervalSeconds: normalBurn.intervalSeconds,
    outputChance: chance,
    inputs: normalBurn.inputs,
    outputs: [drop],
    source: normalBurn.source,
  }));
}

/** Recipes that do not depend on the character, built once per calculator set. */
const fixedSources = new WeakMap<SkillCalculators, { artisan: ResourceRecipe[]; firemaking: ResourceRecipe[] }>();
function characterIndependentSources(calculators: SkillCalculators) {
  let sources = fixedSources.get(calculators);
  if (!sources) {
    sources = { artisan: artisanSources(calculators), firemaking: firemakingSources(calculators) };
    fixedSources.set(calculators, sources);
  }
  return sources;
}

function shop(output: ItemAmount, gp: number, inputs: ItemAmount[] = [], prerequisiteNote?: string): ResourceRecipe {
  return {
    id: `shop-${output.itemId}`, kind: 'purchase', skill: 'Shop', name: `Buy ${output.itemName}`,
    requiredLevel: 1, baseXp: 0, intervalSeconds: 0, inputs, outputs: [output],
    currencyCosts: gp > 0 ? [{ id: 'GoldPieces', name: 'GP', quantity: gp }] : [],
    prerequisiteNote, source: `https://db.melvor.aevv.net/shop-purchase/${output.itemId}`,
  };
}

const shopSources = [
  shop(sand, 5),
  shop(item('CopperArrows', 'Copper Arrows'), 15, [], 'Buying Copper Arrows requires Skilled Fletcher. Verify this rank in game.'),
  shop(item('HeadlessArrows', 'Headless Arrows', 10), 40, [feathers], 'Buying Headless Arrows requires Skilled Fletcher. Verify this rank in game.'),
  shop(bowstring, 0, [item('Flax', 'Flax')], 'Buying Bowstring requires Skilled Crafter. Verify this rank in game.'),
];

export function resourceRecipesForCharacter(save: DecodedSave | null, useImportedBonuses = true, calculators: SkillCalculators = skillCalculators): ResourceRecipe[] {
  const gathering = calculators.Woodcutting.actions.map((action): ResourceRecipe => {
    const rates = resolveWoodcuttingRates(action, save, useImportedBonuses);
    return {
      ...action,
      skill: 'Woodcutting',
      kind: 'gathering',
      source: woodcuttingSource.recipeUrl,
      intervalSeconds: rates.intervalSeconds,
      baseXp: action.baseXp * (1 + rates.xpPercentage / 100),
      outputs: action.outputs.map((output, index) => ({
        ...output,
        quantity: output.quantity + (index === 0 ? rates.primaryQuantityBonus : 0),
      })),
    };
  });
  const { stepSkipping } = resolveBeastcraftingStations(useImportedBonuses ? save : null);
  const beastcrafting = calculators.Beastcrafting.actions.map((recipe): ResourceRecipe => ({
    ...recipe,
    id: `beastcrafting-${recipe.id}`,
    skill: 'Beastcrafting',
    intervalSeconds: recipe.secondsPerStep * expectedArtisanSteps(recipe.steps, stepSkipping / 100),
  }));
  const { artisan, firemaking } = characterIndependentSources(calculators);
  return [...gathering, ...miningResourceRecipes, ...artisan, ...beastcrafting, ...firemaking, ...shopSources];
}
