import type { Module } from '../../kernel.ts';
import { compare } from './compare.ts';
import { overview } from './overview.ts';
import { results } from './results.ts';
import { saved } from './saved.ts';
import { openShare, share } from './share.ts';

export default {
  name: 'reports',
  endpoints: [overview, ...results, compare, ...saved, ...share],
  open: openShare,
} satisfies Module;
