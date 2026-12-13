/**
 * `projects autoscale`: the policy without a flag, the change shown and asked (or --yes), --reset
 * as words after the command, not open yet said plainly, and words that say instances.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import type { AutoscalePolicy } from '../autoscale.js';
import { CliFailure } from '../failure.js';
import { AUTOSCALE_SAYS, autoscale, changeLines, describe, parseAutoscaleFlags, resetWords } from './autoscale.js';

/** Run `body` against a control plane that answers each call with `reply(body)`; what was asked comes back too. */
async function against<T>(reply: (body: Record<string, unknown>) => unknown, body: () => Promise<T>): Promise<{ result: T | unknown; asked: Record<string, unknown>[] }> {
	const realFetch = globalThis.fetch;
	const realToken = process.env.SNOUTDATA_ACCESS_TOKEN;
	const realOut = process.stdout.write;
	const realErr = process.stderr.write;
	const asked: Record<string, unknown>[] = [];
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
		const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
		asked.push(sent);
		return new Response(JSON.stringify(reply(sent)), { status: 200 });
	}) as typeof fetch;
	process.stdout.write = (() => true) as typeof process.stdout.write;
	process.stderr.write = (() => true) as typeof process.stderr.write;
	try {
		return { result: await body().catch((e: unknown) => e), asked };
	} finally {
		globalThis.fetch = realFetch;
		process.stdout.write = realOut;
		process.stderr.write = realErr;
		if (realToken === undefined) {
			delete process.env.SNOUTDATA_ACCESS_TOKEN;
		} else {
			process.env.SNOUTDATA_ACCESS_TOKEN = realToken;
		}
	}
}

const REF = 'b7kq2m9xt4rvz';

function policy(over: Partial<AutoscalePolicy> = {}): AutoscalePolicy {
	return {
		open: true,
		on: false,
		dedicated: false,
		size: null,
		instances: { current: 1, min: 1, max: 3, floor: 1, planMax: 3 },
		sizeUp: { minutes: 15 },
		sizeDown: { hours: 24, memoryPct: 40 },
		instancesUp: { cpuPct: 70, minutes: 10 },
		instancesDown: { cpuPct: 25, hours: 6 },
		defaults: { sizeUpMinutes: 15, sizeDownHours: 24, sizeDownMemoryPct: 40, instancesUpCpuPct: 70, instancesUpMinutes: 10, instancesDownCpuPct: 25, instancesDownHours: 6 },
		bounds: { sizeUpMinutes: [5, 240], sizeDownHours: [1, 168], sizeDownMemoryPct: [10, 80], instancesUpCpuPct: [30, 95], instancesUpMinutes: [5, 120], instancesDownCpuPct: [5, 60], instancesDownHours: [1, 168] },
		custom: [],
		...over
	};
}

const reply = (p: AutoscalePolicy) => (sent: Record<string, unknown>) => ({ autoscale: sent.set ? { ...p, on: true } : p });

test('the flags make the set: --on/--off, whole numbers, and --reset as null', () => {
	assert.deepEqual(parseAutoscaleFlags({ on: true, off: false, values: { instancesMax: '2', sizeDownHours: '48' }, reset: ['instancesUpCpuPct'] }), {
		on: true,
		instancesMax: 2,
		sizeDownHours: 48,
		instancesUpCpuPct: null
	});
	assert.deepEqual(parseAutoscaleFlags({ on: false, off: true, values: {}, reset: [] }), { on: false });
	assert.throws(() => parseAutoscaleFlags({ on: true, off: true, values: {}, reset: [] }), UsageError);
	assert.throws(() => parseAutoscaleFlags({ on: false, off: false, values: { instancesMax: 'two' }, reset: [] }), UsageError);
	assert.throws(() => parseAutoscaleFlags({ on: false, off: false, values: { instancesMax: '2' }, reset: ['instancesMax'] }), UsageError);
});

test('--reset names its keys as words after the command; the other word is the ref', () => {
	assert.deepEqual(resetWords([REF, 'size-down-hours']), { reset: ['sizeDownHours'], rest: [REF] });
	assert.deepEqual(resetWords(['instances-up-cpu,instancesUpMinutes']), { reset: ['instancesUpCpuPct', 'instancesUpMinutes'], rest: [] });
	assert.equal(resetWords(['all']).reset.length, 9);
	assert.deepEqual(resetWords([REF]), { reset: [], rest: [REF] });
});

