/**
 * The contract, asserted.
 *
 * `README.md` has always promised an agent that `--json` puts exactly one JSON value on
 * stdout. That was true on the success path and false on every failure path, and nothing
 * noticed for the life of the CLI, because the only way to notice is to run a command that
 * fails and read stdout rather than the terminal. So: these tests.
 *
 * The end-to-end half runs the built CLI as a subprocess with a deliberately broken
 * environment. It is the only place in this repo that asserts what a *shell* sees, which
 * is the thing an agent actually consumes.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { CliFailure, EXIT, codeForStatus, codeForThrown, missingFile, type FailureCode } from './failure.js';

test('every code has an exit code, and none of them is zero', () => {
	const codes: FailureCode[] = [
		'usage',
		'not-signed-in',
		'forbidden',
		'not-found',
		'not-ready',
		'conflict',
		'quota',
		'network',
		'timeout',
		'tool-missing',
		'server',
		'outdated',
		'no-capacity',
		'failed'
	];
	for (const code of codes) {
		const exit = EXIT[code];
		assert.equal(typeof exit, 'number', `${code} has no exit code`);
		assert.notEqual(exit, 0, `${code} exits 0, so a shell would read a failure as success`);
	}
});

test('the codes the README documents keep the numbers it documents', () => {
	// 0-4 predate this file. A script somebody already wrote checks them, and changing
	// what they mean would be a silent breakage rather than a visible one.
	assert.equal(EXIT.ok, 0);
	assert.equal(EXIT.failed, 1);
	assert.equal(EXIT.usage, 2);
	assert.equal(EXIT['not-signed-in'], 3);
	assert.equal(EXIT['not-ready'], 4);
	assert.equal(EXIT['tool-missing'], 127);
});

test('an HTTP status becomes something worth branching on', () => {
	assert.equal(codeForStatus(403), 'forbidden');
	assert.equal(codeForStatus(404), 'not-found');
	assert.equal(codeForStatus(409), 'conflict');
	assert.equal(codeForStatus(429), 'quota');
	assert.equal(codeForStatus(503, 'provider_billing'), 'quota');
	assert.equal(codeForStatus(503), 'not-ready');
	// The AI gateway's 503s: a refused credential is never "ask again shortly".
	assert.equal(codeForStatus(503, 'provider_auth'), 'server');
	assert.equal(codeForStatus(503, 'upstream_error'), 'server');
	assert.equal(codeForStatus(503, 'timeout'), 'timeout');
	assert.equal(codeForStatus(503, 'service_unreachable'), 'not-ready');
	assert.equal(codeForStatus(500), 'server');
	// Not a bucket for everything unrecognised: a 418 is a failure, not a server fault.
	assert.equal(codeForStatus(418), 'failed');
});

test('a full region is not "ask again shortly"', () => {
	// The control plane answers a create it cannot place with 503 and code `no-capacity`.
	// Read by status alone that was `not-ready`, exit 4, the one exit the contract says to
	// retry, so a script obeying it polled a full region in a loop.
	assert.equal(codeForStatus(503, 'no-capacity'), 'no-capacity');
	assert.equal(EXIT['no-capacity'], 12);
	assert.notEqual(EXIT['no-capacity'], EXIT['not-ready']);
	// A 503 without a code we know stays what it was.
	assert.equal(codeForStatus(503, null), 'not-ready');
	assert.equal(codeForStatus(503, 'something-new'), 'not-ready');
	// A region that does not exist at all is a usage error, never "full, try later".
	assert.equal(codeForStatus(400, 'region'), 'usage');
	assert.equal(codeForStatus(400, null), 'failed');
	// No exit code is shared by two failure codes, except `server`, which is 1 on purpose.
	const taken = new Map<number, string>();
	for (const [code, exit] of Object.entries(EXIT)) {
		if (code === 'server') {
			continue;
		}
		assert.equal(taken.get(exit), undefined, `${code} and ${taken.get(exit)} both exit ${exit}`);
		taken.set(exit, code);
	}
});

test('the server\'s code survives a refused call', async () => {
	const { ApiError, call } = await import('./api.js');
	const realFetch = globalThis.fetch;
	const realToken = process.env.SNOUTDATA_ACCESS_TOKEN;
	process.env.SNOUTDATA_ACCESS_TOKEN = 'sdt_test';
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ code: 'no-capacity', error: 'us-west-2 is full right now.' }), { status: 503 });
	try {
		const thrown = await call('cloud-project-create', { name: 'x' }).catch((error: unknown) => error);
		assert.ok(thrown instanceof ApiError, 'a refused call did not throw an ApiError');
		assert.equal(thrown.status, 503);
		assert.equal(thrown.serverCode, 'no-capacity');
		assert.equal(thrown.message, 'us-west-2 is full right now.');
		assert.equal(codeForStatus(thrown.status, thrown.serverCode), 'no-capacity');
	} finally {
		globalThis.fetch = realFetch;
		if (realToken === undefined) {
			delete process.env.SNOUTDATA_ACCESS_TOKEN;
		} else {
			process.env.SNOUTDATA_ACCESS_TOKEN = realToken;
		}
	}
});

test('a dead network is told apart from a bug of ours', () => {
	// Node reports every connection problem as a bare `TypeError: fetch failed` with the
	// real reason on `cause`, which is why this arrived as exit 1 like any other throw.
	const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
	assert.equal(codeForThrown(refused), 'network');
	const dns = new TypeError('fetch failed', { cause: Object.assign(new Error('lookup'), { code: 'ENOTFOUND' }) });
	assert.equal(codeForThrown(dns), 'network');
	// An expired certificate is the network too, as far as what a caller should do.
	const tls = new TypeError('fetch failed', { cause: Object.assign(new Error('tls'), { code: 'CERT_HAS_EXPIRED' }) });
	assert.equal(codeForThrown(tls), 'network');
	// A real bug is not.
	assert.equal(codeForThrown(new TypeError('x is not a function')), 'failed');
});

test('a failure carries its details, so a refusal can say what it refused', () => {
	const failure = new CliFailure('conflict', 'they do not agree', { problems: [{ code: 'changed' }] });
	assert.equal(failure.code, 'conflict');
	assert.equal(failure.exitCode, EXIT.conflict);
	assert.deepEqual(failure.details, { problems: [{ code: 'changed' }] });
});

// ---------------------------------------------------------------------------
// End to end: what a shell actually sees.
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
// The compiled test sits BESIDE the compiled entry point (`out/failure.test.js` and
// `out/main.js`), which is how `npm test` runs them.
const entry = join(here, 'main.js');

/** Run the built CLI and return what each stream got, plus the code. */
function run(args: readonly string[], env: NodeJS.ProcessEnv = {}): { code: number; stdout: string; stderr: string } {
	try {
		const stdout = execFileSync(process.execPath, [entry, ...args], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			env: { ...process.env, NO_COLOR: '1', ...env }
		});
		return { code: 0, stdout, stderr: '' };
	} catch (error) {
		const spawned = error as { status?: number; stdout?: string; stderr?: string };
		return { code: spawned.status ?? -1, stdout: spawned.stdout ?? '', stderr: spawned.stderr ?? '' };
	}
}

