/**
 * `snoutdata db logins`: a database login for a service, with only the grants it needs
 * (Solar Panda feedback 17.2, 2026-12-04).
 *
 * `db access grant` is for people signing in with OAuth, `tokens` are platform credentials and
 * `db token` lasts an hour. A backend (a Lambda, a sync task) needs a long-lived login that can
 * touch its own tables and nothing else, which a customer wrote by hand in SQL. This is that SQL,
 * run as the project's owner over the CLI's own client (`sql.ts`'s path):
 *
 *  - the password is made HERE and only its SCRAM-SHA-256 verifier is sent, so it is in no
 *    statement text, server log or `pg_stat_statements`; it is printed once;
 *  - `CONNECT` on the database comes with it (17.3: `PUBLIC` has none on a project database);
 *  - USAGE on each schema named, the table privileges asked for, and USAGE on the sequences
 *    behind a table it may insert into (a `serial` column's default needs it);
 *  - an optional `statement_timeout` set on the role.
 *
 * A login listed, rotated or removed here is one the connected role administers (it made it):
 * never the owner, a platform role, or somebody else's.
 */

import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { UsageError } from '../args.js';
import { CliFailure } from '../failure.js';
import { canAsk } from '../interactive.js';
import { bold, dim, emit, say, table } from '../output.js';
import { createInterface } from 'node:readline/promises';
import { onDatabase, type SqlHost } from './sql.js';

/** The verifier Postgres stores for `password`, in its own text form (RFC 5802 / 7677, 4096 rounds). */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
	const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
	const clientKey = createHmac('sha256', salted).update('Client Key').digest();
	const storedKey = createHash('sha256').update(clientKey).digest();
	const serverKey = createHmac('sha256', salted).update('Server Key').digest();
	return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** A password with nothing a URL or a shell needs escaped: 32 random bytes, base64url. */
export function newPassword(): string {
	return randomBytes(32).toString('base64url');
}

const NAME = /^[a-z][a-z0-9_]{1,62}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;

/** A login's name: lower case, and never one of ours. */
export function checkLoginName(name: string | undefined, ref: string): string {
	if (!name || !NAME.test(name)) {
		throw new UsageError('a login name is 2 to 63 lower-case letters, digits and underscores, starting with a letter: snoutdata db logins create orders_api');
	}
	if (name.startsWith('snout') || name.startsWith('pg_') || name.startsWith(ref) || ['anon', 'authenticated', 'service_role', 'postgres', 'public'].includes(name)) {
		throw new UsageError(`${name} is a name the platform uses; pick another`);
	}
	return name;
}

function quoteIdent(part: string): string {
	return `"${part.replace(/"/g, '""')}"`;
}

/** `orders` or `sales.orders`, quoted; `public` when no schema is given. */
export function qualifiedTable(text: string): { schema: string; table: string; sql: string } {
	const parts = text.trim().split('.');
	if (parts.length > 2 || parts.some((p) => !IDENT.test(p))) {
		throw new UsageError(`${text} is not a table name (table or schema.table, letters, digits and underscores)`);
	}
	const [schema, name] = parts.length === 2 ? [parts[0]!, parts[1]!] : ['public', parts[0]!];
	return { schema, table: name, sql: `${quoteIdent(schema)}.${quoteIdent(name)}` };
}

export interface LoginGrants {
	select: string[];
	insert: string[];
	update: string[];
	delete: string[];
}

/** `a,b` → ['a', 'b']; nothing → []. */
export function tableList(value: string | undefined): string[] {
	return (value ?? '').split(',').map((t) => t.trim()).filter(Boolean);
}

/** A Postgres interval for statement_timeout: `10s`, `500ms`, `2min`, or a number of milliseconds. */
export function checkTimeout(value: string | undefined): string | null {
	if (value === undefined) {
		return null;
	}
	if (!/^\d+\s*(ms|s|min|h)?$/.test(value.trim())) {
		throw new UsageError('--statement-timeout is a number with ms, s, min or h: --statement-timeout 10s');
	}
	return value.trim();
}

