/** `db cdc`: the words and sizes are checked before anything is sent, and a slot that needs somebody is said. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import { parseCdc, parseSize, sizeWords, slotWarning, statusLines, type Cdc, type CdcSlot } from './dbCdc.js';

test('the words are checked before anything is sent', () => {
	assert.deepEqual(parseCdc([], {}), { action: 'status' });
	assert.deepEqual(parseCdc(['enable'], {}), { action: 'enable' });
	assert.deepEqual(parseCdc(['enable'], { walKeep: '20GB' }), { action: 'enable', walKeepMb: 20480 });
	assert.deepEqual(parseCdc(['password'], {}), { action: 'password' });
	assert.deepEqual(parseCdc(['wal-keep', '4gb'], {}), { action: 'wal-keep', walKeepMb: 4096 });
	// The slots stay unless it is said: dropped, a client has to start over.
	assert.deepEqual(parseCdc(['disable'], {}), { action: 'disable', dropSlots: false });
	assert.deepEqual(parseCdc(['disable'], { dropSlots: true }), { action: 'disable', dropSlots: true });
	for (const [words, flags] of [
		[['on'], {}],
		[['wal-keep'], {}],
		[['wal-keep', '20'], {}],
		[['wal-keep', '4GB', 'x'], {}],
		[['enable', '20GB'], {}],
		[['password'], { walKeep: '20GB' }],
		[['enable'], { dropSlots: true }]
	] as const) {
		assert.throws(() => parseCdc(words, flags), UsageError, words.join(' '));
	}
});

test('a size is read with its unit and said back as a person says it', () => {
	assert.equal(parseSize('512MB'), 512);
	assert.equal(parseSize('1 TB'), 1048576);
	assert.throws(() => parseSize('0GB'), UsageError);
	assert.throws(() => parseSize('1.5GB'), UsageError);
	assert.equal(sizeWords(20480), '20 GB');
	assert.equal(sizeWords(21217), '20.7 GB');
	assert.equal(sizeWords(3.2), '3 MB');
});

const slot = (over: Partial<CdcSlot> = {}): CdcSlot => ({ name: 'cdc_debezium', active: true, lost: false, retainedBytes: 1048576, inactiveSince: null, readAt: '2026-12-14T00:00:00Z', ...over });
const cdc = (over: Partial<Cdc> = {}): Cdc => ({
	ref: 'abc',
	enabled: true,
	available: true,
	reason: null,
	walKeepMb: 20480,
	maxWalKeepMb: 21217,
	maxSlots: 3,
	slotPrefix: 'cdc_',
	connection: { host: 'abc.db.snoutdata.com', port: 5432, database: 'abc', user: 'abc_cdc', sslmode: 'require' },
	slots: [],
	...over
});

test('on says how to connect; off says why it cannot be turned on', () => {
	const on = statusLines(cdc()).join('\n');
	assert.match(on, /abc\.db\.snoutdata\.com/);
	assert.match(on, /user abc_cdc/);
	assert.match(on, /20 GB of change log \(up to 20\.7 GB/);
	const off = statusLines(cdc({ enabled: false, connection: null, available: false, reason: 'It needs a replica' })).join('\n');
	assert.match(off, /off for abc/);
	assert.match(off, /It needs a replica\./);
});

test('a lost slot, and slots kept after it was turned off, are warned about', () => {
	assert.equal(slotWarning(cdc({ slots: [slot()] })), null);
	assert.match(slotWarning(cdc({ slots: [slot({ lost: true })] })) ?? '', /cdc_debezium fell further behind/);
	assert.match(slotWarning(cdc({ enabled: false, slots: [slot({ active: false })] })) ?? '', /--drop-slots/);
});
