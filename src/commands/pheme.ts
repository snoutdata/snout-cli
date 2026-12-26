/**
 * `snoutdata pheme …`: change streams (snout-pheme, 507). A project's row changes delivered to a webhook,
 * an SQS queue or RabbitMQ, and an outside MySQL database streamed into the project.
 *
 *   snoutdata pheme [status]                                on or off, each stream and connector, how far behind
 *   snoutdata pheme enable public.orders,public.items [--retention 7]
 *   snoutdata pheme disable                                 delivery stops; connectors are kept
 *   snoutdata pheme tables public.orders,public.items       the project stream's tables
 *   snoutdata pheme retention 14                            days changes are kept, 1 to 30
 *   snoutdata pheme connector add webhook|sqs|rabbitmq|mysql|cluster --settings JSON [--stdin] [delivery]
 *   snoutdata pheme connector update <id> [--settings JSON] [--stdin] [delivery]
 *   snoutdata pheme connector remove <id>
 *   snoutdata pheme connector copy-again <id>               a new first copy, after a gap
 *   snoutdata pheme connector pause <id>                    delivery to it stops, its changes are kept (515)
 *   snoutdata pheme connector resume <id> [--copy-again]    on from where it stopped, or with a new copy
 *   snoutdata pheme trust-policy                            the trust policy an SQS role needs, as JSON (522)
 *
 * Delivery: --max-batch N, --max-wait-ms N, --set-aside-after N|never, --rows full|keys, --copy-mode initial|none.
 * A connector's secret (passwords, a webhook's Authorization header) is a JSON object on stdin with --stdin,
 * never on argv, as `secrets set --stdin`. All go through `cloud-project-pheme`, which decides (reading
 * needs Infrastructure read, the rest Full access or the owner) and refuses in words. A webhook's signing
 * secret alone is on stdout, once, so it can be piped into a secret store; the rest a person reads is on stderr.
 */

import { ApiError, call } from '../api.js';
import { UsageError } from '../args.js';
import { fail } from '../failure.js';
import { dim, emit, say, table, warn } from '../output.js';
import { readStdin } from './secrets.js';
import { alertSpan, utcMinute } from './shards.js';

export type PhemeKind = 'webhook' | 'sqs' | 'rabbitmq' | 'mysql' | 'cluster';

const KINDS: readonly PhemeKind[] = ['webhook', 'sqs', 'rabbitmq', 'mysql', 'cluster'];

/** Where each kind sends to or reads from, by its settings. */
const TARGET: Record<PhemeKind, string> = { webhook: 'url', sqs: 'queue_url', rabbitmq: 'url_public', mysql: 'host', cluster: 'target_url_public' };

/** Secret parts of a connector: refused in --settings, so they never reach argv or the shell history. */
const SECRET_KEYS = ['password', 'username', 'signing_secret', 'headers', 'uri', 'secret'];

/** Kinds that cannot be added without a user and password. */
const NEEDS_SECRET: readonly PhemeKind[] = ['rabbitmq', 'mysql', 'cluster'];

const CONNECTOR_ID = /^c_[a-z0-9]{8}$/;

/** The dashboard's words, so both say the same (its pheme.json). */
const SQS_UNAVAILABLE = 'Amazon SQS is not available yet. Choose another kind for now.';
const NEW_COPY = 'Every row of its tables is sent again, then new changes. Your destination may receive rows it already has.';

export interface PhemeStatus {
	state: string | null;
	detail: string | null;
	delayMs: number | null;
	setAside: number | null;
	attempts: number | null;
	since: string | null;
	/** No stored change waits for it: nothing of it can expire. */
	nothingWaits?: boolean;
}

export interface PhemeConnector {
	id: string;
	kind: PhemeKind;
	role: 'source' | 'destination';
	settings: Record<string, unknown>;
	hasSecret: boolean;
	/** Its secret could not be read, so it is left out of its pod and not running. */
	secretUnreadable?: boolean;
	keysOnly: boolean;
	maxBatch: number;
	maxWaitMs: number;
	setAsideAfter: number | null;
	tables: string[] | null;
	copy: 'initial' | 'none';
	status: PhemeStatus | null;
	/** 515: since when it is paused, and until when it resumes without a new copy (null: not known). */
	pausedAt?: string | null;
	resumeBy?: string | null;
	/** Streams were turned off and on since it was paused: resuming it needs a new copy. */
	pauseRestarted?: boolean;
}

