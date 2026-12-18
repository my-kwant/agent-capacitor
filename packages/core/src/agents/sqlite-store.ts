import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { Labels, NO_RECORD, type Source, type SourceLabels } from '../policy/labels.ts';
import type { Store, Table } from './store.ts';

// A Store in one SQLite file: one table of JSON values, read whole at open and
// kept in Maps, so reads never touch the disk.

type Codec<Value> = { encode(value: Value): unknown; decode(json: unknown): Value };

function asItIs<Value>(): Codec<Value> {
	return { encode: (value) => value, decode: (json) => json as Value };
}

type StoredLabels =
	| { bySource: [Source, SourceLabels][] }
	/** An older row, which doesn't say which source had which label. */
	| { labels: string[]; sources: Source[] };

/** Labels hold a Map, which JSON has no form for. */
const LABELS: Codec<Labels> = {
	encode: (labels): StoredLabels => ({ bySource: [...labels.bySource] }),
	decode: (json) => {
		const stored = json as StoredLabels;
		if ('bySource' in stored) {
			return new Labels(stored.bySource);
		}
		// Any source could have had each label, so all of them get it.
		const each: SourceLabels = { sensitive: stored.labels.includes('sensitive'), untrusted: stored.labels.includes('untrusted') };
		const unnamed = stored.sources.length === 0 && stored.labels.length > 0;
		const sources = unnamed ? [NO_RECORD] : stored.sources;
		return new Labels(sources.map((source) => [source, each]));
	},
};

type Statements = { all: StatementSync; put: StatementSync; remove: StatementSync };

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

export type SqliteStore = Store & { close(): void };

/** Opens or creates the store at `path`, readable by its owner only: conversations carry private data. */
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
		declassifications: tableIn(statements, 'declassifications', asItIs()),
		contexts: tableIn(statements, 'contexts', LABELS),
		conversations: tableIn(statements, 'conversations', asItIs()),
		programs: tableIn(statements, 'programs', asItIs()),
		authored: tableIn(statements, 'authored', LABELS),
		close: () => database.close(),
	};
}
