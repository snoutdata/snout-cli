import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readOnlyBesideUsage, readOnlyWarning, restoreIntoReadOnly, type ReadOnlyReason } from './readOnly.js';
import { restoreVerdict } from './restore.js';

const locked = { ref: 'a1', readOnly: true, readOnlyPending: false };
const soon = { ref: 'a1', readOnly: false, readOnlyPending: true };
const DISK: ReadOnlyReason[] = ['shared-server-disk', 'own-server-disk'];

test('a project that takes writes says nothing', () => {
	assert.equal(readOnlyWarning({ ref: 'a1', readOnly: false, readOnlyPending: false, readOnlyReason: null }), null);
});

test('over the storage limit says so, and so does a control plane that gives no reason', () => {
	for (const reason of ['storage-limit', undefined] as const) {
		assert.equal(readOnlyWarning({ ...locked, readOnlyReason: reason }), 'a1 is read-only: it is over the storage limit on your plan. Reading works; writing does not.');
		assert.equal(readOnlyWarning({ ...soon, readOnlyReason: reason }), 'a1 is about to become read-only: it has grown past the storage limit on your plan.');
		assert.match(restoreIntoReadOnly(reason), /over its plan's storage limit.*Delete some rows or change plan first/);
	}
});

test('only the storage limit is ever blamed on the plan', () => {
	for (const reason of [...DISK, 'lifting', null] as const) {
		for (const said of [readOnlyWarning({ ...locked, readOnlyReason: reason })!, readOnlyWarning({ ...soon, readOnlyReason: reason })!, restoreIntoReadOnly(reason), readOnlyBesideUsage(reason)]) {
			assert.doesNotMatch(said, /plan|storage limit|undefined|null/, `${reason}: ${said}`);
		}
	}
});

test('a shared server\'s disk asks nothing of the owner; their own says what they can do', () => {
	for (const say of [(r: ReadOnlyReason) => readOnlyWarning({ ...locked, readOnlyReason: r })!, restoreIntoReadOnly, readOnlyBesideUsage]) {
		assert.match(say('shared-server-disk'), /low on disk space.*That is on us: we have been alerted and will make room\. You don't need to do anything\./);
		assert.doesNotMatch(say('shared-server-disk'), /delete/);
		assert.match(say('own-server-disk'), /low on disk space.*delete rows or drop tables.*larger server size.*when-the-servers-disk-is-nearly-full/);
	}
});

test('a restore into it is refused with its own reason, before anything else', () => {
	const verdict = restoreVerdict('unknown', { existingTables: 3, readOnly: true, readOnlyReason: 'shared-server-disk' });
	assert.equal(!verdict.ok && verdict.code, 'read-only');
	assert.match(!verdict.ok ? verdict.reason : '', /low on disk space/);
});
