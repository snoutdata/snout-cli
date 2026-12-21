/** `pheme`: the words and flags are checked before anything is sent, a secret never rides on argv, and a gap is said. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import { gapWarnings, parsePheme, statusLines, type Pheme, type PhemeConnector } from './pheme.js';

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
	for (const [words, flags] of [
		[['enable'], {}],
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

test('a connector whose secret could not be read, and paused streams, are said', () => {
	const unread = pheme({ pipelines: [{ id: 'p_abcdefgh', source: 'project', tables: ['public.a'], nodes: [], connectors: [connector({ secretUnreadable: true })] }] });
	assert.match(gapWarnings(unread)[0]!, /not running: its secret could not be read\. .*connector update c_abcdefgh --stdin/);
	assert.equal(statusLines(pheme({ suspended: 'Change streams are paused because this project is on the Free plan' }))[1], 'Change streams are paused because this project is on the Free plan.');
});
