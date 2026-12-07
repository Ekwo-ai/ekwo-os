/**
 * Machine keys: the ones a company issued, and issuing another.
 *
 * What the MCP tools `list_api_keys` and `create_api_key` answer and what
 * `ekwo key list` and `ekwo key create` print, from one place. A key's posting
 * mode is fixed here, when it is issued — `review` unless the person asks for
 * `autopilot` — and never at a call: the database ignores the mark a request
 * made with the key carries, and has no way to raise a key afterwards.
 */

import { backendSupports, schemaTooOldFor, type Backend, type Row, type SocleBackend } from './backend.js';
import * as columns from './columns.js';
import { only } from './shared.js';

/** How a key posts a document: as its company's setting says, or directly. */
export const KEY_POSTING = ['review', 'autopilot'] as const;
export type KeyPosting = (typeof KEY_POSTING)[number];

export interface ListApiKeysArgs {
  company_id: string;
  /** Also the ones withdrawn or expired. */
  include_withdrawn?: boolean;
}

export async function listApiKeys(backend: Backend, args: ListApiKeysArgs): Promise<unknown> {
  const keys = await backend.select<Row>({
    table: 'api_keys',
    columns: columns.API_KEY,
    where: [{ column: 'company_id', op: 'eq', value: args.company_id }],
    order: [{ column: 'created_at', ascending: false }],
  });

  const now = Date.now();
  const described = keys.map((key) => ({ ...key, state: apiKeyState(key, now) }));
  return {
    api_keys:
      args.include_withdrawn === true
        ? described
        : described.filter((key) => key.state === 'live'),
    note: 'The secret of a key exists only in the answer that created it. A key that is lost is withdrawn and issued again; so is a key wanted in another posting mode.',
  };
}

function apiKeyState(key: Row, now: number): string {
  if (key['revoked_at'] !== null && key['revoked_at'] !== undefined) return 'withdrawn';
  const expires = key['expires_at'];
  if (typeof expires === 'string' && Date.parse(expires) <= now) return 'expired';
  return 'live';
}

export interface CreateApiKeyArgs {
  company_id: string;
  name: string;
  capabilities: string[];
  expires_at?: string | null | undefined;
  /** Fixed for good. `autopilot` needs company.write, and a company that is not review_only. */
  posting_mode?: KeyPosting | undefined;
  /**
   * The database login the key is issued for, a member of `ekwo_reporting`:
   * that login holds the key by connecting, and nobody presents it. Left out,
   * the key is presented like any other.
   */
  database_role?: string | null | undefined;
}

export async function createApiKey(backend: Backend, args: CreateApiKeyArgs): Promise<unknown> {
  const call: Record<string, unknown> = {
    p_company_id: args.company_id,
    p_name: args.name,
    p_capabilities: args.capabilities,
    p_expires_at: args.expires_at ?? null,
  };
  // A schema older than the posting modes (0.21.0) issues a key with the four
  // arguments it always took, and has no mode to fix on it: asking for
  // autopilot there is refused by name rather than dropped.
  if (await backendSupports(backend, 'agent_posting')) {
    call['p_posting_mode'] = args.posting_mode ?? 'review';
  } else if (args.posting_mode === 'autopilot') {
    const installed = (await (backend as SocleBackend).schemaVersion()) ?? 'an older version';
    throw schemaTooOldFor('agent_posting', installed, 'a key in autopilot');
  }
  // Sent only when asked for, so a schema older than the column (0.34.0)
  // issues every other key exactly as before, and a key for a login there is
  // refused by name.
  if (args.database_role !== undefined && args.database_role !== null) {
    if (!(await backendSupports(backend, 'key_database_role'))) {
      const installed = (await (backend as SocleBackend).schemaVersion()) ?? 'an older version';
      throw schemaTooOldFor('key_database_role', installed, 'a key issued for a database login');
    }
    call['p_database_role'] = args.database_role;
  }
  const created = only(await backend.rpc<Row>('create_api_key', call), 'the key could not be issued');
  return {
    api_key: created,
    note:
      call['p_database_role'] === undefined
        ? 'The secret is in this answer and nowhere else — only its hash is stored. Show it to the user once, and tell them it cannot be read back.'
        : 'The key is held by the database login it was issued for, as soon as it connects; its secret is refused wherever it is presented, so there is nothing to keep.',
  };
}
