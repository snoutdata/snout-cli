/**
 * Why a project refuses writes, in words. Its own storage limit is the owner's to put right; a shared
 * server's disk is ours, with nothing for the owner to do; a server of their own is filled by their
 * data, so the ways out are theirs again. The control plane says which (`readOnlyReason`), and one that
 * does not say it yet only ever meant the storage limit here.
 */

export type ReadOnlyReason = 'storage-limit' | 'shared-server-disk' | 'own-server-disk' | 'lifting';

const LOW_DISK_DOCS = 'https://docs.snoutdata.com/cloud/limits#when-the-servers-disk-is-nearly-full';
const OURS = 'That is on us: we have been alerted and will make room. You don\'t need to do anything.';
const THEIRS = `It is your own server, so your data fills it: delete rows or drop tables you don't need, or choose a larger server size if there is one. How: ${LOW_DISK_DOCS}`;

export interface ReadOnlyProject {
	readonly ref: string;
	readonly readOnly: boolean;
	readonly readOnlyPending: boolean;
	readonly readOnlyReason?: ReadOnlyReason | null;
}

/** The line on stderr beside a connection string; null when the project takes writes and is not about to stop. */
export function readOnlyWarning(project: ReadOnlyProject): string | null {
	if (!project.readOnly && !project.readOnlyPending) {
		return null;
	}
	const works = project.readOnly ? ' Reading works; writing does not.' : '';
	const state = `${project.ref} is ${project.readOnly ? 'read-only' : 'about to become read-only'}`;
	switch (project.readOnlyReason) {
		case 'shared-server-disk':
			return `${state} for now: its server is low on disk space.${works} ${OURS}`;
		case 'own-server-disk':
			return `${state}: its server is low on disk space.${works} ${THEIRS}`;
		case 'lifting':
			return `${state}, but what caused it is over: writing works again in about a minute.`;
		case null:
			return `${state}.${works}`;
		default:
			return project.readOnly
				? `${state}: it is over the storage limit on your plan.${works}`
				: `${state}: it has grown past the storage limit on your plan.`;
	}
}

/** Why a restore into it is refused before it starts. */
export function restoreIntoReadOnly(reason: ReadOnlyReason | null | undefined): string {
	const partWay = 'A restore would fail part way.';
	switch (reason) {
		case 'shared-server-disk':
			return `this project refuses writes for now, because its server is low on disk space. ${partWay} ${OURS} Try again later.`;
		case 'own-server-disk':
			return `this project refuses writes, because its server is low on disk space. ${partWay} ${THEIRS}`;
		case 'lifting':
			return `this project is read-only for another minute or so. ${partWay} Try again then.`;
		case null:
			return `this project is read-only, so it refuses writes. ${partWay} Try again in a minute.`;
		default:
			return `this project is over its plan's storage limit, so it refuses writes. ${partWay} Delete some rows or change plan first.`;
	}
}

/** `usage`'s line for a project that is read-only while its size is under its limit. */
export function readOnlyBesideUsage(reason: ReadOnlyReason | null | undefined): string {
	switch (reason) {
		case 'shared-server-disk':
			return `Read-only for now, not because of its size: its server is low on disk space. ${OURS}`;
		case 'own-server-disk':
			return `Read-only, not because of the limit: its server is low on disk space. ${THEIRS}`;
		case 'lifting':
			return 'Read-only for another minute or so: what caused it is over.';
		default:
			return 'This project is currently read-only.';
	}
}
