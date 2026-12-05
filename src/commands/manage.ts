/**
 * The rest of a project's controls, from a terminal: what `projects show`, `products`,
 * `domains` and `db restore --at` do. The same controls the desktop app's project tab and the
 * dashboard have, because the CLI is how somebody without the
 * app does everything the app does.
 *
 * Each export is split the way `functions.ts` splits its: a `get…`/`set…` that RETURNS the answer,
 * which `snoutdata mcp` serves (stdout is the JSON-RPC wire there, so nothing may print), and a
 * command that prints it.
 */

import * as api from '../api.js';
import { UsageError } from '../args.js';
import { CliFailure, fail } from '../failure.js';
import { canAsk } from '../interactive.js';
import { createInterface } from 'node:readline/promises';
import { bold, dim, emit, isJsonMode, say, table } from '../output.js';
import { restoreReason } from '../mcp.js';

export type Product = 'auth' | 'storage' | 'data-api' | 'push' | 'realtime';

export const PRODUCTS: readonly Product[] = ['auth', 'storage', 'data-api', 'push', 'realtime'];

export interface Products {
	ref: string;
	auth: { enabled: boolean; google: boolean; saml: boolean } | { error: string };
	storage: { enabled: boolean; pending: boolean; bytes: number | null; files: number | null } | { error: string };
	dataApi: { enabled: boolean; allowedOnPlan: boolean } | { error: string };
	push: { enabled: boolean; scheduling: boolean } | { error: string };
	/** What the plan gives when it is on: signals and the roster on every plan, table changes on paid plans. */
	realtime: { enabled: boolean; broadcast: true; presence: true; tableChanges: string } | { error: string };
}

function reason(error: unknown): { error: string } {
	return { error: error instanceof Error ? error.message : String(error) };
}

/** All five, each allowed to fail on its own: one refusing must not hide the others. */
export async function getProducts(ref: string): Promise<Products> {
	const [auth, storage, dataApi, push, realtime] = await Promise.all([
		api.call<{ enabled?: boolean; google?: { enabled?: boolean }; saml?: { enabled?: boolean } }>('cloud-project-auth', { ref, action: 'status' })
			.then((a) => ({ enabled: a.enabled === true, google: a.google?.enabled === true, saml: a.saml?.enabled === true }), reason),
		api.call<{ storage?: { enabled: boolean; pending: boolean; bytes: number | null; files: number | null } }>('cloud-project-storage', { ref })
			.then((a) => ({ enabled: a.storage?.enabled === true, pending: a.storage?.pending === true, bytes: a.storage?.bytes ?? null, files: a.storage?.files ?? null }), reason),
		api.call<{ dataApi?: { enabled: boolean; allowed: boolean } }>('cloud-project-data-api', { ref })
			.then((a) => ({ enabled: a.dataApi?.enabled === true, allowedOnPlan: a.dataApi?.allowed === true }), reason),
		api.call<{ push?: { enabled: boolean; scheduling: boolean } }>('cloud-project-push', { ref })
			.then((a) => ({ enabled: a.push?.enabled === true, scheduling: a.push?.scheduling === true }), reason),
		api.call<{ realtime?: { enabled: boolean } }>('cloud-project-realtime-switch', { ref })
			.then((a) => ({ enabled: a.realtime?.enabled === true, ...REALTIME_PLAN }), reason),
	]);
	return { ref, auth, storage, dataApi, push, realtime };
}

const REALTIME_PLAN = { broadcast: true, presence: true, tableChanges: 'every paid plan (Plus, Pro and Business)' } as const;

export function parseProduct(word: string | undefined): Product {
	const product = (word ?? '').toLowerCase().replace('_', '-').replace(/^dataapi$/, 'data-api');
	if (!(PRODUCTS as readonly string[]).includes(product)) {
		throw new UsageError(`say which product: ${PRODUCTS.join(', ')}`);
	}
	return product as Product;
}

/** One relation the data API would open with nothing to limit its rows (feedback 17.1). */
export interface OpenTable {
	schema: string;
	name: string;
	kind: string;
	roles: string[];
}

