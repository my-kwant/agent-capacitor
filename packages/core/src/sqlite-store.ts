import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { Held, Label } from './taint.ts';
import type { Store, Table } from './store.ts';

// A Store in one SQLite file, through Node's built-in node:sqlite, which is
// synchronous as the Store interface is.
//
// How it is organized:
//   - One table, `records (table_name, name, value)`, holds all five of the
//     store's tables, each value as JSON.
//   - Each table is read whole when the store opens and kept in a Map. Reads
//     come from the Map, so `get` gives back the same object every time (the
//     runtime tells its own agents by identity); `set` and `delete` change
//     the Map and the file together.
//   - A value changed in place reaches the file when it is set again, which
//     is what the Store interface already asks of its callers.
//
// The file holds what agents were allowed to read: conversations carry
// private data. It is created readable by its owner only; keep it outside
// every agent's home.

/** How one table's values become JSON and come back. */
type Codec<Value> = { encode(value: Value): unknown; decode(json: unknown): Value };

function asItIs<Value>(): Codec<Value> {
	return { encode: (value) => value, decode: (json) => json as Value };
}

/** What a conversation holds is in Sets, which JSON has no form for: they are stored as arrays. */
const CONTEXT: Codec<Held> = {
	encode: (context) => ({ labels: [...context.labels], sources: [...context.sources] }),
	decode: (json) => {
		const stored = json as { labels: Label[]; sources: string[] };
		return { labels: new Set(stored.labels), sources: new Set(stored.sources) };
	},
};

type Statements = { all: StatementSync; put: StatementSync; remove: StatementSync };

/** One of the store's tables: a Map loaded from the file, with every write sent to both. */
function tableIn<Value>(statements: Statements, tableName: string, codec: Codec<Value>): Table<Value> {
	const rows = statements.all.all(tableName) as { name: string; value: string }[];
	const loaded = new Map<string, Value>(rows.map((row) => [row.name, codec.decode(JSON.parse(row.value))]));
	return {
		get: (name) => loaded.get(name),
		has: (name) => loaded.has(name),
		keys: () => loaded.keys(),
		values: () => loaded.values(),
		get size() {
			return loaded.size;
		},
		set(name, value) {
			// The file first: if it refuses the write, the Map still says what is stored.
			statements.put.run(tableName, name, JSON.stringify(codec.encode(value)));
			loaded.set(name, value);
		},
		delete(name) {
			statements.remove.run(tableName, name);
			loaded.delete(name);
		},
	};
}

/** A store that lasts: `close` it when done. */
export type SqliteStore = Store & { close(): void };

/** Opens the store in the file at `path`, creating it, readable by its owner only, if it isn't there. */
export function sqliteStore(path: string): SqliteStore {
	// Created here rather than by SQLite, so it never exists with wider permissions.
	closeSync(openSync(path, 'a', 0o600));
	chmodSync(path, 0o600);

	const database = new DatabaseSync(path);
	database.exec(`
		CREATE TABLE IF NOT EXISTS records (
			table_name TEXT NOT NULL,
			name TEXT NOT NULL,
			value TEXT NOT NULL,
			PRIMARY KEY (table_name, name)
		) WITHOUT ROWID
	`);
	// Before programs had records, the table only listed the broken ones.
	database.exec(`UPDATE OR REPLACE records SET table_name = 'programs', value = '{"state":"broken"}' WHERE table_name = 'brokenPrograms'`);
	const statements: Statements = {
		all: database.prepare('SELECT name, value FROM records WHERE table_name = ?'),
		put: database.prepare('INSERT INTO records (table_name, name, value) VALUES (?, ?, ?) ON CONFLICT (table_name, name) DO UPDATE SET value = excluded.value'),
		remove: database.prepare('DELETE FROM records WHERE table_name = ? AND name = ?'),
	};

	return {
		agents: tableIn(statements, 'agents', asItIs()),
		overrides: tableIn(statements, 'overrides', asItIs()),
		contexts: tableIn(statements, 'contexts', CONTEXT),
		conversations: tableIn(statements, 'conversations', asItIs()),
		programs: tableIn(statements, 'programs', asItIs()),
		close: () => database.close(),
	};
}
