/** `pheme`: the words and flags are checked before anything is sent, a secret never rides on argv, and a gap is said. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs, UsageError } from '../args.js';
import { CliFailure } from '../failure.js';
import { setJsonMode } from '../output.js';
import { gapWarnings, parsePheme, pausedLine, phemeCommand, statusLines, trustPolicyFor, type Pheme, type PhemeConnector } from './pheme.js';

test('the words are checked before anything is sent', () => {
	assert.deepEqual(parsePheme([], {}), { action: 'status' });
	assert.deepEqual(parsePheme(['enable', 'public.a,public.b'], { retention: '7' }), { action: 'enable', tables: ['public.a', 'public.b'], retentionDays: 7 });
	assert.deepEqual(parsePheme(['tables', 'public.a', 'public.b'], {}), { action: 'tables', tables: ['public.a', 'public.b'] });
	assert.deepEqual(parsePheme(['retention', '14'], {}), { action: 'retention', retentionDays: 14 });
	assert.deepEqual(parsePheme(['connector', 'add', 'webhook'], { settings: '{"url":"https://x.example"}', maxBatch: '100', setAsideAfter: 'never' }), {
		action: 'connector-add',
		kind: 'webhook',
		settings: { url: 'https://x.example' },
		maxBatch: 100,
		setAsideAfter: null
	});
	assert.deepEqual(parsePheme(['connector', 'update', 'c_abcdefgh'], { rows: 'keys', copyMode: 'none' }), { action: 'connector-update', id: 'c_abcdefgh', keysOnly: true, copy: 'none' });
	assert.deepEqual(parsePheme(['connector', 'copy-again', 'c_abcdefgh'], {}), { action: 'connector-copy-again', id: 'c_abcdefgh' });
	assert.deepEqual(parsePheme(['connector', 'pause', 'c_abcdefgh'], {}), { action: 'connector-pause', id: 'c_abcdefgh' });
	assert.deepEqual(parsePheme(['connector', 'resume', 'c_abcdefgh'], { copyAgain: false }), { action: 'connector-resume', id: 'c_abcdefgh' });
	assert.deepEqual(parsePheme(['connector', 'resume', 'c_abcdefgh'], { copyAgain: true }), { action: 'connector-resume', id: 'c_abcdefgh', copyAgain: true });
	assert.deepEqual(parsePheme(['trust-policy'], {}), { action: 'trust-policy' });
	assert.equal(parseArgs(['pheme', 'connector', 'resume', 'c_abcdefgh', '--copy-again']).flags['copy-again'], true);
	for (const [words, flags] of [
		[['enable'], {}],
		[['connector', 'pause'], {}],
		[['connector', 'pause', 'orders'], {}],
		[['connector', 'pause', 'c_abcdefgh'], { copyAgain: true }],
		[['connector', 'resume', 'c_abcdefgh'], { maxBatch: '2' }],
		[['connector', 'copy-again', 'c_abcdefgh'], { copyAgain: true }],
		[['trust-policy', 'sqs'], {}],
		[['connector', 'add', 'mysql'], { settings: '{"host":"h","database":"d"}' }],
		[['retention', '31'], {}],
		[['status'], { retention: '7' }],
		[['enable', 'a'], { maxBatch: '5' }],
		[['connector', 'add', 'kafka'], {}],
		[['connector', 'update', 'c_abcdefgh'], {}],
		[['connector', 'remove', 'c_abcdefgh'], { maxBatch: '2' }],
		[['connector', 'add', 'webhook'], { maxBatch: '0' }],
		// A password on the command line is refused: it goes on stdin.
		[['connector', 'add', 'rabbitmq'], { settings: '{"exchange":"x","password":"p"}' }]
	] as const) {
		assert.throws(() => parsePheme(words, flags), UsageError, words.join(' '));
	}
});

const connector = (over: Partial<PhemeConnector> = {}): PhemeConnector => ({
	id: 'c_abcdefgh', kind: 'webhook', role: 'destination', settings: { url: 'https://x.example' }, hasSecret: true, keysOnly: false,
	maxBatch: 1, maxWaitMs: 0, setAsideAfter: null, tables: null, copy: 'initial', status: null, ...over
});

const pheme = (over: Partial<Pheme> = {}): Pheme => ({
	ref: 'r1', open: true, enabled: true, refusal: null, retentionDays: 7, disk: null, maxSlots: 3, delivery: '',
	pipelines: [{ id: 'p_abcdefgh', source: 'project', tables: ['public.a'], nodes: [], connectors: [connector()] }], ...over
});

test('the status says on or off, and why it cannot be turned on', () => {
	assert.match(statusLines(pheme())[0]!, /on for r1\. Changes are kept 7 days/);
	assert.deepEqual(statusLines(pheme({ enabled: false, refusal: 'Change streams need a paid plan' })), ['Change streams are off for r1.', 'Change streams need a paid plan.']);
});

test('a connector at a gap is said with the command that helps', () => {
	assert.deepEqual(gapWarnings(pheme()), []);
	const stopped = pheme({ pipelines: [{ id: 'p_abcdefgh', source: 'project', tables: ['public.a'], nodes: [], connectors: [connector({ status: { state: 'gap', detail: null, delayMs: null, setAside: 0, attempts: 0, since: null } })] }] });
	assert.match(gapWarnings(stopped)[0]!, /pheme connector copy-again c_abcdefgh/);
});

test('a connector that stopped is said with why', () => {
	const why = 'It has not started, because it names no tables. Name them with snoutdata pheme connector update c_abcdefgh';
	const stopped = connector({ status: { state: 'stopped', detail: why, delayMs: null, setAside: 0, attempts: 0, since: null } });
	assert.deepEqual(gapWarnings(withConnector(stopped)), [`c_abcdefgh has stopped: ${why}`]);
	assert.deepEqual(gapWarnings(withConnector({ ...stopped, pausedAt: '2026-12-20T09:30:00+00:00' })), []);
});

test('a connector whose secret could not be read, and paused streams, are said', () => {
	const unread = pheme({ pipelines: [{ id: 'p_abcdefgh', source: 'project', tables: ['public.a'], nodes: [], connectors: [connector({ secretUnreadable: true })] }] });
	assert.match(gapWarnings(unread)[0]!, /not running: its secret could not be read\. .*connector update c_abcdefgh --stdin/);
	assert.equal(statusLines(pheme({ suspended: 'Change streams are paused because this project is on the Free plan' }))[1], 'Change streams are paused because this project is on the Free plan.');
});

const NOW = Date.parse('2026-12-23T12:00:00Z');
const paused = (over: Partial<PhemeConnector> = {}): PhemeConnector => connector({ pausedAt: '2026-12-20T09:30:00+00:00', resumeBy: '2026-12-27T09:30:00+00:00', ...over });
const withConnector = (c: PhemeConnector, over: Partial<Pheme> = {}): Pheme =>
	pheme({ pipelines: [{ id: 'p_abcdefgh', source: 'project', tables: ['public.a'], nodes: [], connectors: [c] }], ...over });

test('a paused connector is said with since when and how long is left', () => {
	assert.equal(pausedLine(connector(), NOW), null);
	assert.equal(pausedLine(paused(), NOW), 'c_abcdefgh: Paused since 2026-12-20 09:30 UTC. Resume within 3d 21h to continue from where it stopped: snoutdata pheme connector resume c_abcdefgh');
	assert.match(pausedLine(paused({ resumeBy: '2026-12-22T00:00:00Z' }), NOW)!, /longer than changes are kept\. Resuming needs a new copy: .* --copy-again$/);
	assert.match(pausedLine(paused({ pauseRestarted: true }), NOW)!, /turned off since then, .* --copy-again$/);
	// How far behind it was is not known: no time is promised.
	assert.match(pausedLine(paused({ resumeBy: null }), NOW)!, /can't tell how far behind it was/);
	assert.ok(statusLines(withConnector(paused())).some((line) => line.startsWith('    c_abcdefgh: Paused since')));
	assert.match(pausedLine(paused({ resumeBy: null, status: { state: 'live', detail: null, delayMs: null, setAside: 0, attempts: 0, since: null, nothingWaits: true } }), NOW)!, /No changes are waiting for it, .* resume c_abcdefgh$/);
	// Its last state is from before the pause, so a gap in it is not said as one to act on.
	assert.deepEqual(gapWarnings(withConnector(paused({ status: { state: 'gap', detail: null, delayMs: null, setAside: 0, attempts: 0, since: null } }))), []);
});

const PRINCIPAL = 'arn:aws:iam::111122223333:role/send';

/** Run it against a control plane that answers in turn; what was sent, stdout and stderr come back. */
async function run(words: string[], flags: Parameters<typeof phemeCommand>[2], answers: [number, unknown][], json = false) {
	const real = { fetch: globalThis.fetch, out: process.stdout.write, err: process.stderr.write, token: process.env.SNOUTDATA_ACCESS_TOKEN };
	const asked: Record<string, unknown>[] = [];
	const printed = { out: '', err: '' };
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
		asked.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
		const [status, body] = answers[asked.length - 1]!;
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch;
	process.stdout.write = ((chunk: unknown) => ((printed.out += String(chunk)), true)) as typeof process.stdout.write;
	process.stderr.write = ((chunk: unknown) => ((printed.err += String(chunk)), true)) as typeof process.stderr.write;
	setJsonMode(json);
	try {
		const error = await phemeCommand('r1', words, flags).then(() => null, (e: unknown) => e);
		return { error, asked, ...printed };
	} finally {
		setJsonMode(false);
		globalThis.fetch = real.fetch;
		process.stdout.write = real.out;
		process.stderr.write = real.err;
		if (real.token === undefined) {
			delete process.env.SNOUTDATA_ACCESS_TOKEN;
		} else {
			process.env.SNOUTDATA_ACCESS_TOKEN = real.token;
		}
	}
}