const KIND: Record<string, string> = { r: 'table', p: 'partitioned table', v: 'view', m: 'materialized view', f: 'foreign table' };

/** The server's 409 `open-tables` (or 503 `open-tables-unchecked`), read off an ApiError; null for anything else. */
export function openTablesRefusal(error: unknown): { code: 'open-tables' | 'open-tables-unchecked'; message: string; tables: OpenTable[] } | null {
	if (!(error instanceof api.ApiError)) {
		return null;
	}
	if (error.serverCode !== 'open-tables' && error.serverCode !== 'open-tables-unchecked') {
		return null;
	}
	const body = error.body as { tables?: unknown } | undefined;
	const tables = Array.isArray(body?.tables) ? (body.tables as OpenTable[]) : [];
	return { code: error.serverCode, message: error.message, tables };
}

/** The list as a table, for stderr before the question. */
export function openTablesListing(tables: OpenTable[]): string {
	return table([
		['TABLE', 'KIND', 'REACHABLE BY'],
		...tables.map((t) => [`${t.schema}.${t.name}`, KIND[t.kind] ?? t.kind, t.roles.join(', ')]),
	]);
}

async function confirmYesNo(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
		return answer === 'y' || answer === 'yes';
	} finally {
		rl.close();
	}
}

/** Turn one on or off. It is a DESIRE: the host starts it within about a minute. `confirmOpenTables`
 *  switches the data API on even when tables would be open (the server lists them otherwise). */
export async function setProduct(
	ref: string,
	product: Product,
	enabled: boolean,
	options: { confirmOpenTables?: boolean } = {}
): Promise<{ ref: string; product: Product; enabled: boolean; note: string }> {
	if (product === 'auth') {
		const answer = await api.call<{ note?: string }>('cloud-project-auth', { ref, action: enabled ? 'enable' : 'disable' });
		return { ref, product, enabled, note: answer.note ?? (enabled ? 'Auth starts within a minute.' : 'Auth stops. Your users stay in the auth schema.') };
	}
	if (product === 'push') {
		await api.call('cloud-project-push', { ref, enable: enabled });
		return {
			ref,
			product,
			enabled,
			note: enabled
				? 'Push starts within a minute. It runs beside the database, so the database restarts once. Set keys with: snoutdata push credentials'
				: 'Push is off. Devices, the log and the keys stay in the push schema.'
		};
	}
	if (product === 'realtime') {
		await api.call('cloud-project-realtime-switch', { ref, enable: enabled });
		return {
			ref,
			product,
			enabled,
			note: enabled ? 'Realtime starts within a minute, when the host picks up the change.' : 'Realtime is off. Your publication and tables stay as they are.'
		};
	}
	await api.call(
		product === 'storage' ? 'cloud-project-storage' : 'cloud-project-data-api',
		product === 'data-api' && enabled && options.confirmOpenTables === true ? { ref, enable: enabled, confirmOpenTables: true } : { ref, enable: enabled }
	);
	return { ref, product, enabled, note: enabled ? `${product} starts within a minute, when the host picks up the change.` : `${product} is off.` };
}

export async function productsCommand(ref: string): Promise<void> {
	const answer = await getProducts(ref);
	emit(answer, () => {
		const line = (label: string, value: unknown, extra = ''): string[] => [
			label,
			value && typeof value === 'object' && 'error' in value ? `could not read: ${(value as { error: string }).error}` : (value as { enabled: boolean }).enabled ? bold('on') : 'off',
			extra,
		];
		const storage = answer.storage;
		const dataApi = answer.dataApi;
		process.stdout.write(`${table([
			['PRODUCT', 'STATE', ''],
			line('auth', answer.auth),
			line('storage', storage, 'pending' in storage && storage.pending ? 'waiting for the host' : ''),
			line('data-api', dataApi, 'allowedOnPlan' in dataApi && !dataApi.allowedOnPlan ? 'not on this plan' : ''),
			line('push', answer.push, 'scheduling' in answer.push && answer.push.enabled && !answer.push.scheduling ? 'scheduled sends on paid plans' : ''),
			line('realtime', answer.realtime, 'signals, roster; table changes on Plus, Pro and Business'),
		])}\n`);
		// The hint names a product that is actually OFF, or nothing: it used to say "enable
		// storage" on a project where all of them were already on.
		const isOff = (value: unknown): boolean =>
			Boolean(value && typeof value === 'object' && 'enabled' in value && !(value as { enabled: boolean }).enabled);
		const off = PRODUCTS.find((name) =>
			isOff(name === 'data-api' ? dataApi : answer[name])
		);
		if (off) {
			say(dim(`  snoutdata products enable ${off} --ref ${ref}`));
		}
	});
}

