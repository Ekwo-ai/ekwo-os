import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      // `packages/mcp` depends on `@ekwo-ai/core` the way a published package
      // does. In this repository the tests read its source instead of its
      // build, so `npm test` never depends on `npm run build` having run —
      // which is the order the CI uses, and the order a fresh clone has.
      { find: '@ekwo-ai/core', replacement: here('./packages/core/src/index.ts') },
      // Same reason for each format a test reads. A test imports a format by
      // its published name — `@ekwo-ai/<family>/<format>` — so what it
      // exercises is what a stranger installs, and not a relative path into a
      // folder. The two modules that are not a format's `src/index.ts` come
      // first: the first alias that matches wins.
      {
        find: '@ekwo-ai/invoice-formats/factur-x/pdf',
        replacement: here('./packages/formats/invoice-formats/factur-x/src/pdf.ts'),
      },
      {
        find: '@ekwo-ai/ledger-formats/xbrl-cbso/pcmn',
        replacement: here('./packages/formats/ledger-formats/xbrl-cbso/src/pcmn/index.ts'),
      },
      {
        find: /^@ekwo-ai\/(invoice-formats|bank-statement-formats|ledger-formats)\/([a-z0-9-]+)$/,
        replacement: here('./packages/formats/$1/$2/src/index.ts'),
      },
      { find: '@ekwo-ai/document-reading', replacement: here('./packages/document-reading/src/index.ts') },
    ],
  },
  test: {
    // The core's tests, the tests each format brought with it, the reader
    // that composes them (`document-reading`), and the tests of each module.
    // A format family and a module are published on their own, so their
    // suites stay where they live; one `npm test` has to run all three, or one
    // of them breaks where nobody looks.
    include: [
      'tests/**/*.test.ts',
      'packages/formats/*/*/test/**/*.test.ts',
      'packages/document-reading/test/**/*.test.ts',
      'modules/*/tests/**/*.test.ts',
    ],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Most files start one or more PGlite, each a Postgres in WebAssembly
    // whose heap is hundreds of megabytes and is not given back to the system
    // while the process lives. Each file therefore runs in a child process of
    // its own (`forks`, isolated), which exits with the file: whatever one
    // file grew, the next does not inherit. Threads would share one process,
    // and so one heap, across every file a worker runs.
    pool: 'forks',
    isolate: true,
    // The schema is built once per run (`freshDatabase` loads it), and a file
    // that leaves a database open fails instead of holding it.
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/setup.ts'],
  },
});