test('the trust policy is clean JSON on stdout, with our principal and the stream as its external id', async () => {
	const now = pheme({ sqsPrincipal: PRINCIPAL });
	for (const json of [false, true]) {
		const { error, out, asked } = await run(['trust-policy'], {}, [[200, { pheme: now }]], json);
		assert.equal(error, null);
		assert.deepEqual(asked, [{ ref: 'r1', action: 'status' }]);
		assert.deepEqual(JSON.parse(out), {
			Version: '2012-10-17',
			Statement: [{ Effect: 'Allow', Principal: { AWS: PRINCIPAL }, Action: 'sts:AssumeRole', Condition: { StringEquals: { 'sts:ExternalId': 'p_abcdefgh' } } }]
		});
	}
	// The external id is the project's own stream, never an outside database's.
	const mysql = { id: 'p_mysqlsrc', source: 'connector' as const, tables: null, nodes: [], connectors: [] };
	assert.match(JSON.stringify(trustPolicyFor({ ...now, pipelines: [mysql, ...now.pipelines] })), /"sts:ExternalId":"p_abcdefgh"/);
	assert.throws(() => trustPolicyFor({ ...now, enabled: false, pipelines: [] }), /change streams are off for r1.*pheme enable/);
});

test('without a principal SQS is not available, and nothing is added', async () => {
	for (const words of [['trust-policy'], ['connector', 'add', 'sqs']]) {
		const { error, asked, out } = await run(words, {}, [[200, { pheme: pheme() }]]);
		assert.ok(error instanceof CliFailure);
		assert.equal(error.message, 'Amazon SQS is not available yet. Choose another kind for now.');
		assert.deepEqual(asked, [{ ref: 'r1', action: 'status' }]);
		assert.equal(out, '');
	}
});