export async function setProductCommand(
	ref: string,
	product: Product,
	enabled: boolean,
	options: { yes?: boolean; ask?: (question: string) => Promise<boolean> } = {}
): Promise<void> {
	let result: Awaited<ReturnType<typeof setProduct>>;
	try {
		result = await setProduct(ref, product, enabled, { confirmOpenTables: product === 'data-api' && enabled && options.yes === true });
	} catch (error) {
		const refusal = product === 'data-api' && enabled ? openTablesRefusal(error) : null;
		if (!refusal) {
			throw error;
		}
		// 17.1: the server named what the data API would open. A person sees the list and is
		// asked; a script without --yes stops here with the same list in its JSON.
		if (!options.ask && !canAsk()) {
			throw new CliFailure('conflict', `${refusal.message}\nRun it again with --yes to turn it on anyway.`, { ref, code: refusal.code, tables: refusal.tables });
		}
		process.stderr.write(`${refusal.message}\n`);
		if (refusal.tables.length > 0) {
			process.stderr.write(`${openTablesListing(refusal.tables)}\n`);
		}
		const ask = options.ask ?? confirmYesNo;
		if (!(await ask('Turn on the data API anyway?'))) {
			throw new CliFailure('failed', 'The data API stays off. Nothing was changed.', { ref, code: refusal.code, tables: refusal.tables });
		}
		result = await setProduct(ref, product, enabled, { confirmOpenTables: true });
	}
	emit(result, () => say(result.note));
}

// --- domains --------------------------------------------------------------------------------

export interface DnsRecord { type: string; name: string; value: string }

export interface Domain {
	hostname: string;
	verified: boolean;
	verificationError: string | null;
	record: DnsRecord | null;
	certificateRecord: DnsRecord | null;
	certificate: { state: string | null; expiresAt: string | null; error: string | null } | null;
}

export async function listDomains(ref: string): Promise<{ ref: string; domains: Domain[] }> {
	const answer = await api.call<{ domains?: Domain[] }>('cloud-project-domain', { ref, action: 'list' });
	return { ref, domains: answer.domains ?? [] };
}

export async function domainAction(ref: string, action: 'add' | 'verify' | 'remove', hostname: string): Promise<{ ref: string; domain: Domain | null; next: string | null }> {
	if (!hostname) {
		throw new UsageError(`domains ${action} needs a hostname, e.g. api.example.com`);
	}
	const answer = await api.call<{ domain?: Domain; next?: string }>('cloud-project-domain', { ref, action, hostname });
	return { ref, domain: answer.domain ?? null, next: answer.next ?? null };
}

function printRecords(domain: Domain, ref: string): void {
	const rows: string[][] = [['TYPE', 'NAME', 'VALUE']];
	if (domain.record) {
		rows.push([domain.record.type, domain.record.name, domain.record.value]);
	}
	if (domain.certificateRecord) {
		rows.push([domain.certificateRecord.type, domain.certificateRecord.name, domain.certificateRecord.value]);
	}
	rows.push(['CNAME', domain.hostname, `${ref}.api.snoutdata.com`]);
	process.stdout.write(`${table(rows)}\n`);
}