export interface PhemePipeline {
	id: string;
	source: 'project' | 'connector';
	tables: string[] | null;
	connectors: PhemeConnector[];
	nodes: { node: string; state: string | null; delayMs: number | null; retainedBytes: number | null }[];
}

export interface Pheme {
	ref: string;
	open: boolean;
	enabled: boolean;
	refusal: string | null;
	/** While on: why its streams are paused (no longer paid, or off its own servers). */
	suspended?: string | null;
	retentionDays: number;
	pipelines: PhemePipeline[];
	disk: { usedBytes: number | null; budgetBytes: number | null } | null;
	maxSlots: number;
	/** 522: the role customers trust in their SQS roles; null or absent until there is one. */
	sqsPrincipal?: string | null;
	delivery: string;
}

export interface PhemeFlags {
	retention?: string | undefined;
	settings?: string | undefined;
	stdin?: boolean;
	pipeline?: string | undefined;
	maxBatch?: string | undefined;
	maxWaitMs?: string | undefined;
	setAsideAfter?: string | undefined;
	rows?: string | undefined;
	copyMode?: string | undefined;
	copyAgain?: boolean;
}

export type PhemeAsk = { action: string } & Record<string, unknown>;

/** Row by row, what it costs and where to change it (P11), as this CLI says it. */
export const DELIVERY_NOTE =
	'Each connector delivers row by row by default (one change a call), so a destination sees changes in order and as soon as they happen. That is the slowest way for a busy table. To send more at once: snoutdata pheme connector update <id> --max-batch 100 --max-wait-ms 500';

function whole(text: string, name: string, low: number, high: number): number {
	const n = /^\d+$/.test(text.trim()) ? Number(text) : NaN;
	if (!(n >= low && n <= high)) {
		throw new UsageError(`${name} is a whole number from ${low} to ${high}`);
	}
	return n;
}

/** `a,b c` as table names. */
function tableWords(words: readonly string[], verb: string): string[] {
	const tables = words.flatMap((word) => word.split(',')).map((one) => one.trim()).filter((one) => one !== '');
	if (tables.length === 0) {
		throw new UsageError(`pheme ${verb} needs the tables to stream: snoutdata pheme ${verb} public.orders,public.items`);
	}
	return tables;
}

/** The delivery flags, only those given. */
export function deliveryFrom(flags: PhemeFlags): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (flags.maxBatch !== undefined) {
		out.maxBatch = whole(flags.maxBatch, '--max-batch', 1, 1000);
	}
	if (flags.maxWaitMs !== undefined) {
		out.maxWaitMs = whole(flags.maxWaitMs, '--max-wait-ms', 0, 60000);
	}
	if (flags.setAsideAfter !== undefined) {
		out.setAsideAfter = flags.setAsideAfter === 'never' ? null : whole(flags.setAsideAfter, '--set-aside-after', 1, 1000);
	}
	if (flags.rows !== undefined) {
		if (flags.rows !== 'full' && flags.rows !== 'keys') {
			throw new UsageError('--rows is full (the row, the default) or keys (its table and key only)');
		}
		out.keysOnly = flags.rows === 'keys';
	}
	if (flags.copyMode !== undefined) {
		if (flags.copyMode !== 'initial' && flags.copyMode !== 'none') {
			throw new UsageError('--copy-mode is initial (every row first, the default) or none (changes from now)');
		}
		out.copy = flags.copyMode;
	}
	return out;
}

/** `--settings '{"url":"https://…"}'`, refusing a secret in it. */
export function settingsFrom(text: string | undefined): Record<string, unknown> | undefined {
	if (text === undefined) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new UsageError('--settings is a JSON object, such as \'{"url":"https://example.com/hook"}\'');
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new UsageError('--settings is a JSON object');
	}
	const secret = Object.keys(parsed).find((key) => SECRET_KEYS.includes(key));
	if (secret) {
		throw new UsageError(`${secret} is part of the secret: put it in a JSON object on stdin with --stdin, never on the command line`);
	}
	return parsed as Record<string, unknown>;
}