const built = existsSync(entry);

test('a failure under --json puts a code on stdout, not an empty stream', { skip: built ? false : 'run npm test, which builds first' }, () => {
	// No credential anywhere: the CLI cannot possibly succeed, which is the point.
	const result = run(['whoami', '--json'], { SNOUTDATA_ACCESS_TOKEN: '', HOME: here, USERPROFILE: here });
	assert.notEqual(result.code, 0, 'a command with no credential exited 0');
	assert.notEqual(result.stdout.trim(), '', 'stdout was EMPTY on a failure: this is the bug this file exists for');
	const parsed = JSON.parse(result.stdout) as { ok: boolean; code: string; error: string };
	assert.equal(parsed.ok, false);
	assert.equal(typeof parsed.code, 'string');
	assert.ok(parsed.code.length > 0, 'a failure with no code is a failure a program cannot branch on');
	assert.ok(parsed.error.length > 0, 'a failure with no sentence is one a person cannot read');
});

test('an unknown flag is refused rather than ignored', { skip: built ? false : 'run npm test, which builds first' }, () => {
	// Eight flags used to parse and do nothing, `--yes` among them, which is exactly the
	// one a script author reaches for and assumes has confirmed something.
	for (const flag of ['--password', '--output', '--nonsense']) {
		const result = run(['whoami', flag, 'x']);
		assert.equal(result.code, EXIT.usage, `${flag} did not exit ${EXIT.usage}`);
		assert.match(result.stderr, /unknown option/, `${flag} was accepted`);
	}
	// `shards` reads these two (its confirmation, a router's admin token); everywhere else they
	// are still refused, with a sentence that says where they belong.
	for (const flag of ['--yes', '--token']) {
		const result = run(['whoami', flag, 'x']);
		assert.equal(result.code, EXIT.usage, `${flag} did not exit ${EXIT.usage}`);
		assert.match(result.stderr, /only for snoutdata cluster/, `${flag} was accepted`);
	}
});

test('asking for help is not an error, and answers in JSON when asked to', { skip: built ? false : 'run npm test, which builds first' }, () => {
	const plain = run(['--help']);
	assert.equal(plain.code, 0, '--help exited non-zero, so `snoutdata --help || exit` fails a script reading the help');

	const asJson = run(['--help', '--json']);
	assert.equal(asJson.code, 0);
	const parsed = JSON.parse(asJson.stdout) as { commands: { name: string }[] };
	assert.ok(Array.isArray(parsed.commands), 'the command list is not machine-readable');
	const names = parsed.commands.map((one) => one.name);
	for (const expected of ['init', 'db push', 'db export', 'usage', 'mcp']) {
		assert.ok(names.includes(expected), `${expected} is missing from the machine-readable help`);
	}
	// Database sign-in is live, so both helps offer it.
	assert.match(plain.stdout, /db access/, 'the help does not offer database sign-in');
	for (const expected of ['db access', 'db access grant', 'db access revoke']) {
		assert.ok(names.includes(expected), `${expected} is missing from the machine-readable help`);
	}
});

