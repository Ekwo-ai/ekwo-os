import { defineConfig } from 'vitest/config';

// This package is published on its own and is meant to be read, and run,
// outside this repository. `npm test` in this directory runs the tests of
// every format of the family and nothing else; `npx vitest run <format>` runs
// one. Without this file the root configuration is found instead, whose
// patterns are written from the repository root and match nothing from here.
export default defineConfig({
  test: {
    include: ['*/test/**/*.test.ts'],
  },
});
