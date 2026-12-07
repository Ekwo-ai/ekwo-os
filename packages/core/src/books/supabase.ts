/**
 * A `Backend` over a `@supabase/supabase-js` client, signed in already.
 *
 * The MCP server signs a person in and hands its client here; `EkwoClient`
 * does the same with the client its caller built. Both then read and write
 * through the same five operations as every other surface, and both find the
 * socle by its marker (decision 0090): `ekwo`, or `public` on an installation
 * the socle has not moved out of yet. A call never rests on whichever schema
 * the client happens to be bound to.
 *
 * The client is described by its shape, not imported: this package keeps no
 * runtime dependency on `supabase-js`, and any client that answers the same
 * builder calls works.
 */

import { BooksError, identifier, onSocle, socleMarkerAnswer, socleSchemaResolver, type AgentSession, type Backend, type Filter, type Row, type SelectQuery, type SocleBackend } from './backend.js';
import { SOCLE_MARKER, SOCLE_SCHEMA } from './socle-names.js';
import { socleCode } from '../refusal.js';

/** What PostgREST answers, as `supabase-js` hands it over. */
export interface PostgrestAnswer {
  data: unknown;
  error: { message: string; code?: string; details?: string | null; hint?: string | null } | null;
  count?: number | null;
  status?: number;
}

/** A request being built — filters, order, range — which answers once awaited. */
export interface PostgrestRequestLike extends PromiseLike<PostgrestAnswer> {
  eq(column: string, value: unknown): PostgrestRequestLike;
  neq(column: string, value: unknown): PostgrestRequestLike;
  gt(column: string, value: unknown): PostgrestRequestLike;
  gte(column: string, value: unknown): PostgrestRequestLike;
  lt(column: string, value: unknown): PostgrestRequestLike;
  lte(column: string, value: unknown): PostgrestRequestLike;
  in(column: string, values: unknown[]): PostgrestRequestLike;
  ilike(column: string, pattern: string): PostgrestRequestLike;
  is(column: string, value: null): PostgrestRequestLike;
  order(column: string, options: { ascending: boolean }): PostgrestRequestLike;
  limit(count: number): PostgrestRequestLike;
  range(from: number, to: number): PostgrestRequestLike;
  select(columns: string): PostgrestRequestLike;
}

/** The slice of a `supabase-js` client a backend is built on. */
export interface SupabaseClientLike {
  rpc(fn: string, args?: Record<string, unknown>, options?: { count?: 'exact' }): PostgrestRequestLike;
  /** Tables. A client without it answers functions only, and a table read says so by name. */
  from?(table: string): {
    select(columns: string): PostgrestRequestLike;
    insert(rows: Row[]): PostgrestRequestLike;
    update(patch: Row): PostgrestRequestLike;
    delete(): PostgrestRequestLike;
  };
  /**
   * The same client, pointed at one schema — `Accept-Profile` and
   * `Content-Profile`. A client without it is taken as bound to the socle's
   * schema already, and every call goes to that one.
   */
  schema?(name: string): SupabaseClientLike;
  auth?: { stopAutoRefresh?(): Promise<void> | void };
}

export interface SupabaseBackendOptions {
  /** Who the client is signed in as, when the caller knows. */
  actingAs?: string | undefined;
  /** Set by a surface that marks every request as an agent's. */
  agent?: AgentSession | undefined;
  /** Turns a message of the database into the error a surface throws. Defaults to a `BooksError` carrying its code. */
  explain?: ((message: string) => Error) | undefined;
}

/** The error of the database, its code read from the message. */
function plainError(message: string): Error {
  const code = socleCode(message);
  return new BooksError(message, code === undefined ? {} : { code });
}

/** The filter half of a request, whatever else it carries. */
function applyFilters(builder: PostgrestRequestLike, filters: Filter[] | undefined): PostgrestRequestLike {
  let out = builder;
  for (const filter of filters ?? []) {
    const column = identifier(filter.column);
    switch (filter.op) {
      case 'is':
        out = out.is(column, null);
        break;
      case 'in':
        out = out.in(column, filter.value);
        break;
      case 'ilike':
        out = out.ilike(column, filter.value);
        break;
      default:
        out = out[filter.op](column, filter.value);
    }
  }
  return out;
}

/**
 * The backend over `client`, with the socle found by its marker and named on
 * every call (`onSocle()`). The client is signed in already: what it may see
 * is what row level security lets that person see.
 */
