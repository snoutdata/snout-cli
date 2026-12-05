import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import { CliFailure } from '../failure.js';
import type { PgResult, PgTarget } from '../pgWire.js';
import { checkLoginName, checkTimeout, createStatements, logins, qualifiedTable, scramVerifier, tableList } from './logins.js';
import type { SqlHost } from './sql.js';

test('the verifier is the text form Postgres stores, and never holds the password', () => {
	// RFC 7677's example: user "user", password "pencil", salt W22ZaJ0SNY7soEsUEjb6gQ==, 4096 rounds.
	const verifier = scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'));
	assert.equal(verifier, 'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=');
	assert.ok(!verifier.includes('pencil'));
});

test('a login name is lower case, and never a platform name', () => {
	assert.equal(checkLoginName('android_api', 'abc123'), 'android_api');
	for (const bad of [undefined, 'A', 'Android', 'a-b', 'snout_app', 'pg_x', 'abc123_owner', 'anon', 'service_role', 'x']) {
		assert.throws(() => checkLoginName(bad, 'abc123'), UsageError, String(bad));
	}
});

test('tables are public unless a schema is given, quoted, and nothing else gets through', () => {
	assert.equal(qualifiedTable('orders').sql, '"public"."orders"');
	assert.equal(qualifiedTable('sales.Orders').sql, '"sales"."Orders"');
	for (const bad of ['a.b.c', 'orders; drop table x', 'a"b', '']) {
		assert.throws(() => qualifiedTable(bad), UsageError, bad);
	}
	assert.deepEqual(tableList(' a, b ,,c'), ['a', 'b', 'c']);
	assert.deepEqual(tableList(undefined), []);
});

test('a statement timeout is a number and a unit', () => {
	assert.equal(checkTimeout('10s'), '10s');
	assert.equal(checkTimeout(undefined), null);
	assert.throws(() => checkTimeout("10s'; drop role x"), UsageError);
});

test('create grants CONNECT, schema usage, each privilege once, the sequences behind inserts, and the timeout', () => {
	const sql = createStatements('android_api', 'abc123', 'SCRAM-SHA-256$v', { select: ['a', 'b'], insert: ['b'], update: ['b'], delete: [] }, '10s');
	assert.equal(sql[0], `create role "android_api" login password 'SCRAM-SHA-256$v'`);
	assert.ok(sql.includes('grant connect on database "abc123" to "android_api"'));
	assert.ok(sql.includes('grant usage on schema "public" to "android_api"'));
	assert.ok(sql.includes('grant select on table "public"."a", "public"."b" to "android_api"'));
	assert.ok(sql.includes('grant insert on table "public"."b" to "android_api"'));
	assert.ok(!sql.some((s) => s.startsWith('grant delete')));
	assert.equal(sql.filter((s) => s.startsWith('do $snoutdata$')).length, 1);
	assert.equal(sql[sql.length - 1], `alter role "android_api" set statement_timeout = '10s'`);
});

/** A database that answers each statement from `answers` (by prefix) and records what it was sent. */
function fakeHost(answers: Record<string, string[][]> = {}): { host: SqlHost; sent: string[] } {
	const sent: string[] = [];
	const host: SqlHost = {
		connection: async () => ({ host: 'abc123.db.example', port: 5432, database: 'abc123', user: 'abc123_owner', password: 'p', ssl: true, state: 'ready', wakesInstantly: true }) as never,
		open: async (_target: PgTarget) => ({
			query: async (sql: string): Promise<PgResult> => {
				sent.push(sql);
				const key = Object.keys(answers).find((k) => sql.includes(k));
				return { rows: key ? answers[key]! : [], command: null };
			},
			close: () => undefined
		})
	};
	return { host, sent };
}

function quiet<T>(body: () => Promise<T>): Promise<T> {
	const realOut = process.stdout.write;
	process.stdout.write = (() => true) as typeof process.stdout.write;
	return body().finally(() => {
		process.stdout.write = realOut;
	});
}

test('create runs in one transaction and sends no password in any statement', async () => {
	const { host, sent } = fakeHost();
	await quiet(() => logins('abc123', 'create', 'svc', { grants: { select: ['t'], insert: [], update: [], delete: [] }, host }));
	assert.equal(sent[0], 'begin');
	assert.equal(sent[sent.length - 1], 'commit');
	assert.match(sent[1]!, /password 'SCRAM-SHA-256\$4096:/);
});

test('create with no table is refused before connecting', async () => {
	const { host, sent } = fakeHost();
	await assert.rejects(logins('abc123', 'create', 'svc', { host }), UsageError);
	assert.equal(sent.length, 0);
});

test("rotate and revoke refuse a login the owner did not make", async () => {
	const { host, sent } = fakeHost({ 'm.admin_option': [['f']] });
	await assert.rejects(logins('abc123', 'rotate', 'svc', { host }), CliFailure);
	await assert.rejects(logins('abc123', 'revoke', 'svc', { host, yes: true }), CliFailure);
	assert.ok(!sent.some((s) => s.startsWith('alter role') || s.startsWith('drop')));
});

test('revoke takes the login over, drops what it holds, then the role', async () => {
	const { host, sent } = fakeHost({ 'm.admin_option': [['t']] });
	await quiet(() => logins('abc123', 'revoke', 'svc', { host, yes: true }));
	assert.deepEqual(sent.slice(-5), ['begin', 'grant "svc" to current_user with inherit true', 'drop owned by "svc"', 'drop role "svc"', 'commit']);
});

test('revoke asks first, and a no changes nothing', async () => {
	const { host, sent } = fakeHost({ 'm.admin_option': [['t']] });
	await assert.rejects(logins('abc123', 'revoke', 'svc', { host, ask: async () => false }), CliFailure);
	assert.equal(sent.length, 0);
});