test('the policy reads as lines, each rule marked default or yours, size only for a dedicated project', () => {
	const shared = describe(REF, policy({ custom: ['instancesDownHours'], instancesDown: { cpuPct: 25, hours: 12 } }));
	assert.equal(shared[0], AUTOSCALE_SAYS.off(REF));
	assert.equal(shared[1], 'Instances: 1 to 3, 1 now. Your plan allows up to 3 instances.');
	assert.deepEqual(shared.slice(2), ['Add an instance after 10 minutes over 70% CPU (default).', 'Remove an instance after 12 hours under 25% CPU (yours; default 6 hours, 25%).']);
	const dedicated = describe(REF, policy({ on: true, dedicated: true, size: { current: 'medium', min: 'small', max: 'large' }, instances: { current: 2, min: 2, max: 3, floor: 2, planMax: 3 } }));
	assert.equal(dedicated[2], 'Server size: Small to Large, Medium now.');
	assert.equal(dedicated.length, 7);
	assert.match(dedicated[1]!, /keeps at least 2/);
});

test('the change is shown against the policy; what is already so is not a change', () => {
	const p = policy({ custom: ['sizeDownHours'], sizeDown: { hours: 48, memoryPct: 40 } });
	assert.deepEqual(changeLines(p, { on: true, instancesMax: 2, sizeDownHours: null, instancesUpCpuPct: null, instancesUpMinutes: 10 }), [
		'autoscale: off -> on',
		'most instances: 3 -> 2',
		'scale down after (hours): 48 -> the default'
	]);
	assert.deepEqual(changeLines(p, { on: false }), []);
});

test('without a flag it reads the policy and changes nothing', async () => {
	const { result, asked } = await against(reply(policy()), () => autoscale(REF, { set: {}, yes: false }));
	assert.equal(result, undefined);
	assert.deepEqual(asked, [{ ref: REF }]);
});

test('the change first, then the set once it is agreed; declined changes nothing', async () => {
	const agreed = await against(reply(policy()), () => autoscale(REF, { set: { on: true }, yes: false, ask: async () => true }));
	assert.equal(agreed.result, undefined);
	assert.deepEqual(agreed.asked, [{ ref: REF }, { ref: REF, set: { on: true } }]);
	const declined = await against(reply(policy()), () => autoscale(REF, { set: { on: true }, yes: false, ask: async () => false }));
	assert.ok(declined.result instanceof CliFailure && declined.result.message === AUTOSCALE_SAYS.declined);
	assert.equal(declined.asked.length, 1);
});

test('--yes applies without asking; with nothing to ask and no --yes it refuses before calling anything', async () => {
	assert.equal((await against(reply(policy()), () => autoscale(REF, { set: { on: true }, yes: true }))).asked.length, 2);
	const { result, asked } = await against(reply(policy()), () => autoscale(REF, { set: { on: true }, yes: false }));
	assert.ok(result instanceof UsageError);
	assert.equal(asked.length, 0);
});

test('a set that changes nothing is said, and nothing is sent', async () => {
	const { result, asked } = await against(reply(policy()), () => autoscale(REF, { set: { on: false }, yes: true }));
	assert.equal(result, undefined);
	assert.equal(asked.length, 1);
});

test('not open yet: the policy says so, and a change is refused before it is sent', async () => {
	const read = await against(reply(policy({ open: false })), () => autoscale(REF, { set: {}, yes: false }));
	assert.equal(read.result, undefined);
	const { result, asked } = await against(reply(policy({ open: false })), () => autoscale(REF, { set: { on: true }, yes: true }));
	assert.ok(result instanceof CliFailure && result.message === AUTOSCALE_SAYS.notOpen);
	assert.equal(asked.length, 1);
});

test('the words say instances, never the internal ones', () => {
	const p = policy({ dedicated: true, size: { current: 'small', min: 'small', max: 'large' } });
	const all = [
		AUTOSCALE_SAYS.notOpen, AUTOSCALE_SAYS.noAsk, AUTOSCALE_SAYS.declined, AUTOSCALE_SAYS.resetWhich, AUTOSCALE_SAYS.nothing(REF), AUTOSCALE_SAYS.ask(REF),
		...describe(REF, p), ...Object.values(AUTOSCALE_SAYS.label)
	];
	for (const line of all) {
		assert.ok(!/spread|cop(y|ies)|replica|metis|lepis/i.test(line), line);
		assert.ok(!/[–—]/.test(line), line);
	}
});
