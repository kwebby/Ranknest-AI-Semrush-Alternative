/**
 * Minimal ambient types for `node:sqlite`, used by lib/history/buffer.
 *
 * The module is built into Node 22.5+ but only typed by @types/node 22+, and this
 * project is pinned to @types/node 20. Delete this file the moment @types/node is
 * bumped — the real declarations are more complete and would conflict with these.
 *
 * Only the surface the history buffer actually uses is declared.
 */

declare module "node:sqlite" {
  type SqliteValue = string | number | bigint | boolean | null | Uint8Array;

  interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  class StatementSync {
    all(...params: SqliteValue[]): unknown[];
    get(...params: SqliteValue[]): unknown;
    run(...params: SqliteValue[]): StatementResultingChanges;
  }

  export class DatabaseSync {
    constructor(path: string, options?: { open?: boolean; readOnly?: boolean });
    close(): void;
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