/** What the words after `pheme` ask for, checked before anything is sent (the secret comes later, from stdin). */
export function parsePheme(words: readonly string[], flags: PhemeFlags): PhemeAsk {
	const [verb = 'status', ...rest] = words;
	const connectorFlags = flags.settings !== undefined || flags.stdin || flags.pipeline !== undefined || Object.keys(deliveryFrom(flags)).length > 0;
	if (verb !== 'connector' && connectorFlags) {
		throw new UsageError('--settings, --stdin, --pipeline and the delivery flags are for pheme connector add|update');
	}
	if (flags.retention !== undefined && verb !== 'enable') {
		throw new UsageError('--retention is for pheme enable. Later: snoutdata pheme retention 14');
	}
	if (flags.copyAgain && !(verb === 'connector' && rest[0] === 'resume')) {
		throw new UsageError('--copy-again is for pheme connector resume. For one that is not paused: snoutdata pheme connector copy-again <id>');
	}
	switch (verb) {
		case 'status':
		case 'disable':
		case 'trust-policy':
			if (rest.length > 0) {
				throw new UsageError(`pheme ${verb} takes no argument`);
			}
			return { action: verb };
		case 'enable':
			return {
				action: 'enable',
				tables: tableWords(rest, 'enable'),
				...(flags.retention === undefined ? {} : { retentionDays: whole(flags.retention, '--retention', 1, 30) })
			};
		case 'tables':
			return { action: 'tables', tables: tableWords(rest, 'tables') };
		case 'retention':
			if (rest.length !== 1) {
				throw new UsageError('pheme retention needs a number of days, 1 to 30: snoutdata pheme retention 14');
			}
			return { action: 'retention', retentionDays: whole(rest[0]!, 'retention', 1, 30) };
		case 'connector':
			return parseConnector(rest, flags);
		default:
			throw new UsageError(`unknown command: pheme ${verb}. pheme status|enable|disable|tables|retention|connector|trust-policy`);
	}
}

function parseConnector(words: readonly string[], flags: PhemeFlags): PhemeAsk {
	const [verb, target, ...extra] = words;
	if (extra.length > 0) {
		throw new UsageError(`pheme connector ${verb} takes one ${verb === 'add' ? 'kind' : 'connector id'}`);
	}
	const delivery = deliveryFrom(flags);
	const settings = settingsFrom(flags.settings);
	if (verb !== 'add' && flags.pipeline !== undefined) {
		throw new UsageError('--pipeline is for pheme connector add cluster');
	}
	if (['remove', 'copy-again', 'pause', 'resume'].includes(verb ?? '') && (settings || flags.stdin || Object.keys(delivery).length > 0)) {
		throw new UsageError(`pheme connector ${verb} takes only the connector id`);
	}
	switch (verb) {
		case 'add':
			if (!KINDS.includes(target as PhemeKind)) {
				throw new UsageError(`pheme connector add needs a kind: ${KINDS.join(', ')}`);
			}
			if (NEEDS_SECRET.includes(target as PhemeKind) && !flags.stdin) {
				throw new UsageError(`pheme connector add ${target} needs a user and password: pass --stdin and pipe them in as {"username":"u","password":"p"}`);
			}
			return {
				action: 'connector-add',
				kind: target,
				settings: settings ?? {},
				...(flags.pipeline === undefined ? {} : { pipeline: flags.pipeline }),
				...delivery
			};
		case 'update':
		case 'remove':
		case 'copy-again':
		case 'pause':
		case 'resume':
			if (!target || !CONNECTOR_ID.test(target)) {
				throw new UsageError(`pheme connector ${verb} needs the connector id, as pheme status lists it`);
			}
			if (verb === 'update' && !settings && !flags.stdin && Object.keys(delivery).length === 0) {
				throw new UsageError('pheme connector update needs something to change: --settings, --stdin or a delivery flag');
			}
			return {
				action: `connector-${verb}`,
				id: target,
				...(settings ? { settings } : {}),
				...(verb === 'update' ? delivery : {}),
				...(flags.copyAgain ? { copyAgain: true } : {})
			};
		default:
			throw new UsageError('pheme connector add|update|remove|copy-again|pause|resume');
	}
}

