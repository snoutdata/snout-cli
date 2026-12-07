import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clientsLine, parsePool, poolLine } from './dbPool.js';

test('db pool takes a mode, or nothing to read it', () => {
	assert.deepEqual(parsePool([]), { kind: 'read' });
	assert.deepEqual(parsePool(['session']), { kind: 'mode', mode: 'session' });
	assert.deepEqual(parsePool(['transaction']), { kind: 'mode', mode: 'transaction' });
	assert.throws(() => parsePool(['statement']));
	assert.throws(() => parsePool(['session', 'now']));
});

test('db pool clients takes a number or default', () => {
	assert.deepEqual(parsePool(['clients', '1500']), { kind: 'clients', clients: 1500 });
	assert.deepEqual(parsePool(['clients', '1,500']), { kind: 'clients', clients: 1500 });
	assert.deepEqual(parsePool(['clients', 'default']), { kind: 'clients', clients: null });
	assert.throws(() => parsePool(['clients']));
	assert.throws(() => parsePool(['clients', '15.5']));
	assert.throws(() => parsePool(['clients', '-3']));
	assert.throws(() => parsePool(['clients', 'many']));
	assert.throws(() => parsePool(['clients', '1500', 'now']));
});

test('it says what each mode means', () => {
	assert.match(poolLine({ ref: 'r', mode: 'transaction' }), /share the project's pool/);
	assert.match(poolLine({ ref: 'r', mode: 'session' }), /of its own/);
});

test('it says how many clients may connect, and where the number comes from', () => {
	assert.equal(
		clientsLine({ value: 725, set: null, default: 725, ceiling: 5000 }),
		'Up to 725 clients connected at once (the default for this project\'s size, at most 5,000 on this plan).'
	);
	assert.equal(
		clientsLine({ value: 1500, set: 1500, default: 725, ceiling: 5000 }),
		'Up to 1,500 clients connected at once (set for this project; the default is 725, at most 5,000 on this plan).'
	);
});