test('an SQS connector is added once there is a principal', async () => {
	const now = pheme({ sqsPrincipal: PRINCIPAL });
	const settings = { queue_url: 'https://sqs.us-east-1.amazonaws.com/123456789012/changes', role_arn: 'arn:aws:iam::123456789012:role/changes' };
	const { error, asked } = await run(['connector', 'add', 'sqs'], { settings: JSON.stringify(settings) }, [[200, { pheme: now }], [200, { pheme: now, connector: 'c_abcdefgh' }]]);
	assert.equal(error, null);
	assert.deepEqual(asked[1], { ref: 'r1', action: 'connector-add', kind: 'sqs', settings });
});

test('a resume that needs a new copy is refused with what that means, and goes on only with the flag', async () => {
	const before = { pheme: withConnector(paused({ resumeBy: '2026-12-21T00:00:00Z' })) };
	const refusal = 'This destination was paused longer than changes are kept (since 2026-12-20 09:30 UTC), so some are gone. Resume it with a new copy.';
	const refused = await run(['connector', 'resume', 'c_abcdefgh'], {}, [[200, before], [409, { error: refusal }]]);
	assert.ok(refused.error instanceof CliFailure);
	assert.equal(refused.error.code, 'conflict');
	assert.ok(refused.error.message.startsWith(refusal));
	assert.match(refused.error.message, /Every row of its tables is sent again, .* resume c_abcdefgh --copy-again$/);
	assert.deepEqual(refused.asked[1], { ref: 'r1', action: 'connector-resume', id: 'c_abcdefgh' });

	const resumed = await run(['connector', 'resume', 'c_abcdefgh'], { copyAgain: true }, [[200, before], [200, { pheme: withConnector(connector()) }]]);
	assert.equal(resumed.error, null);
	assert.deepEqual(resumed.asked[1], { ref: 'r1', action: 'connector-resume', id: 'c_abcdefgh', copyAgain: true });
	assert.match(resumed.err, /resumed with a new copy\. Every row/);
});

test('a pause and a resume say what they did, and what was already so', async () => {
	const running = { pheme: withConnector(connector()) };
	const stopped = { pheme: withConnector(paused()) };
	const first = await run(['connector', 'pause', 'c_abcdefgh'], {}, [[200, running], [200, stopped]]);
	assert.match(first.err, /c_abcdefgh paused\. It stops within a minute/);
	assert.match(first.out, /c_abcdefgh +webhook +https:\/\/x\.example +paused/);
	assert.match((await run(['connector', 'pause', 'c_abcdefgh'], {}, [[200, stopped], [200, stopped]])).err, /was already paused/);
	assert.match((await run(['connector', 'resume', 'c_abcdefgh'], {}, [[200, stopped], [200, running]])).err, /c_abcdefgh resumed\. It goes on within a minute/);
	assert.match((await run(['connector', 'resume', 'c_abcdefgh'], {}, [[200, running], [200, running]])).err, /is not paused/);
	// Not paused, a new copy is another command: this one would do nothing. A source cannot be paused.
	const copy = await run(['connector', 'resume', 'c_abcdefgh'], { copyAgain: true }, [[200, running]]);
	assert.match(String(copy.error), /connector copy-again c_abcdefgh/);
	const source = await run(['connector', 'pause', 'c_abcdefgh'], {}, [[200, { pheme: withConnector(connector({ kind: 'mysql', role: 'source' })) }]]);
	assert.match(String(source.error), /only a destination can be paused/);
});
