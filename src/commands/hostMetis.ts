/**
 * `snoutdata projects host-metis [ref] [--on|--off] [--yes]`: whether a dedicated project's own servers
 * run its Metis and decide for it.
 *
 * The dashboard's Host Metis switch (Scaling, Instance Scale), by the same Snout Function,
 * `cloud-project-autoscale`. Without a flag it prints where it stands and, while it is off, each check.
 * With one it prints what will happen, asks (or takes --yes), then asks the control plane, which checks
 * again and refuses in words.
 */
import { createInterface } from 'node:readline/promises';
import { call } from '../api.js';
import { UsageError } from '../args.js';
import { CliFailure } from '../failure.js';
import { canAsk } from '../interactive.js';
import { emit, say } from '../output.js';

interface Check {
	check: string;
	ok: boolean;
	have?: number;
	max?: number;
	need?: number;
	freeMb?: number | null;
	needMb?: number;
	freePct?: number | null;
	needPct?: number;
	why?: string;
}

export interface HostMetisAnswer {
	open: boolean;
	stage: string;
	error: string | null;
	minInstances: number;
	instances: number;
	addsServers: number;
	checks: Check[];
}

const ON_STAGES = ['servers', 'witness', 'standby', 'members'];

export const HOST_METIS_SAYS = {
	notHere: 'Host Metis is for projects on dedicated servers, and is not available for this one.',
	stage: (ref: string, stage: string) =>
		stage === 'on'
			? `${ref}: Host Metis is on. Its own servers decide for it.`
			: stage === 'off'
				? `${ref}: Host Metis is off.`
				: ON_STAGES.includes(stage)
					? `${ref}: moving to its own servers (${stage}). It keeps running.`
					: `${ref}: returning to SnoutData (${stage}). It keeps running.`,
	error: (why: string) => `The last try was undone: ${why}`,
	both: '--on and --off together: pass one',
	already: (ref: string, on: boolean) => `${ref}: Host Metis is already ${on ? 'on, or on its way' : 'off, or on its way'}. Nothing was changed.`,
	cannot: 'Host Metis cannot be turned on yet:',
	willOn: (a: HostMetisAnswer) => [
		`The project will always run at least ${a.minInstances} instances, until this is turned off.`,
		...(a.addsServers > 0 ? [`This adds ${a.addsServers === 1 ? '1 server' : `${a.addsServers} servers`} to the project.`] : []),
		'Control of its instances and of database failover moves from SnoutData to its own servers.',
		'Data nodes cannot be added while it is on.',
		'It takes a few minutes. Expect a short interruption while it moves.'
	],
	willOff: (a: HostMetisAnswer) => [
		'Control returns from its own servers to SnoutData.',
		`All ${a.instances} instances keep running; after this you can choose 2.`,
		'It takes a few minutes. The project keeps running.'
	],
	ask: (ref: string, on: boolean) => `Turn Host Metis ${on ? 'on' : 'off'} for ${ref}?`,
	noAsk: 'this moves who decides for the project, and nothing was asked: pass --yes to do it',
	declined: 'Not changed. Nothing was changed.'
} as const;

/** One check in words: what it found, or what is missing. */
export function checkWords(c: Check): string {
	const mark = c.ok ? 'ok  ' : 'no  ';
	switch (c.check) {
		case 'servers':
			return `${mark}${c.need} servers; this project may have ${c.max}`;
		case 'instances':
			return `${mark}${c.need} instances; your plan allows ${c.max}`;
		case 'memory':
			return `${mark}${c.needMb} MB of memory free on each server; the fullest has ${Math.max(0, c.freeMb ?? 0)} MB`;
		case 'disk':
			return `${mark}${c.needPct}% of each disk free; the fullest has ${c.freePct ?? 0}%`;
		case 'replica':
			return `${mark}a replica in sync`;
		case 'nodes':
			return `${mark}no data nodes`;
		case 'busy':
			return `${mark}nothing else changing${c.why ? ` (now: ${c.why})` : ''}`;
		default:
			return `${mark}${c.check}`;
	}
}

function describe(ref: string, a: HostMetisAnswer): string[] {
	return [
		HOST_METIS_SAYS.stage(ref, a.stage),
		...(a.error ? [HOST_METIS_SAYS.error(a.error)] : []),
		...a.checks.filter((c) => c.check !== 'dedicated').map(checkWords)
	];
}

async function confirm(question: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
		return answer === 'y' || answer === 'yes';
	} finally {
		rl.close();
	}
}

export async function hostMetis(ref: string, options: { on: boolean; off: boolean; yes: boolean; ask?: (question: string) => Promise<boolean> }): Promise<void> {
	if (options.on && options.off) {
		throw new UsageError(HOST_METIS_SAYS.both);
	}
	const changing = options.on || options.off;
	if (changing && !options.yes && !options.ask && !canAsk()) {
		throw new UsageError(HOST_METIS_SAYS.noAsk);
	}
	const now = (await call<{ hostMetis?: HostMetisAnswer }>('cloud-project-autoscale', { ref })).hostMetis;
	if (!now || (!now.open && now.stage === 'off')) {
		if (changing) {
			throw new CliFailure('forbidden', HOST_METIS_SAYS.notHere, { ref });
		}
		emit({ ref, hostMetis: now ?? null }, () => say(HOST_METIS_SAYS.notHere));
		return;
	}
	if (!changing) {
		emit({ ref, hostMetis: now }, () => describe(ref, now).forEach((line) => say(line)));
		return;
	}
	const wanted = now.stage === 'on' || ON_STAGES.includes(now.stage);
	if (wanted === options.on) {
		emit({ ref, changed: false, hostMetis: now }, () => say(HOST_METIS_SAYS.already(ref, options.on)));
		return;
	}
	const failing = options.on ? now.checks.filter((c) => !c.ok) : [];
	if (failing.length > 0) {
		throw new CliFailure('failed', `${HOST_METIS_SAYS.cannot}\n${failing.map(checkWords).join('\n')}`, { ref });
	}
	process.stderr.write(`${(options.on ? HOST_METIS_SAYS.willOn(now) : HOST_METIS_SAYS.willOff(now)).join('\n')}\n`);
	if (!options.yes && !(await (options.ask ?? confirm)(HOST_METIS_SAYS.ask(ref, options.on)))) {
		throw new CliFailure('failed', HOST_METIS_SAYS.declined);
	}
	const next = (await call<{ hostMetis: HostMetisAnswer }>('cloud-project-autoscale', { ref, hostMetis: options.on })).hostMetis;
	emit({ ref, changed: true, hostMetis: next }, () => describe(ref, next).forEach((line) => say(line)));
}
