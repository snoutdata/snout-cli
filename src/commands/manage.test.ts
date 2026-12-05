import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CliFailure } from '../failure.js';
import { domainsCommand, setProductCommand } from './manage.js';

async function withAnswer<T>(answer: unknown, body: () => Promise<T>): Promise<T> {
	const realFetch = globalThis.fetch;
	const realToken = process.env.SNOUTDATA_ACCESS_TOKEN;
	const realWrite = process.stdout.write;
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = async () => new Response(JSON.stringify(answer), { status: 200 });
	process.stdout.write = (() => true) as typeof process.stdout.write;
	try {
		return await body();
	} finally {
		globalThis.fetch = realFetch;
		process.stdout.write = realWrite;
		if (realToken === undefined) {
			delete process.env.SNOUTDATA_ACCESS_TOKEN;
		} else {
			process.env.SNOUTDATA_ACCESS_TOKEN = realToken;
		}
	}
}

const domain = (verified: boolean) => ({
	hostname: 'api.example.com',
	verified,
	verificationError: verified ? null : 'The TXT record was not found by Cloudflare or Google.',
	record: { name: '_snoutdata-challenge.api.example.com', type: 'TXT', value: 'abc' },
	certificateRecord: null,
	certificate: null
});

test('domains verify on a domain that did not verify fails as not-ready (exit 4)', async () => {
	const thrown = await withAnswer({ domain: domain(false) }, () => domainsCommand('abc', 'verify', 'api.example.com')).catch((error: unknown) => error);
	assert.ok(thrown instanceof CliFailure, 'an unverified verify returned success');
	assert.equal(thrown.code, 'not-ready');
	assert.equal(thrown.exitCode, 4);
	assert.equal((thrown.details?.domain as { verified: boolean }).verified, false);
});

test('domains verify on a verified domain, and add on a new one, succeed', async () => {
	await withAnswer({ domain: domain(true) }, () => domainsCommand('abc', 'verify', 'api.example.com'));
	await withAnswer({ domain: domain(false) }, () => domainsCommand('abc', 'add', 'api.example.com'));
});

// 17.1: switching the data API on when tables would be open.
const OPEN = { error: 'Turning on the data API would let anyone ... Nothing was changed.', code: 'open-tables', tables: [{ schema: 'public', name: 'sms_out', kind: 'r', roles: ['snout_app', 'snout_member'] }] };

async function withAnswers(answers: Array<{ status: number; body: unknown }>, body: (sent: unknown[]) => Promise<void>): Promise<void> {
	const realFetch = globalThis.fetch;
	const realToken = process.env.SNOUTDATA_ACCESS_TOKEN;
	const realOut = process.stdout.write;
	const realErr = process.stderr.write;
	const sent: unknown[] = [];
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = async (_url: unknown, init?: RequestInit) => {
		sent.push(JSON.parse(String(init?.body ?? '{}')));
		const next = answers.shift() ?? { status: 200, body: {} };
		return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json' } });
	};
	process.stdout.write = (() => true) as typeof process.stdout.write;
	process.stderr.write = (() => true) as typeof process.stderr.write;
	try {
		await body(sent);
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

test('data-api with --yes sends the confirmation at once', async () => {
	await withAnswers([{ status: 200, body: {} }], async (sent) => {
		await setProductCommand('abc', 'data-api', true, { yes: true });
		assert.equal((sent[0] as { confirmOpenTables?: boolean }).confirmOpenTables, true);
	});
});

test('data-api refused for open tables asks, and a yes sends it again confirmed', async () => {
	await withAnswers([{ status: 409, body: OPEN }, { status: 200, body: {} }], async (sent) => {
		let asked = '';
		await setProductCommand('abc', 'data-api', true, { ask: async (q) => { asked = q; return true; } });
		assert.match(asked, /anyway/);
		assert.equal((sent[0] as { confirmOpenTables?: boolean }).confirmOpenTables, undefined);
		assert.equal((sent[1] as { confirmOpenTables?: boolean }).confirmOpenTables, true);
	});
});

test('data-api refused for open tables and declined changes nothing and fails', async () => {
	await withAnswers([{ status: 409, body: OPEN }], async (sent) => {
		const thrown = await setProductCommand('abc', 'data-api', true, { ask: async () => false }).catch((e: unknown) => e);
		assert.ok(thrown instanceof CliFailure);
		assert.equal(sent.length, 1);
		assert.equal(((thrown.details?.tables as unknown[]) ?? []).length, 1);
	});
});

test('data-api refused with nobody to ask fails as a conflict carrying the list', async () => {
	await withAnswers([{ status: 409, body: OPEN }], async () => {
		const thrown = await setProductCommand('abc', 'data-api', true).catch((e: unknown) => e);
		assert.ok(thrown instanceof CliFailure);
		assert.equal(thrown.code, 'conflict');
		assert.match(thrown.message, /--yes/);
	});
});

test('storage ignores --yes and never sends the confirmation', async () => {
	await withAnswers([{ status: 200, body: {} }], async (sent) => {
		await setProductCommand('abc', 'storage', true, { yes: true });
		assert.equal((sent[0] as { confirmOpenTables?: boolean }).confirmOpenTables, undefined);
	});
});