/** The secret on stdin: a JSON object, such as {"username":"u","password":"p"}. */
export function secretFrom(text: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new UsageError('--stdin reads the secret as a JSON object, such as {"username":"u","password":"p"}');
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new UsageError('--stdin reads the secret as a JSON object');
	}
	return parsed as Record<string, unknown>;
}

interface PhemeAnswer {
	pheme: Pheme;
	connector?: string;
	signingSecret?: string;
	appliesIn?: string;
}

async function readPheme(ref: string): Promise<Pheme> {
	return (await call<PhemeAnswer>('cloud-project-pheme', { ref, action: 'status' }, 'POST', { readOnly: true })).pheme;
}

/** The role customers trust, or the refusal while there is none. The server would take an SQS connector without it. */
function sqsPrincipalOf(pheme: Pheme): string {
	return pheme.sqsPrincipal ?? fail('conflict', SQS_UNAVAILABLE);
}

/** What an SQS role's trust policy says: our role may assume it, only with the stream's id as its external id. As the dashboard's form shows it. */
export function trustPolicyFor(pheme: Pheme): Record<string, unknown> {
	const principal = sqsPrincipalOf(pheme);
	const stream = pheme.pipelines.find((one) => one.source === 'project');
	if (!stream) {
		fail('conflict', `The policy names the project's stream, and change streams are off for ${pheme.ref}. ${pheme.refusal ? `${pheme.refusal}.` : 'Turn them on first: snoutdata pheme enable public.orders,public.items'}`);
	}
	return {
		Version: '2012-10-17',
		Statement: [{
			Effect: 'Allow',
			Principal: { AWS: principal },
			Action: 'sts:AssumeRole',
			Condition: { StringEquals: { 'sts:ExternalId': stream.id } }
		}]
	};
}

/** The same JSON with or without --json: it is there to be piped or pasted. */
async function trustPolicy(ref: string): Promise<void> {
	const policy = trustPolicyFor(await readPheme(ref));
	emit(policy, () => {
		process.stdout.write(`${JSON.stringify(policy, null, 2)}\n`);
		say('The trust policy for a role in your AWS account that may send to the queue. Then: snoutdata pheme connector add sqs --settings \'{"queue_url":"…","role_arn":"…"}\'');
	});
}

/** The connector a pause or resume names, as it is now; undefined when the server is to say it has none. */
function pausable(pheme: Pheme, ask: PhemeAsk): PhemeConnector | undefined {
	const found = pheme.pipelines.flatMap((one) => one.connectors).find((one) => one.id === ask.id);
	if (found?.role === 'source') {
		fail('usage', `${found.id} is a source, and only a destination can be paused.`);
	}
	if (found && !found.pausedAt && ask.copyAgain) {
		fail('conflict', `${found.id} is not paused. To send every row once more: snoutdata pheme connector copy-again ${found.id}`);
	}
	return found;
}

/** Sends it. A resume the server refuses for want of a new copy says what that means and how to ask for it. */
async function send(ref: string, ask: PhemeAsk): Promise<PhemeAnswer> {
	try {
		return await call<PhemeAnswer>('cloud-project-pheme', { ref, ...ask });
	} catch (error) {
		if (ask.action === 'connector-resume' && !ask.copyAgain && error instanceof ApiError && error.status === 409) {
			const command = `snoutdata pheme connector resume ${String(ask.id)} --copy-again`;
			fail('conflict', `${error.message} ${NEW_COPY} To do that: ${command}`, { status: error.status, needs: '--copy-again', command });
		}
		throw error;
	}
}

/** What a pause or a resume did, given how the connector was before it. */
function pauseWords(ask: PhemeAsk, before: PhemeConnector | undefined, pheme: Pheme): string {
	const id = String(ask.id);
	const runs = pheme.enabled && !pheme.suspended;
	if (ask.action === 'connector-pause') {
		return before?.pausedAt ? `${id} was already paused.` : `${id} paused.${runs ? ' It stops within a minute.' : ''}`;
	}
	if (!before?.pausedAt) {
		return `${id} is not paused.`;
	}
	if (ask.copyAgain) {
		return `${id} resumed with a new copy. ${NEW_COPY}`;
	}
	return `${id} resumed.${runs ? ' It goes on within a minute.' : ''}`;
}