test('running with no arguments at all is still a usage error', { skip: built ? false : 'run npm test, which builds first' }, () => {
	assert.equal(run([]).code, EXIT.usage);
});

test('with no human, the ladder is never climbed and the message names the token', { skip: built ? false : 'run npm test, which builds first' }, () => {
	// The no-prompt rule, end to end and at the level that matters: a command with no credential must fail
	// in milliseconds rather than stopping to ask something nobody can answer. If a rung
	// ever escapes the gate, this test hangs, which is the correct way to find out.
	const started = Date.now();
	const result = run(['projects', 'list', '--json'], {
		SNOUTDATA_ACCESS_TOKEN: '',
		HOME: here,
		USERPROFILE: here,
		SNOUTDATA_NO_INTERACTIVE: '1'
	});
	assert.equal(result.code, EXIT['not-signed-in'], 'a credential-less run did not exit not-signed-in');
	assert.ok(Date.now() - started < 15_000, 'it waited, which means a rung asked something nobody could answer');
	const parsed = JSON.parse(result.stdout) as { code: string; error: string };
	assert.equal(parsed.code, 'not-signed-in');
	// The advice has to be the thing that works HERE. "Run snoutdata login" tells a script
	// to open a browser, which is the one thing it cannot do.
	assert.match(parsed.error, /SNOUTDATA_ACCESS_TOKEN/);
	assert.match(parsed.error, /nothing was asked/);
});

test('help for one command answers about that command, not the whole manual', { skip: built ? false : 'run npm test, which builds first' }, () => {
	const result = run(['projects', '--help']);
	assert.equal(result.code, 0);
	assert.match(result.stdout, /projects create/);
	// The thing it used to do: print everything, which is the answer to a different
	// question and buries the five lines somebody wanted.
	assert.doesNotMatch(result.stdout, /snoutdata db push/, 'group help printed the whole manual');

	const asJson = run(['db', '--help', '--json']);
	const parsed = JSON.parse(asJson.stdout) as { commands: { name: string }[] };
	assert.ok(parsed.commands.every((one) => one.name.startsWith('db')), 'db --help returned commands that are not db');
	assert.ok(parsed.commands.length >= 5);
});

test('a file the person named that is not there is a sentence about that file, not Node\'s errno', async () => {
	const { readFile } = await import('node:fs/promises');
	const error = await readFile('definitely-not-here.json').catch((thrown: unknown) => thrown);
	assert.match(missingFile(error) ?? '', /^no file at .*definitely-not-here\.json$/);
	// A program that is not installed is a different failure, with its own sentence elsewhere.
	assert.equal(missingFile(Object.assign(new Error('spawn psql ENOENT'), { code: 'ENOENT', syscall: 'spawn', path: 'psql' })), null);
	assert.equal(missingFile(new TypeError('fetch failed')), null);
});

test('a refusal is a sentence, never a page of markup', async () => {
	const { errorSentence, unreadableAnswer } = await import('./api.js');
	assert.equal(errorSentence({ error: 'Push is off.' }), 'Push is off.');
	// A project door's own refusal is {message, hint}, and read as `error` alone it was "404 Not Found".
	assert.equal(
		errorSentence({ message: 'This project is starting up and was not ready in time.', hint: 'Try again in a few seconds.' }),
		'This project is starting up and was not ready in time. Try again in a few seconds.'
	);
	assert.equal(errorSentence({}), null);
	const html = unreadableAnswer(502, 'Bad Gateway', '<!DOCTYPE html>\n<html><head><title>502</title></head></html>');
	assert.ok(!html.includes('<'), html);
	assert.match(html, /502 Bad Gateway/);
	assert.equal(unreadableAnswer(500, '', 'plain words'), 'plain words');
	// 17.4: Cloudflare's "<none>" is not words, and the host and ray id are named.
	assert.equal(
		unreadableAnswer(520, '<none>', '', { host: 'accounts.snoutdata.com', ray: '8f00aa-SJC' }),
		'SnoutData Cloud answered 520 with no message (accounts.snoutdata.com, ray 8f00aa-SJC). Try again in a minute.'
	);
});

test("the server's code is read at the top of the body, or inside the AI gateway's error object", async () => {
	const { serverCodeOf } = await import('./api.js');
	assert.equal(serverCodeOf({ error: 'Region is full.', code: 'no-capacity' }), 'no-capacity');
	assert.equal(serverCodeOf({ error: { message: 'openai refused this credential', type: 'api_error', code: 'provider_auth' } }), 'provider_auth');
	assert.equal(serverCodeOf({ error: 'no code here' }), null);
	assert.equal(serverCodeOf('error code: 502'), null);
	assert.equal(serverCodeOf(null), null);
});
