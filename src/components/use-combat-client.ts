import { useEffect, useRef } from 'react';
import { CombatClient } from '../combat/protocol';

/** A combat worker client for one page, stopped when the page goes. */
export function useCombatClient(): CombatClient {
  const client = useRef<CombatClient | null>(null);
  client.current ??= new CombatClient();
  useEffect(() => () => client.current?.dispose(), []);
  return client.current;
}
