/**
 * `snoutdata db pool [transaction|session]`: how a project's connections reach its database (364).
 * `snoutdata db pool clients [N|default]`: how many clients may connect at once (467).
 * `cloud-project-pool` decides who may read and change them.
 */
import { call } from '../api.js';
import { emit, say } from '../output.js';
import { UsageError } from '../args.js';

interface PoolClients {
	/** What applies now. */
	value: number;
	/** The project's own number, or null for the default. */
	set: number | null;
	default: number;
	/** The most it may set on its plan. */
	ceiling: number;
}

interface ProjectPool {
	ref: string;
	mode: 'transaction' | 'session';
	cluster: boolean;
	/** Absent from a control plane older than 467. */
	clients?: PoolClients;
	outcome?: 'changed' | 'unchanged';
}

/** What a `db pool` line asks for. */
export type PoolRequest =
	| { kind: 'read' }
	| { kind: 'mode'; mode: 'transaction' | 'session' }
	| { kind: 'clients'; clients: number | null };

/** What this mode means, in a sentence. */
export function poolLine(pool: Pick<ProjectPool, 'ref' | 'mode'>): string {
	return pool.mode === 'transaction'
		? `${pool.ref}: transaction mode. Clients share the project's pool, and hold a database connection only during a transaction.`
		: `${pool.ref}: session mode. Each client has a database connection of its own for as long as it is connected.`;
}

/** How many clients may connect, and where that number comes from. */
export function clientsLine(clients: PoolClients): string {
	const from = clients.set === null
		? `the default for this project's size`
		: `set for this project; the default is ${clients.default.toLocaleString('en-US')}`;
	return `Up to ${clients.value.toLocaleString('en-US')} clients connected at once (${from}, at most ${clients.ceiling.toLocaleString('en-US')} on this plan).`;
}

/** The request on the line, or a usage error. */
export function parsePool(words: readonly string[]): PoolRequest {
	const [first, ...rest] = words;
	if (first === undefined) {
		return { kind: 'read' };
	}
	if (first === 'clients') {
		const [value, ...extra] = rest;
		if (value === undefined || extra.length > 0) {
			throw new UsageError('db pool clients takes a number, or default');
		}
		if (value === 'default') {
			return { kind: 'clients', clients: null };
		}
		const count = Number(value.replace(/,/g, ''));
		if (!/^\d[\d,]*$/.test(value) || !Number.isInteger(count)) {
			throw new UsageError('db pool clients takes a whole number, such as 1500, or default');
		}
		return { kind: 'clients', clients: count };
	}
	if (rest.length > 0 || (first !== 'transaction' && first !== 'session')) {
		throw new UsageError('db pool takes transaction, session or clients N, or nothing to read it');
	}
	return { kind: 'mode', mode: first };
}

export async function poolCommand(ref: string, words: readonly string[]): Promise<void> {
	const request = parsePool(words);
	const body = request.kind === 'mode'
		? { ref, mode: request.mode }
		: request.kind === 'clients'
			? { ref, clients: request.clients }
			: { ref };
	const result = await call<ProjectPool>('cloud-project-pool', body);
	emit(result, () => {
		if (request.kind !== 'clients') {
			say(poolLine(result));
		}
		if (result.clients) {
			say(clientsLine(result.clients));
		}
		if (request.kind === 'clients' && result.outcome === 'changed' && result.cluster) {
			say(`The router restarts once to take it, and its clients reconnect.`);
		}
	});
}
