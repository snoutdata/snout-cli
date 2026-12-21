/**
 * `projects host-metis`: where it stands without a flag, refused where it does not apply, the checks
 * before anything is asked for, and what will happen shown before the question.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import { CliFailure } from '../failure.js';
import { checkWords, hostMetis, HOST_METIS_SAYS, type HostMetisAnswer } from './hostMetis.js';

const REF = 'b7kq2m9xt4rvz';
const answer = (over: Partial<HostMetisAnswer> = {}): HostMetisAnswer => ({
	open: true,
	stage: 'off',
	error: null,
	minInstances: 3,
	instances: 2,
	addsServers: 1,
	checks: [{ check: 'dedicated', ok: true }, { check: 'replica', ok: true }],
	...over
});

/** Run it against a control plane that says `now`, then `next`; what was sent and printed come back. */
async function run(now: HostMetisAnswer | undefined, options: Partial<Parameters<typeof hostMetis>[1]>, next = answer({ stage: 'servers' })) {
	const real = { fetch: globalThis.fetch, out: process.stdout.write, err: process.stderr.write, token: process.env.SNOUTDATA_ACCESS_TOKEN };
	const asked: Record<string, unknown>[] = [];
	let printed = '';
	const print = ((chunk: unknown) => ((printed += String(chunk)), true)) as typeof process.stdout.write;
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
		const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
		asked.push(sent);
		return new Response(JSON.stringify({ autoscale: {}, hostMetis: 'hostMetis' in sent ? next : now }), { status: 200 });
	}) as typeof fetch;
	process.stdout.write = print;
	process.stderr.write = print;
	try {
		const result = await hostMetis(REF, { on: false, off: false, yes: false, ...options }).catch((e: unknown) => e);
		return { result, asked, printed };
	} finally {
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

test('without a flag it says where it stands and changes nothing', async () => {
	const { asked, printed } = await run(answer({ error: 'no server came' }), {});
	assert.deepEqual(asked, [{ ref: REF }]);
	assert.match(printed, /Host Metis is off/);
	assert.match(printed, /undone: no server came/);
	assert.match(printed, /ok {2}a replica in sync/);
	assert.doesNotMatch(printed, /dedicated/);
});

test('a project it is not for is told so, and turning it on there asks for nothing', async () => {
	for (const now of [undefined, answer({ open: false, checks: [] })]) {
		const { result, asked } = await run(now, { on: true, yes: true });
		assert.ok(result instanceof CliFailure);
		assert.equal(asked.length, 1);
	}
});

test('a check that fails stops it before it is asked for', async () => {
	const { result, asked } = await run(answer({ checks: [{ check: 'replica', ok: false }] }), { on: true, yes: true });
	assert.match((result as Error).message, /cannot be turned on yet:\nno {2}a replica in sync/);
	assert.equal(asked.length, 1);
});

test('what will happen is shown, then asked; no is no, and a script needs --yes', async () => {
	const no = await run(answer(), { on: true, ask: async () => false });
	assert.equal((no.result as Error).message, HOST_METIS_SAYS.declined);
	assert.equal(no.asked.length, 1);
	assert.match(no.printed, /at least 3 instances[\s\S]*adds 1 server/);
	const yes = await run(answer(), { on: true, yes: true });
	assert.deepEqual(yes.asked.at(-1), { ref: REF, hostMetis: true });
	assert.match(yes.printed, /moving to its own servers/);
	const off = await run(answer({ stage: 'on', instances: 3, checks: [] }), { off: true, yes: true }, answer({ stage: 'replica' }));
	assert.deepEqual(off.asked.at(-1), { ref: REF, hostMetis: false });
	assert.match(off.printed, /returning to SnoutData/);
	const same = await run(answer({ stage: 'on' }), { on: true, yes: true });
	assert.equal(same.asked.length, 1);
	assert.ok((await run(answer(), { on: true, off: true })).result instanceof UsageError);
});

test('each check names its figures', () => {
	assert.equal(checkWords({ check: 'memory', ok: false, freeMb: -20, needMb: 192 }), 'no  192 MB of memory free on each server; the fullest has 0 MB');
	assert.equal(checkWords({ check: 'servers', ok: true, need: 3, max: 6 }), 'ok  3 servers; this project may have 6');
	assert.equal(checkWords({ check: 'new one', ok: true }), 'ok  new one');
});
