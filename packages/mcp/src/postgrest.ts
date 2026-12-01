/**
 * The recommended backend: PostgREST, with the user's own session.
 *
 * Supabase already turns the schema into a REST API with an OpenAPI
 * description, and row level security decides what each request may see. So
 * this server holds no privileges of its own: it signs in as the person using
 * it — or is handed their access token — and everything it can do afterwards
 * is what that person can do. There is no service_role path here, on purpose.
 * A server that could read every company would turn "an AI keeps my books"
 * into "an AI holds the keys to everybody's books".
 *
 * `@supabase/supabase-js` does two things this package deliberately does not
 * hand-write: the password grant with its token refresh, and the query string
 * PostgREST expects. Both are the part that cannot be tested here — no test
 * talks to a Supabase project — and a library that is known to work is worth
 * more than code of ours that is merely untested.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseBackend, type SocleBackend, type SupabaseClientLike } from '@ekwo-ai/core';
import { EkwoMcpError, explain, type AgentSession } from './backend.js';

export interface PostgrestBackendOptions {
  supabaseUrl: string;
  anonKey: string;
  /** A session already in hand. Otherwise sign in with the two below. */
  accessToken?: string | undefined;
  email?: string | undefined;
  password?: string | undefined;
  /**
   * A key of Ekwo OS — what `create_api_key()` issues — instead of a person.
   *
   * It travels in `X-Ekwo-Api-Key` and the core's `db_pre_request` hook
   * presents it at the top of every request's transaction (decision 0062), so
   * the caller is on the key's company with the key's capabilities and
   * nothing else. Such a request carries **no `Authorization`**: PostgREST
   * decides the role from that header before any function of the core runs,
   * and the hook is what moves the request off `anon`.
   */
  apiKey?: string | undefined;
  /** The `fetch` every request goes through. A host or a test may hand its own. */
  fetch?: typeof globalThis.fetch | undefined;
  /**
   * Marks every request as an agent's, in `X-Ekwo-Agent` — with the session's
   * choice of `review` or `autopilot` if it made one — and names the session
   * in `X-Ekwo-Agent-Session`. The database reads them to hold a posting to
   * the company's `agent_posting`. The MCP server sets it; a script acting
   * for a person does not.
   */
  agent?: AgentSession | undefined;
}

/** The header the core's pre-request hook reads a key out of. */
export const API_KEY_HEADER = 'X-Ekwo-Api-Key';

/** The header that says a request is an agent's (`agent_call()`), and its session's choice. */
export const AGENT_HEADER = 'X-Ekwo-Agent';

/** The header that names the session of an agent, for the audit trail. */
export const AGENT_SESSION_HEADER = 'X-Ekwo-Agent-Session';

/**
 * A `fetch` that never sends `Authorization`.
 *
 * `supabase-js` puts the publishable key in `Authorization` when nothing else
 * is there. With a key of Ekwo OS on the request that is the one header that
 * must be absent, so it is taken off on the way out rather than trusted not to
 * be added.
 */
function withoutAuthorization(inner: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.delete('authorization');
    return inner(input, { ...init, headers });
  };
}

/**
 * Signs in, or takes the token it was given, and returns the backend.
 *
 * With an email and a password the client keeps the session in memory and
 * refreshes it on its own; nothing is written to disk, so a long-running
 * server outlives the first hour without a credential cache existing.
 */
export async function postgrestBackend(options: PostgrestBackendOptions): Promise<SocleBackend> {
  const apiKey = options.apiKey !== undefined && options.apiKey.length > 0 ? options.apiKey : undefined;
  const headers: Record<string, string> = {};
  if (apiKey !== undefined) {
    headers[API_KEY_HEADER] = apiKey;
  } else if (options.accessToken !== undefined && options.accessToken.length > 0) {
    headers['Authorization'] = `Bearer ${options.accessToken}`;
  }
  if (options.agent !== undefined) {
    headers[AGENT_HEADER] = options.agent.posting ?? 'on';
    if (options.agent.id !== undefined) headers[AGENT_SESSION_HEADER] = options.agent.id;
  }

  const baseFetch = options.fetch ?? globalThis.fetch;
  const client: SupabaseClient = createClient(options.supabaseUrl, options.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: apiKey === undefined && options.accessToken === undefined,
      detectSessionInUrl: false,
    },
    global: { headers, fetch: apiKey === undefined ? baseFetch : withoutAuthorization(baseFetch) },
  });

  let actingAs: string | undefined;

  if (apiKey !== undefined) {
    // A key is not a person: there is nobody to sign in and no user id to
    // report. What it may do is decided by the capabilities it carries, on
    // the one company it was issued for.
    actingAs = undefined;
  } else if (options.accessToken === undefined || options.accessToken.length === 0) {
    if (options.email === undefined || options.password === undefined) {
      throw new EkwoMcpError(
        'no_credentials: set EKWO_EMAIL and EKWO_PASSWORD, or EKWO_ACCESS_TOKEN',
      );
    }
    const { data, error } = await client.auth.signInWithPassword({
      email: options.email,
      password: options.password,
    });
    if (error !== null) {
      throw new EkwoMcpError(`sign_in_failed: ${error.message}`);
    }
    actingAs = data.user?.id;
  } else {
    const { data } = await client.auth.getUser(options.accessToken);
    actingAs = data.user?.id;
  }

  // The five operations over this client, and the socle found by its marker,
  // are the core's: `EkwoClient` builds the same backend over the client its
  // caller signed in.
  return supabaseBackend(client as unknown as SupabaseClientLike, { actingAs, agent: options.agent, explain });
}