export async function phemeCommand(ref: string, words: readonly string[], flags: PhemeFlags): Promise<void> {
	const ask = parsePheme(words, flags);
	if (ask.action === 'trust-policy') {
		return trustPolicy(ref);
	}
	if (flags.stdin) {
		ask.secret = secretFrom(await readStdin());
	}
	const pausing = ask.action === 'connector-pause' || ask.action === 'connector-resume';
	const before = pausing ? pausable(await readPheme(ref), ask) : undefined;
	if (ask.action === 'connector-add' && ask.kind === 'sqs') {
		sqsPrincipalOf(await readPheme(ref));
	}
	const { pheme, connector, signingSecret, appliesIn } = await send(ref, ask);
	const extra = { ...(connector === undefined ? {} : { connector }), ...(signingSecret === undefined ? {} : { signingSecret }), ...(appliesIn === undefined ? {} : { appliesIn }) };
	emit({ ...pheme, ...extra }, () => {
		if (signingSecret !== undefined) {
			process.stdout.write(`${signingSecret}\n`);
			say('The webhook\'s signing secret, shown this once. Each call carries Pheme-Signature: t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<body>" with this secret>; check it before you trust the call.');
		}
		if (connector !== undefined) {
			say(`Connector ${connector} added. It starts ${appliesIn ?? 'within a minute'}.`);
			const stream = pheme.pipelines.find((one) => one.connectors.some((c) => c.id === connector));
			if (stream?.source === 'connector') {
				say(`Now say where its changes are written: snoutdata pheme connector add cluster --pipeline ${stream.id} --stdin  (the user and password on stdin, as JSON)`);
			}
		}
		if (pausing) {
			say(pauseWords(ask, before, pheme));
		}
		for (const line of statusLines(pheme)) {
			say(line);
		}
		const rows = connectorRows(pheme);
		if (rows.length > 0) {
			process.stdout.write(`${table([['STREAM', 'CONNECTOR', 'KIND', 'TO / FROM', 'STATE', 'BEHIND', 'DELIVERY'], ...rows])}\n`);
		}
		if (pheme.enabled && (ask.action === 'status' || ask.action === 'enable')) {
			say(dim(DELIVERY_NOTE));
		}
	});
	for (const caution of gapWarnings(pheme)) {
		// Not commentary: a connector that has stopped until somebody acts. Under --quiet too.
		warn(caution);
	}
}

/** "2 s", "4 min", "1.5 h". */
export function delayWords(ms: number | null | undefined): string {
	if (ms === null || ms === undefined) {
		return '';
	}
	if (ms < 60_000) {
		return `${Math.round(ms / 1000)} s`;
	}
	if (ms < 3_600_000) {
		return `${Math.round(ms / 60_000)} min`;
	}
	return `${Number((ms / 3_600_000).toFixed(1))} h`;
}

/** Whether resuming it needs a new copy: paused past the kept days, or across streams turned off and on. */
function needsCopy(c: PhemeConnector, now: number): boolean {
	return Boolean(c.pauseRestarted) || (c.resumeBy ? Date.parse(c.resumeBy) <= now : false);
}

/** A paused connector: since when, how long is left to resume without a new copy, and the command. Null when it runs. */
export function pausedLine(c: PhemeConnector, now: number = Date.now()): string | null {
	if (!c.pausedAt) {
		return null;
	}
	const since = `${c.id}: Paused since ${utcMinute(c.pausedAt)}`;
	const command = `snoutdata pheme connector resume ${c.id}`;
	if (c.pauseRestarted) {
		return `${since}. Change streams were turned off since then, so resuming needs a new copy: ${command} --copy-again`;
	}
	if (needsCopy(c, now)) {
		return `${since}, longer than changes are kept. Resuming needs a new copy: ${command} --copy-again`;
	}
	if (!c.resumeBy && c.status?.nothingWaits) {
		return `${since}. No changes are waiting for it, so resuming continues from where it stopped: ${command}`;
	}
	if (!c.resumeBy) {
		return `${since}. We can't tell how far behind it was, so resuming may need a new copy: ${command}`;
	}
	return `${since}. Resume within ${alertSpan(new Date(now).toISOString(), c.resumeBy)} to continue from where it stopped: ${command}`;
}

