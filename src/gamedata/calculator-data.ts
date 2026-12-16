// The calculator data the app uses: the bundled datasets, brought up to date
// with the imported game data when there is some.

import { createContext, useContext } from 'react';
import { skillCalculators, type SkillCalculators } from '../data/skill-calculators';
import { overlayCalculators, summarizeOverlay, type SkillOverlayReport } from './calculator-overlay.ts';
import type { StoredGameData } from './store.ts';

export interface CalculatorData {
  calculators: SkillCalculators;
  reports: SkillOverlayReport[];
  summary: ReturnType<typeof summarizeOverlay>;
  /** The imported game data laid over the bundled data, or null when only bundled data is used. */
  sourceId: string | null;
  /** Set when the imported game data could not be applied; the bundled data is used instead. */
  error?: string;
}

const emptySummary = summarizeOverlay([]);

export const bundledCalculatorData: CalculatorData = { calculators: skillCalculators, reports: [], summary: emptySummary, sourceId: null };

export function buildCalculatorData(active: StoredGameData | null): CalculatorData {
  if (!active) return bundledCalculatorData;
  try {
    const { calculators, reports } = overlayCalculators(active.data);
    return { calculators, reports, summary: summarizeOverlay(reports), sourceId: active.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...bundledCalculatorData, error: `The imported game data could not be applied to the calculators: ${message}` };
  }
}

export const CalculatorDataContext = createContext<CalculatorData>(bundledCalculatorData);

export function useCalculatorData(): CalculatorData {
  return useContext(CalculatorDataContext);
}
