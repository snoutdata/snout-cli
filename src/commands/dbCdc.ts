/**
 * `snoutdata db cdc …`: change data capture (482), a login of its own that Debezium and other
 * logical replication clients stream a project's changes with.
 *
 *   snoutdata db cdc [status]                  on or off, how to connect, each slot
 *   snoutdata db cdc enable [--wal-keep 20GB]  on, and the login's password, once
 *   snoutdata db cdc password                  a new password; the old one stops
 *   snoutdata db cdc wal-keep 20GB             how much change log a client that fell behind may hold
 *   snoutdata db cdc disable [--drop-slots]    the login goes; its slots stay unless dropped
 *
 * All go through `cloud-project-cdc`, which decides (reading needs Infrastructure read, the rest Full
 * access or the owner) and refuses in words. The password alone is on stdout, so it can be piped into a
 * secret store; everything else a person reads is on stderr.
 */

import { call } from '../api.js';
import { UsageError } from '../args.js';
import { dim, emit, relative, say, table, warn } from '../output.js';

export interface CdcSlot {
	name: string;
	active: boolean;
	lost: boolean;
	retainedBytes: number | null;
	inactiveSince: string | null;
	readAt: string;
}

export interface Cdc {
	ref: string;
	enabled: boolean;
	available: boolean;
	reason: string | null;
	walKeepMb: number;
	maxWalKeepMb: number;
	maxSlots: number;
	slotPrefix: string;
	connection: { host: string; port: number; database: string; user: string; sslmode: string } | null;
	slots: CdcSlot[];
	/** Why a change of the project's size waits for a slot, or was given up over one. Absent from an older control plane. */
	resizeNotice?: string | null;
}

export type CdcAsk =
	| { action: 'status' }
	| { action: 'enable'; walKeepMb?: number }
	| { action: 'password' }
	| { action: 'wal-keep'; walKeepMb: number }
	| { action: 'disable'; dropSlots: boolean };

/** `20GB`, `512MB` or `20gb` in MB, counted in 1024s as Postgres does. A bare number is refused: of what? */
export function parseSize(text: string): number {
	const found = /^(\d{1,7})\s*(MB|GB|TB)$/i.exec(text.trim());
	const mb = found ? Number(found[1]) * { MB: 1, GB: 1024, TB: 1024 * 1024 }[found[2]!.toUpperCase() as 'MB' | 'GB' | 'TB'] : 0;
	if (mb <= 0) {
		throw new UsageError(`"${text}" is not a size. Say it with its unit, such as 20GB`);
	}
	return mb;
}

/** A size as a person says it: whole GB when it is, else MB or one decimal. */
export function sizeWords(mb: number): string {
	return mb < 1024 ? `${Math.round(mb)} MB` : `${Number((mb / 1024).toFixed(1))} GB`;
}

/** What the words after `db cdc` ask for, checked before anything is sent. */
export function parseCdc(words: readonly string[], flags: { walKeep?: string | undefined; dropSlots?: boolean }): CdcAsk {
	const [verb = 'status', target, ...extra] = words;
	if (extra.length > 0 || (target !== undefined && verb !== 'wal-keep')) {
		throw new UsageError(`db cdc ${verb} takes ${verb === 'wal-keep' ? 'one size' : 'no argument'}`);
	}
	if (flags.walKeep !== undefined && verb !== 'enable') {
		throw new UsageError('--wal-keep is for db cdc enable. Later: db cdc wal-keep 20GB');
	}
	if (flags.dropSlots && verb !== 'disable') {
		throw new UsageError('--drop-slots is for db cdc disable');
	}
	switch (verb) {
		case 'status':
		case 'password':
			return { action: verb };
		case 'enable':
			return { action: 'enable', ...(flags.walKeep === undefined ? {} : { walKeepMb: parseSize(flags.walKeep) }) };
		case 'wal-keep':
			if (!target) {
				throw new UsageError('db cdc wal-keep needs a size: db cdc wal-keep 20GB');
			}
			return { action: 'wal-keep', walKeepMb: parseSize(target) };
		case 'disable':
			return { action: 'disable', dropSlots: flags.dropSlots === true };
		default:
			throw new UsageError(`unknown command: db cdc ${verb}. db cdc status|enable|password|wal-keep|disable`);
	}
}

