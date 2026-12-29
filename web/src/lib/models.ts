import type { EngineProvider } from '@shared/types';

/**
 * Model ids whose refusals were removed or abliterated. Providers mark their catalogue, but a mixed
 * provider can serve both kinds, so each model is checked by name as well.
 */
const UNCENSORED_ID = /(uncensor|abliter|derestrict|unfilter|unrestrict|refuseless|heretic|dolphin|magnum|obliterat|nsfw|dealignai|unslop)/i;

/** True when the model is uncensored / abliterated, either by its provider's catalogue or its id. */
export function isUncensoredModel(id: string, provider?: Pick<EngineProvider, 'category'> | null): boolean {
  if (!id) return false;
  if (provider?.category === 'uncensored') return true;
  return UNCENSORED_ID.test(id);
}
