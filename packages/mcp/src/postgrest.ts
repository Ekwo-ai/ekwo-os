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
import { onSocle, socleMarkerAnswer, socleSchemaResolver, SOCLE_MARKER, type SocleBackend } from '@ekwo-ai/core';
import {
  EkwoMcpError,
  explain,
  identifier,
  type AgentSession,
  type Backend,
  type Filter,
  type Row,
  type SelectQuery,
} from './backend.js';

/** The filter half of a PostgREST builder, whatever else it carries. */
interface Filterable<B> {
  eq(column: string, value: never): B;
  neq(column: string, value: never): B;
  gt(column: string, value: never): B;
  gte(column: string, value: never): B;
  lt(column: string, value: never): B;
  lte(column: string, value: never): B;
  in(column: string, values: never): B;
  ilike(column: string, pattern: string): B;
  is(column: string, value: null): B;
}

function applyFilters<B extends Filterable<B>>(builder: B, filters: Filter[] | undefined): B {
  let out = builder;
  for (const filter of filters ?? []) {
    const column = identifier(filter.column);
    switch (filter.op) {
      case 'is':
        out = out.is(column, null);
        break;
      case 'in':
        out = out.in(column, filter.value as never);
        break;
      case 'ilike':
        out = out.ilike(column, filter.value);
        break;
      default:
        out = out[filter.op](column, filter.value as never);
    }
  }
  return out;
}

interface Answer<T> {
  data: T | null;
  error: { message: string; code?: string; details?: string | null; hint?: string | null } | null;
}

/** Unwraps a PostgREST answer, letting the schema's own message through. */
function unwrap<T>(answer: Answer<T>, what: string): T {
  if (answer.error !== null) {
    const { message, details, hint } = answer.error;
    // `details` is where Postgres puts the rest of a raise; keep it.
    const full = [message, details, hint].filter((part) => typeof part === 'string' && part.length > 0).join(' — ');
    throw explain(full.length > 0 ? full : `${what} failed`);
  }
  if (answer.data === null) {
    throw new EkwoMcpError(`${what}: nothing came back`);
  }
  return answer.data;
}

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

  /**
   * The client, pointed at one schema.
   *
   * PostgREST serves a schema other than `public` through the `Accept-Profile`
   * and `Content-Profile` headers, which `supabase-js` sets for you through
   * `.schema()`. It answers 406 for a schema the project does not expose, and
   * no migration can expose one — `ekwo module enable` prints the line to add.
   * The socle's schema is always named too (`onSocle()`, below), so a call
   * never rests on whichever schema the project happens to list first.
   */
  const on = (schema: string | undefined): typeof client =>
    schema === undefined ? client : (client.schema(identifier(schema)) as unknown as typeof client);

  const backend: Backend = {
    mode: 'postgrest',
    actingAs,
    agent: options.agent,

    async rpc<T>(fn: string, args: Record<string, unknown> = {}, schema?: string): Promise<T[]> {
      const answer = (await on(schema).rpc(identifier(fn), args)) as Answer<unknown>;
      const data = unwrap(answer, fn);
      // A function returning one composite row comes back as an object, a
      // set-returning one as an array. Tools see an array either way.
      return (Array.isArray(data) ? data : [data]) as T[];
    },

    // PostgREST cuts every answer at the `max_rows` of its server and says
    // nothing in the body; a range with the exact count is how `readWhole()`
    // of the core reads a long ledger to its last line.
    async rpcPage<T>(
      fn: string,
      args: Record<string, unknown>,
      schema: string | undefined,
      page: { offset: number; limit: number },
    ): Promise<{ rows: T[]; total: number | null }> {
      const answer = (await on(schema)
        .rpc(identifier(fn), args, { count: 'exact' })
        .range(page.offset, page.offset + page.limit - 1)) as Answer<unknown> & { count?: number | null };
      // A range past the end — rows removed since the last one — is refused
      // (`PGRST103`): no rows and no count, which reads again from the start.
      if (answer.error?.code === 'PGRST103') return { rows: [], total: null };
      const data = unwrap(answer, fn);
      return { rows: (Array.isArray(data) ? data : [data]) as T[], total: answer.count ?? null };
    },

    async rpcVoid(fn: string, args: Record<string, unknown> = {}, schema?: string): Promise<void> {
      const answer = (await on(schema).rpc(identifier(fn), args)) as Answer<unknown>;
      if (answer.error !== null) {
        throw explain(answer.error.message);
      }
    },

    async select<T>(query: SelectQuery): Promise<T[]> {
      let builder = on(query.schema).from(identifier(query.table)).select(query.columns.join(','));
      builder = applyFilters(builder, query.where);
      for (const order of query.order ?? []) {
        builder = builder.order(identifier(order.column), { ascending: order.ascending !== false });
      }
      if (query.limit !== undefined) builder = builder.limit(query.limit);
      return unwrap((await builder) as Answer<T[]>, `select from ${query.table}`);
    },

    async insert<T>(
      table: string,
      rows: Row[],
      returning: string[] = ['*'],
      schema?: string,
    ): Promise<T[]> {
      const answer = (await on(schema)
        .from(identifier(table))
        .insert(rows)
        .select(returning.join(','))) as Answer<T[]>;
      return unwrap(answer, `insert into ${table}`);
    },

    async update<T>(
      table: string,
      patch: Row,
      where: Filter[],
      returning: string[] = ['*'],
      schema?: string,
    ): Promise<T[]> {
      let builder = on(schema).from(identifier(table)).update(patch);
      builder = applyFilters(builder, where);
      const answer = (await builder.select(returning.join(','))) as Answer<T[]>;
      return unwrap(answer, `update ${table}`);
    },

    async remove(table: string, where: Filter[], schema?: string): Promise<void> {
      let builder = on(schema).from(identifier(table)).delete();
      builder = applyFilters(builder, where);
      const answer = (await builder) as Answer<unknown>;
      if (answer.error !== null) throw explain(answer.error.message);
    },

    async close(): Promise<void> {
      // Stops the refresh timer; there is no socket to give back.
      await client.auth.stopAutoRefresh();
    },
  };
  return onSocle(backend, socleSchemaResolver((schema) => socleMarkerOver(on(schema))));
}

/** Whether the socle's marker answers in the schema this client is pointed at. */
async function socleMarkerOver(client: SupabaseClient): Promise<boolean> {
  const answer = (await client.rpc(SOCLE_MARKER)) as Answer<unknown> & { status?: number };
  const found = socleMarkerAnswer({ ok: answer.error === null, status: answer.status, code: answer.error?.code });
  if (found === undefined) throw explain(answer.error?.message ?? `${SOCLE_MARKER} failed`);
  return found;
}
