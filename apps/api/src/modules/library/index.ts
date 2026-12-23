import type { Module } from '../../kernel.ts';
import { arrange } from './arrange.ts';
import { customFields } from './custom-fields.ts';
import { savedFilters } from './saved-filters.ts';
import { sharedSteps } from './shared-steps.ts';
import { transfer } from './transfer.ts';

export default {
  name: 'library',
  endpoints: [...customFields, ...sharedSteps, ...savedFilters, ...arrange, ...transfer],
} satisfies Module;
