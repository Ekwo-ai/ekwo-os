/**
 * A page of a list asked through `supabase-js`: `offset` becomes the range
 * PostgREST reads, and a read without one keeps its plain limit.
 *
 * The client here records the calls a select makes and answers every one with
 * no rows: what is checked is the request, which is all this backend builds.
 */

import { describe, expect, it } from 'vitest';
import { supabaseBackend, type SupabaseClientLike } from '../packages/core/src/books/supabase.js';

function recordingClient(): { client: SupabaseClientLike; calls: string[] } {
  const calls: string[] = [];
  const builder = (): unknown => {
    const answer = Promise.resolve({ data: [], error: null });
    const proxy: unknown = new Proxy(
      {},
      {
        get(_target, method: string) {
          if (method === 'then') return answer.then.bind(answer);
          return (...args: unknown[]) => {
            calls.push(`${method}(${args.map((a) => JSON.stringify(a)).join(',')})`);
            return proxy;
          };
        },
      },
    );
    return proxy;
  };
  const client = {
    rpc: () => builder(),
    from: () => ({ select: () => builder(), insert: () => builder(), update: () => builder(), delete: () => builder() }),
  } as unknown as SupabaseClientLike;
  return { client, calls };
}

describe('supabaseBackend select', () => {
  it('reads a page past the first one as a range, and the first one with its limit', async () => {
    const { client, calls } = recordingClient();
    const backend = supabaseBackend(client);

    await backend.select({ table: 'documents', columns: ['id'], order: [{ column: 'id' }], limit: 3, offset: 4 });
    expect(calls).toContain('range(4,6)');
    expect(calls.some((call) => call.startsWith('limit('))).toBe(false);

    calls.length = 0;
    await backend.select({ table: 'documents', columns: ['id'], limit: 3, offset: 0 });
    expect(calls).toContain('limit(3)');
    expect(calls.some((call) => call.startsWith('range('))).toBe(false);
  });
});