/** The statements `create` runs, in one transaction. The verifier, never the password. */
export function createStatements(name: string, database: string, verifier: string, grants: LoginGrants, timeout: string | null): string[] {
	const role = quoteIdent(name);
	const statements = [
		`create role ${role} login password '${verifier}'`,
		`comment on role ${role} is 'snoutdata db logins'`,
		`grant connect on database ${quoteIdent(database)} to ${role}`
	];
	const all = [...grants.select, ...grants.insert, ...grants.update, ...grants.delete].map(qualifiedTable);
	for (const schema of [...new Set(all.map((t) => t.schema))]) {
		statements.push(`grant usage on schema ${quoteIdent(schema)} to ${role}`);
	}
	for (const privilege of ['select', 'insert', 'update', 'delete'] as const) {
		const tables = [...new Set(grants[privilege].map((t) => qualifiedTable(t).sql))];
		if (tables.length > 0) {
			statements.push(`grant ${privilege} on table ${tables.join(', ')} to ${role}`);
		}
	}
	for (const t of [...new Set(grants.insert.map((x) => qualifiedTable(x).sql))]) {
		// The sequence behind a serial column: an insert calls nextval() as the login.
		statements.push(
			`do $snoutdata$ declare s record; begin for s in select d.objid::regclass as seq from pg_catalog.pg_depend d join pg_catalog.pg_class c on c.oid = d.objid and c.relkind = 'S' where d.refobjid = '${t.replace(/'/g, "''")}'::regclass and d.deptype in ('a', 'i') loop execute pg_catalog.format('grant usage on sequence %s to %I', s.seq, '${name}'); end loop; end $snoutdata$`
		);
	}
	if (timeout) {
		statements.push(`alter role ${role} set statement_timeout = '${timeout}'`);
	}
	return statements;
}

/** The logins the connected role administers, with their grants and settings. */
export const LIST_SQL = `
select r.rolname as name,
	coalesce((
		select pg_catalog.string_agg(g.table_schema || '.' || g.table_name || ' ' || g.privileges, '; ' order by g.table_schema, g.table_name)
		from (
			select table_schema, table_name, pg_catalog.string_agg(lower(privilege_type), ',' order by privilege_type) as privileges
			from information_schema.role_table_grants where grantee = r.rolname group by 1, 2
		) g
	), '') as grants,
	coalesce(pg_catalog.array_to_string(r.rolconfig, ' '), '') as settings,
	coalesce(pg_catalog.shobj_description(r.oid, 'pg_authid'), '') as note
from pg_catalog.pg_roles r
where r.rolcanlogin
	and exists (select from pg_catalog.pg_auth_members m where m.roleid = r.oid and m.member = (select oid from pg_catalog.pg_roles where rolname = current_user) and m.admin_option)
order by r.rolname
`;

function administers(name: string): string {
	return `select exists (select from pg_catalog.pg_roles r join pg_catalog.pg_auth_members m on m.roleid = r.oid where r.rolname = '${name}' and r.rolcanlogin and m.member = (select oid from pg_catalog.pg_roles where rolname = current_user) and m.admin_option) as ok`;
}

function urlFor(details: { host: string; port: number; database: string }, name: string, password: string): string {
	return `postgresql://${name}:${password}@${details.host}:${details.port}/${details.database}?sslmode=require`;
}

async function confirm(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
		return answer === 'y' || answer === 'yes';
	} finally {
		rl.close();
	}
}

async function inTransaction(session: { query(sql: string): Promise<unknown> }, statements: string[]): Promise<void> {
	await session.query('begin');
	try {
		for (const statement of statements) {
			await session.query(statement);
		}
		await session.query('commit');
	} catch (error) {
		await session.query('rollback').catch(() => undefined);
		throw error;
	}
}