export async function domainsCommand(ref: string, action: string | undefined, hostname: string | undefined): Promise<void> {
	if (action === undefined || action === 'list') {
		const answer = await listDomains(ref);
		emit(answer, () => {
			if (answer.domains.length === 0) {
				say(`No domains on ${ref}. \`snoutdata domains add api.example.com\`.`);
				return;
			}
			process.stdout.write(`${table([
				['HOSTNAME', 'VERIFIED', 'CERTIFICATE'],
				...answer.domains.map((d) => [d.hostname, d.verified ? 'yes' : bold('no'), d.certificate?.state ?? '']),
			])}\n`);
		});
		return;
	}
	if (action !== 'add' && action !== 'verify' && action !== 'remove') {
		throw new UsageError(`unknown command: domains ${action}`);
	}
	const result = await domainAction(ref, action, hostname ?? '');
	// A verify that did not verify is a command that did not succeed: exit 4 ("not ready yet"),
	// so `snoutdata domains verify X && ...` in a script stops here. Until 0.17.1 it exited 0 with
	// the records printed, and in --json mode said `"verified": false` under an exit code of 0.
	if (action === 'verify' && result.domain && !result.domain.verified) {
		if (!isJsonMode()) {
			printRecords(result.domain, ref);
		}
		fail('not-ready', result.domain.verificationError ?? `${hostname} is not verified yet. Publish the records above, then run this again.`, { ref, domain: result.domain });
	}
	emit(result, () => {
		if (action === 'remove') {
			say(`${hostname} removed.`);
			return;
		}
		if (result.domain) {
			say(result.domain.verified ? `${hostname} is verified.` : (result.domain.verificationError ?? `${hostname} is not verified yet. Publish these records, then \`snoutdata domains verify ${hostname}\`:`));
			if (!result.domain.verified) {
				printRecords(result.domain, ref);
			}
		}
		if (result.next) {
			say(result.next);
		}
	});
}

// --- point-in-time restore -------------------------------------------------------------------

export interface RestoreWindow {
	available: boolean;
	pitrEnabled: boolean;
	tier: string;
	earliest: string | null;
	latest: string | null;
	retentionDays: number | null;
}

export async function restoreWindow(ref: string): Promise<{ ref: string; restore: RestoreWindow }> {
	return api.call('cloud-project-restore', { ref }, 'GET');
}

/** Into a NEW project beside this one, never over it: a wrong guess then costs nothing. */
export async function restoreTo(ref: string, at: string, name?: string): Promise<{ project: api.Project; from: string; targetAt: string }> {
	if (Number.isNaN(Date.parse(at))) {
		throw new UsageError(`--at needs a moment, e.g. 2026-09-20T14:30:00Z (got "${at}")`);
	}
	return api.call('cloud-project-restore', { ref, at: new Date(at).toISOString(), ...(name ? { name } : {}) });
}

export async function restoreWindowCommand(ref: string): Promise<void> {
	const answer = await restoreWindow(ref);
	emit(answer, () => {
		const w = answer.restore;
		const reason = restoreReason(ref, w);
		if (reason) {
			say(reason);
			return;
		}
		say(`${ref} can be restored to any moment from ${w.earliest} to ${w.latest}.`);
		say(dim(`  snoutdata db restore --at ${w.latest} --ref ${ref}`));
	});
}

export async function restoreToCommand(ref: string, at: string, name?: string): Promise<void> {
	const result = await restoreTo(ref, at, name);
	emit(result, () => {
		say(`Restoring ${ref} as it was at ${result.targetAt} into a new project, ${bold(result.project.name)} (${result.project.ref}).`);
		say(dim(`  snoutdata projects list    to see when it is ready`));
	});
}

// --- one project, whole -----------------------------------------------------------------------

export async function getProject(ref: string): Promise<Record<string, unknown>> {
	const { projects } = await api.listProjects();
	const project = projects.find((p) => p.ref === ref);
	if (!project) {
		throw new UsageError(`no project ${ref} on this account. \`snoutdata projects list\`.`);
	}
	const [products, functions, secrets, domains] = await Promise.all([
		getProducts(ref),
		api.call<{ functions?: { name: string }[] }>('cloud-project-functions', { ref }).then((a) => (a.functions ?? []).map((f) => f.name), reason),
		api.call<{ secrets?: { name: string }[] }>('cloud-project-secrets', { ref }).then((a) => (a.secrets ?? []).map((s) => s.name), reason),
		listDomains(ref).then((a) => a.domains.map((d) => ({ hostname: d.hostname, verified: d.verified })), reason),
	]);
	return { ...project, products, functions, secretNames: secrets, domains };
}

