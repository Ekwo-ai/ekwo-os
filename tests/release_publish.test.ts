import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — a plain script of the repository, with no types of its own
import { distTag, publishOrder, staleRanges, workspaces } from '../scripts/publish.mjs';

/**
 * What a release publishes is read from the workspaces. The list used to be
 * written by hand in `docs/releasing.md`, and a brick was once in the
 * repository and not in the list.
 */

interface Entry {
  name: string;
  version: string;
  directory: string;
  needs: string[];
}

describe('what a release publishes', () => {
  const order = publishOrder() as Entry[];

  it('is every workspace that is not private, and nothing else', () => {
    const expected = (workspaces() as { pkg: { name: string; private?: boolean } }[])
      .filter(({ pkg }) => pkg.private !== true)
      .map(({ pkg }) => pkg.name)
      .sort();
    expect(order.map((entry) => entry.name).sort()).toEqual(expected);
    expect(new Set(order.map((entry) => entry.name)).size).toBe(order.length);
    expect(order.length).toBeGreaterThan(0);
  });

  it('puts a package after every package of this repository it depends on', () => {
    const position = new Map(order.map((entry, index) => [entry.name, index]));
    for (const entry of order) {
      for (const needed of entry.needs) {
        expect(position.get(needed), `${entry.name} needs ${needed}`).toBeLessThan(
          position.get(entry.name) as number,
        );
      }
    }
    // Not vacuous: something here does depend on something else.
    expect(order.some((entry) => entry.needs.length > 0)).toBe(true);
  });

  it('holds no range on one of its own packages that the repository no longer satisfies', () => {
    expect(staleRanges()).toEqual([]);
  });
});

describe('the release workflow', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

  it('publishes through OIDC, with no stored token', () => {
    expect(workflow).toMatch(/id-token: write/);
    expect(workflow).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
  });

  it('starts on a version tag or by hand, never on a pull request', () => {
    expect(workflow).toMatch(/tags: \['v\*'\]/);
    expect(workflow).toMatch(/workflow_dispatch/);
    expect(workflow).not.toMatch(/pull_request/);
  });

  it('pins the npm version that supports trusted publishing', () => {
    expect(workflow).toMatch(/npm install -g npm@11\.\d+\.\d+/);
  });
});

describe('the dist-tag a version is published under', () => {
  it('is next for a pre-release, whatever its identifiers', () => {
    for (const version of ['1.0.0-rc.1', '1.0.0-rc.12', '0.38.0-beta', '2.0.0-alpha.1', '1.0.0-0.3.7', '1.0.0-x.7.z.92', '1.0.0-rc.1+build.5']) {
      expect(distTag(version), version).toBe('next');
    }
  });

  it('is latest for a plain version, build metadata or not', () => {
    for (const version of ['0.38.0', '1.0.0', '10.20.30', '1.0.0+build.5']) {
      expect(distTag(version), version).toBe('latest');
    }
  });

  it('is what every package of this checkout is published under', () => {
    for (const entry of publishOrder() as Entry[]) {
      expect(distTag(entry.version), entry.name).toBe(entry.version.includes('-') ? 'next' : 'latest');
    }
  });
});