export function statusLines(pheme: Pheme): string[] {
	if (!pheme.enabled) {
		return [
			`Change streams are off for ${pheme.ref}.`,
			...(pheme.refusal ? [`${pheme.refusal}.`] : [dim('Turn them on with: snoutdata pheme enable public.orders,public.items')])
		];
	}
	return [
		`Change streams are on for ${pheme.ref}. Changes are kept ${pheme.retentionDays} day${pheme.retentionDays === 1 ? '' : 's'}.`,
		...(pheme.suspended ? [`${pheme.suspended}.`] : []),
		...pheme.pipelines.flatMap((pipeline) => [
			`  ${pipeline.id}: ${streamWords(pipeline)}`,
			...pipeline.nodes.map((node) => `    node ${node.node}: ${node.delayMs === null ? node.state ?? 'starting' : `${delayWords(node.delayMs)} behind`}`),
			...pipeline.connectors.flatMap((c) => pausedLine(c) ?? []).map((line) => `    ${line}`),
			...(pipeline.connectors.length === 0 ? [dim('    No connector yet: snoutdata pheme connector add webhook --settings \'{"url":"https://…"}\'')] : [])
		]),
		...(pheme.disk?.budgetBytes ? [dim(`  Local disk: ${Math.round((pheme.disk.usedBytes ?? 0) / 1048576)} of ${Math.round(pheme.disk.budgetBytes / 1048576)} MB`)] : [])
	];
}

function streamWords(pipeline: PhemePipeline): string {
	if (pipeline.source === 'project') {
		return (pipeline.tables ?? []).join(', ');
	}
	const source = pipeline.connectors.find((one) => one.role === 'source');
	return source ? `from MySQL ${String(source.settings.host ?? '')}/${String(source.settings.database ?? '')}` : 'from an outside database';
}

function connectorRows(pheme: Pheme): string[][] {
	return pheme.pipelines.flatMap((pipeline) =>
		pipeline.connectors.map((c) => [
			pipeline.id,
			c.id,
			c.kind,
			String(c.settings[TARGET[c.kind]] ?? ''),
			// Paused, its last state is as it was when it stopped: the pause is what it is now.
			c.pausedAt ? (needsCopy(c, Date.now()) ? 'paused, needs a new copy' : 'paused') : c.status?.state ?? 'starting',
			c.pausedAt ? '' : delayWords(c.status?.delayMs),
			c.role === 'source' ? '' : `${c.maxBatch === 1 ? 'row by row' : `${c.maxBatch} a call, wait ${c.maxWaitMs} ms`}${c.keysOnly ? ', keys only' : ''}${c.setAsideAfter === null ? '' : `, set aside after ${c.setAsideAfter}`}`
		])
	);
}

/** Connectors stopped, at a gap or for another cause, or with changes set aside, each with why or the command that helps. */
export function gapWarnings(pheme: Pick<Pheme, 'pipelines'>): string[] {
	return pheme.pipelines.flatMap((pipeline) =>
		pipeline.connectors.flatMap((c) => [
			...(c.secretUnreadable ? [`${c.id} is not running: its secret could not be read. Give it its secret again: snoutdata pheme connector update ${c.id} --stdin`] : []),
			...(c.status?.state === 'gap' && !c.pausedAt ? [`${c.id} was away longer than changes are kept, and has stopped. Send every row again, then the changes: snoutdata pheme connector copy-again ${c.id}`] : []),
			...(c.status?.state === 'stopped' && c.status.detail && !c.pausedAt ? [`${c.id} has stopped: ${c.status.detail}`] : []),
			...(c.status?.setAside ? [`${c.id} set aside ${c.status.setAside} change${c.status.setAside === 1 ? '' : 's'} its destination refused.`] : [])
		])
	);
}