export function supabaseBackend(client: SupabaseClientLike, options: SupabaseBackendOptions = {}): SocleBackend {
  const explain = options.explain ?? plainError;

  /** Unwraps an answer, letting the schema's own message through. */
  const unwrap = (answer: PostgrestAnswer, what: string): unknown => {
    if (answer.error !== null) {
      const { message, details, hint } = answer.error;
      // `details` is where Postgres puts the rest of a raise; keep it.
      const full = [message, details, hint].filter((part) => typeof part === 'string' && part.length > 0).join(' — ');
      throw explain(full.length > 0 ? full : `${what} failed`);
    }
    if (answer.data === null) throw new BooksError(`${what}: nothing came back`);
    return answer.data;
  };

  /**
   * The client, pointed at one schema. PostgREST answers 406 for a schema the
   * project does not expose, and no migration can expose one.
   */
  const on = (schema: string | undefined): SupabaseClientLike =>
    schema === undefined || client.schema === undefined ? client : client.schema(identifier(schema));

  const tables = (schema: string | undefined, table: string) => {
    const target = on(schema);
    if (target.from === undefined) {
      throw new BooksError(`client_without_tables: this client calls functions only, and reading ${table} needs a table.`);
    }
    return target.from(identifier(table));
  };

  const asRows = <T>(data: unknown): T[] => (Array.isArray(data) ? data : [data]) as T[];

  const backend: Backend = {
    mode: 'postgrest',
    actingAs: options.actingAs,
    agent: options.agent,

    async rpc<T>(fn: string, args: Record<string, unknown> = {}, schema?: string): Promise<T[]> {
      // A function returning one composite row comes back as an object, a
      // set-returning one as an array. Callers see an array either way.
      return asRows<T>(unwrap(await on(schema).rpc(identifier(fn), args), fn));
    },

    // PostgREST cuts every answer at the `max_rows` of its server and says
    // nothing in the body; a range with the exact count is how `readWhole()`
    // reads a long ledger to its last line.
    async rpcPage<T>(
      fn: string,
      args: Record<string, unknown>,
      schema: string | undefined,
      page: { offset: number; limit: number },
    ): Promise<{ rows: T[]; total: number | null }> {
      const answer = await on(schema)
        .rpc(identifier(fn), args, { count: 'exact' })
        .range(page.offset, page.offset + page.limit - 1);
      // A range past the end — rows removed since the last one — is refused
      // (`PGRST103`): no rows and no count, which reads again from the start.
      if (answer.error?.code === 'PGRST103') return { rows: [], total: null };
      return { rows: asRows<T>(unwrap(answer, fn)), total: answer.count ?? null };
    },

    async rpcVoid(fn: string, args: Record<string, unknown> = {}, schema?: string): Promise<void> {
      const answer = await on(schema).rpc(identifier(fn), args);
      if (answer.error !== null) throw explain(answer.error.message);
    },

    async select<T>(query: SelectQuery): Promise<T[]> {
      let builder = applyFilters(tables(query.schema, query.table).select(query.columns.join(',')), query.where);
      for (const order of query.order ?? []) {
        builder = builder.order(identifier(order.column), { ascending: order.ascending !== false });
      }
      if (query.offset !== undefined && query.offset > 0) {
        builder = builder.range(query.offset, query.offset + (query.limit ?? Number.MAX_SAFE_INTEGER - query.offset) - 1);
      } else if (query.limit !== undefined) {
        builder = builder.limit(query.limit);
      }
      return unwrap(await builder, `select from ${query.table}`) as T[];
    },

    async insert<T>(table: string, rows: Row[], returning: string[] = ['*'], schema?: string): Promise<T[]> {
      const answer = await tables(schema, table).insert(rows).select(returning.join(','));
      return unwrap(answer, `insert into ${table}`) as T[];
    },

    async update<T>(table: string, patch: Row, where: Filter[], returning: string[] = ['*'], schema?: string): Promise<T[]> {
      const builder = applyFilters(tables(schema, table).update(patch), where);
      return unwrap(await builder.select(returning.join(',')), `update ${table}`) as T[];
    },

    async remove(table: string, where: Filter[], schema?: string): Promise<void> {
      const answer = await applyFilters(tables(schema, table).delete(), where);
      if (answer.error !== null) throw explain(answer.error.message);
    },

    async close(): Promise<void> {
      // Stops the refresh timer; there is no socket to give back.
      await client.auth?.stopAutoRefresh?.();
    },
  };

  // A client that cannot be pointed at a schema is bound to the socle's
  // already — Ekwo Cloud builds it so — and there is nothing to look for.
  const socle =
    client.schema === undefined
      ? async (): Promise<string> => SOCLE_SCHEMA
      : socleSchemaResolver((schema) => socleMarkerOver(on(schema), explain));
  return onSocle(backend, socle);
}

/** Whether the socle's marker answers in the schema this client is pointed at. */
async function socleMarkerOver(client: SupabaseClientLike, explain: (message: string) => Error): Promise<boolean> {
  const answer = await client.rpc(SOCLE_MARKER);
  const found = socleMarkerAnswer({ ok: answer.error === null, status: answer.status, code: answer.error?.code });
  if (found === undefined) throw explain(answer.error?.message ?? `${SOCLE_MARKER} failed`);
  return found;
}