export interface LoginsOptions {
	grants?: LoginGrants;
	timeout?: string | null;
	yes?: boolean;
	ask?: (question: string) => Promise<boolean>;
	host?: SqlHost;
}

export async function logins(ref: string, action: string | undefined, name: string | undefined, options: LoginsOptions = {}): Promise<void> {
	switch (action ?? 'list') {
		case 'list': {
			const rows = await onDatabase(
				ref,
				async (session) => (await session.query(LIST_SQL)).rows.map(([n, g, s, note]) => ({ name: n ?? '', grants: g ?? '', settings: s ?? '', note: note ?? '' })),
				options.host
			);
			emit({ ref, logins: rows }, () => {
				if (rows.length === 0) {
					say(`No logins made by ${ref}'s owner. Make one: snoutdata db logins create NAME --select TABLE`);
					return;
				}
				process.stdout.write(`${table([['LOGIN', 'GRANTS', 'SETTINGS'], ...rows.map((r) => [r.name, r.grants || dim('none'), r.settings])])}\n`);
			});
			return;
		}
		case 'create': {
			const login = checkLoginName(name, ref);
			const grants = options.grants ?? { select: [], insert: [], update: [], delete: [] };
			if ([...grants.select, ...grants.insert, ...grants.update, ...grants.delete].length === 0) {
				throw new UsageError('say which tables it may use: --select a,b --insert c --update c --delete d');
			}
			const password = newPassword();
			const result = await onDatabase(ref, async (session, details) => {
				await inTransaction(session, createStatements(login, details.database, scramVerifier(password), grants, options.timeout ?? null));
				return { url: urlFor(details, login, password) };
			}, options.host);
			emit({ ref, login, password, url: result.url, grants, statementTimeout: options.timeout ?? null }, () => {
				say(`Made ${bold(login)} on ${ref}. Its password is shown once, here; store it now:`);
				say(`  ${result.url}`);
			});
			return;
		}
		case 'rotate': {
			const login = checkLoginName(name, ref);
			const password = newPassword();
			const url = await onDatabase(ref, async (session, details) => {
				if ((await session.query(administers(login))).rows[0]?.[0] !== 't') {
					throw new CliFailure('not-found', `${ref} has no login ${login} that its owner made.`);
				}
				await session.query(`alter role ${quoteIdent(login)} password '${scramVerifier(password)}'`);
				return urlFor(details, login, password);
			}, options.host);
			emit({ ref, login, password, url }, () => {
				say(`New password for ${bold(login)}; the old one no longer signs in. Shown once:`);
				say(`  ${url}`);
			});
			return;
		}
		case 'revoke':
		case 'remove': {
			const login = checkLoginName(name, ref);
			if (!options.yes) {
				if (!options.ask && !canAsk()) {
					throw new UsageError(`removing ${login} needs --yes when nobody is there to ask`);
				}
				if (!(await (options.ask ?? confirm)(`Remove the login ${login} from ${ref}? Anything signing in as it stops.`))) {
					throw new CliFailure('failed', `${login} stays. Nothing was changed.`);
				}
			}
			await onDatabase(ref, async (session) => {
				if ((await session.query(administers(login))).rows[0]?.[0] !== 't') {
					throw new CliFailure('not-found', `${ref} has no login ${login} that its owner made.`);
				}
				// DROP OWNED revokes its grants here and its CONNECT on the database. It needs the
				// login's privileges, which its maker holds only as ADMIN (Postgres 16+), so the maker
				// takes them first; the membership goes with the role.
				await inTransaction(session, [
					`grant ${quoteIdent(login)} to current_user with inherit true`,
					`drop owned by ${quoteIdent(login)}`,
					`drop role ${quoteIdent(login)}`
				]);
			}, options.host);
			emit({ ref, login, removed: true }, () => say(`Removed ${login} from ${ref}.`));
			return;
		}
		default:
			throw new UsageError(`unknown command: db logins ${action}. db logins [list|create|rotate|revoke] NAME`);
	}
}