export async function cdcCommand(ref: string, words: readonly string[], flags: { walKeep?: string | undefined; dropSlots?: boolean }): Promise<void> {
	const ask = parseCdc(words, flags);
	const { cdc, password, appliesIn } = await call<{ cdc: Cdc; password?: string; appliesIn?: string }>('cloud-project-cdc', { ref, ...ask });
	emit({ ...cdc, ...(password === undefined ? {} : { password }), ...(appliesIn === undefined ? {} : { appliesIn }) }, () => {
		if (password !== undefined) {
			process.stdout.write(`${password}\n`);
			say(`The password for user ${cdc.connection?.user ?? `${ref}_cdc`}, shown this once. It works ${appliesIn ?? 'in a few seconds'}.`);
		}
		for (const line of statusLines(cdc)) {
			say(line);
		}
		if (cdc.slots.length > 0) {
			process.stdout.write(`${slotTable(cdc)}\n`);
		}
	});
	for (const caution of [cdc.resizeNotice, slotWarning(cdc)]) {
		if (!caution) {
			continue;
		}
		// Not commentary: a stream that has to start over, or change log nobody will read. Under --quiet too.
		warn(caution);
	}
}

export function statusLines(cdc: Cdc): string[] {
	if (!cdc.enabled || !cdc.connection) {
		return [
			`Change data capture is off for ${cdc.ref}.`,
			...(cdc.reason ? [`${cdc.reason}.`] : [dim('Turn it on with: snoutdata db cdc enable')])
		];
	}
	const { host, port, database, user, sslmode } = cdc.connection;
	return [
		`Change data capture is on for ${cdc.ref}.`,
		`  host ${host}  port ${port}  database ${database}  user ${user}  sslmode ${sslmode}`,
		`  Up to ${cdc.maxSlots} slots, each named ${cdc.slotPrefix}…, over the pgoutput plugin.`,
		`  A client that falls behind may hold ${sizeWords(cdc.walKeepMb)} of change log (up to ${sizeWords(cdc.maxWalKeepMb)} for this project).`,
		...(cdc.slots.length === 0 ? [dim('  No slot yet: the client makes its own when it first connects.')] : [])
	];
}

/** What the slots need somebody to do, or null. */
export function slotWarning(cdc: Pick<Cdc, 'ref' | 'enabled' | 'slots'>): string | null {
	const lost = cdc.slots.filter((slot) => slot.lost).map((slot) => slot.name);
	if (lost.length > 0) {
		return `${lost.join(', ')} fell further behind than the change log kept, so ${lost.length === 1 ? 'it' : 'each'} can no longer be read. Drop it and let the client take a new snapshot.`;
	}
	if (!cdc.enabled && cdc.slots.length > 0) {
		return `${cdc.slots.map((slot) => slot.name).join(', ')} still hold change log with nobody to read it. Drop them with: snoutdata db cdc disable --drop-slots`;
	}
	return null;
}

function slotTable(cdc: Cdc): string {
	return table([
		['SLOT', 'READER', 'HOLDS', 'READ AT'],
		...cdc.slots.map((slot) => [
			slot.name,
			slot.lost ? 'lost' : slot.active ? 'connected' : slot.inactiveSince ? `none since ${relative(slot.inactiveSince)}` : 'none',
			slot.retainedBytes === null ? '' : `${sizeWords(slot.retainedBytes / 1048576)} of ${sizeWords(cdc.walKeepMb)}`,
			relative(slot.readAt)
		])
	]);
}