export async function showCommand(ref: string): Promise<void> {
	const answer = await getProject(ref);
	emit(answer, () => {
		const p = answer as unknown as api.Project & { products: Products; functions: string[] | { error: string }; secretNames: string[] | { error: string }; domains: { hostname: string }[] | { error: string } };
		const on = (v: unknown): string => (v && typeof v === 'object' && 'enabled' in v ? ((v as { enabled: boolean }).enabled ? 'on' : 'off') : '?');
		const list = (v: unknown): string => (Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'string' ? x : (x as { hostname: string }).hostname)).join(', ') : 'none') : 'could not read');
		process.stdout.write(`${table([
			['name', p.name],
			['ref', p.ref],
			['state', p.serverSilent ? `${p.state} (its server is not answering)` : p.state],
			['region', p.region],
			// Optional: a control plane older than 2026-10-05 does not send it, and a row that
			// said "unknown" would be a guess dressed as an answer.
			...(typeof p.postgresVersion === 'number' ? [['postgres', String(p.postgresVersion)]] : []),
			['auth / storage / data-api / push / realtime', `${on(p.products.auth)} / ${on(p.products.storage)} / ${on(p.products.dataApi)} / ${on(p.products.push)} / ${on(p.products.realtime)}`],
			['functions', list(p.functions)],
			['secrets', list(p.secretNames)],
			['domains', list(p.domains)],
		])}\n`);
	});
}

// --- alert destinations (360) ------------------------------------------------------------------

export interface AlertHook {
	id: string;
	kind: 'webhook' | 'slack';
	url: string;
	createdAt: string;
	lastSentAt: string | null;
	lastStatus: number | null;
	lastError: string | null;
}

interface AlertHooksAnswer {
	hooks: AlertHook[];
	added?: string;
	secret?: string;
	sent?: { status: number | null; error: string | null };
}

/**
 * `snoutdata alerts hooks [list] | add URL [--slack] | remove ID | test ID`: where a project's
 * alerts go besides the owner's email. A webhook's signing secret is printed once, when it is added.
 */
export async function alertHooksCommand(ref: string, action: string | undefined, value: string | undefined, slack: boolean): Promise<void> {
	let body: Record<string, unknown> = { ref };
	if (action === 'add') {
		if (!value) {
			throw new UsageError('alerts hooks add needs a URL: an https:// webhook, or a Slack incoming webhook with --slack');
		}
		body = { ref, add: { kind: slack || value.startsWith('https://hooks.slack.com/') ? 'slack' : 'webhook', url: value } };
	} else if (action === 'remove' || action === 'test') {
		if (!value) {
			throw new UsageError(`alerts hooks ${action} needs the destination's id, as alerts hooks lists it`);
		}
		body = { ref, [action]: value };
	} else if (action !== undefined && action !== 'list') {
		throw new UsageError(`unknown command: alerts hooks ${action}. alerts hooks [list], add <url> [--slack], remove <id> or test <id>`);
	}
	const answer = await api.call<AlertHooksAnswer>('cloud-project-alert-hooks', body);
	emit(answer, () => {
		if (answer.secret) {
			say(`Added. Its signing secret, shown only now: ${bold(answer.secret)}`);
			say(dim('Each POST carries X-SnoutData-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" under this secret>.'));
		} else if (answer.added) {
			say('Added.');
		}
		if (answer.sent) {
			say(answer.sent.error ? `The test was not delivered: ${answer.sent.error}` : `The test was delivered (${answer.sent.status}).`);
		}
		if (answer.hooks.length === 0) {
			say(`No alert destinations on ${ref}; alerts go to the owner's email. Add one: snoutdata alerts hooks add <url> [--slack]`);
			return;
		}
		process.stdout.write(`${table([
			['ID', 'KIND', 'URL', 'LAST SENT'],
			...answer.hooks.map((h) => [
				h.id,
				h.kind,
				h.url,
				h.lastSentAt ? `${h.lastSentAt.slice(0, 16).replace('T', ' ')} UTC ${h.lastError ? bold(h.lastError) : 'ok'}` : 'never'
			])
		])}\n`);
	});
}
