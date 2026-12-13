/**
 * `snoutdata projects autoscale [ref] [--on|--off] [--instances-min N] ... [--reset KEY] [--yes]`:
 * whether a project scales by itself, and how.
 *
 * It is the dashboard's Autoscale card (the Infrastructure page) and calls the same Snout Function,
 * `cloud-project-autoscale`. Without a flag it prints the policy. With one, the change is printed
 * against the policy as it stands, asked for (or taken from --yes), then applied; the answer is the
 * new policy. A refusal is the control plane's own sentence.
 *
 * **Every sentence this command says is in AUTOSCALE_SAYS**, so a rename is one edit: "instances",
 * never "spread", "copies" or "replicas".
 *
 * `--reset` is a bare flag (`functions size --reset` made it one), so the keys it resets are the
 * words after the command that name a setting: `projects autoscale --reset size-down-hours`, or
 * several with commas, or `all`. main.ts sorts them from the ref with `resetWords`.
 */

import { createInterface } from 'node:readline/promises';
import { call } from '../api.js';
import { UsageError } from '../args.js';
import { AUTOSCALE_FLAGS, AUTOSCALE_KEYS, autoscaleKey, policyValue, type AutoscaleKey, type AutoscalePolicy, type AutoscaleSet, type ThresholdKey } from '../autoscale.js';
import { CliFailure } from '../failure.js';
import { canAsk } from '../interactive.js';
import { emit, say } from '../output.js';

const instances = (n: number) => (n === 1 ? '1 instance' : `${n} instances`);
const minutes = (n: number) => (n === 1 ? '1 minute' : `${n} minutes`);
const hours = (n: number) => (n === 1 ? '1 hour' : `${n} hours`);
const sizeName = (size: string) => size.charAt(0).toUpperCase() + size.slice(1);

export const AUTOSCALE_SAYS = {
	notOpen: 'Autoscale is not available yet. projects scale still sets the number of instances.',
	on: (ref: string) => `${ref}: autoscale is on.`,
	off: (ref: string) => `${ref}: autoscale is off. Its size and instances stay as they are until you change them.`,
	instances: (p: AutoscalePolicy) =>
		`Instances: ${p.instances.min} to ${p.instances.max}, ${p.instances.current} now. Your plan allows up to ${instances(p.instances.planMax)}${p.instances.floor > 1 ? `; a dedicated project keeps at least ${p.instances.floor}` : ''}.`,
	size: (size: { current: string; min: string; max: string }) => `Server size: ${sizeName(size.min)} to ${sizeName(size.max)}, ${sizeName(size.current)} now.`,
	sizeUp: (p: AutoscalePolicy) => `Scale up after ${minutes(p.sizeUp.minutes)} under heavy load`,
	sizeDown: (p: AutoscalePolicy) => `Scale down after ${hours(p.sizeDown.hours)} under ${p.sizeDown.memoryPct}% memory`,
	instancesUp: (p: AutoscalePolicy) => `Add an instance after ${minutes(p.instancesUp.minutes)} over ${p.instancesUp.cpuPct}% CPU`,
	instancesDown: (p: AutoscalePolicy) => `Remove an instance after ${hours(p.instancesDown.hours)} under ${p.instancesDown.cpuPct}% CPU`,
	isDefault: ' (default)',
	yours: (defaults: string) => ` (yours; default ${defaults})`,
	label: {
		on: 'autoscale',
		instancesMin: 'fewest instances',
		instancesMax: 'most instances',
		sizeUpMinutes: 'scale up after (minutes)',
		sizeDownHours: 'scale down after (hours)',
		sizeDownMemoryPct: 'scale down under (% memory)',
		instancesUpCpuPct: 'add an instance over (% CPU)',
		instancesUpMinutes: 'add an instance after (minutes)',
		instancesDownCpuPct: 'remove an instance under (% CPU)',
		instancesDownHours: 'remove an instance after (hours)'
	} as Record<AutoscaleKey | 'on', string>,
	change: (label: string, from: string, to: string) => `${label}: ${from} -> ${to}`,
	toDefault: 'the default',
	onOff: (on: boolean) => (on ? 'on' : 'off'),
	both: '--on and --off together: pass one',
	whole: (flag: string) => `--${flag} is a whole number`,
	setAndReset: (flag: string) => `--${flag} and --reset ${flag} together: pass one`,
	resetWhich: `--reset needs what to reset: ${AUTOSCALE_KEYS.map((key) => AUTOSCALE_FLAGS[key]).join(', ')}, or all`,
	nothing: (ref: string) => `${ref}: autoscale is already like that. Nothing was changed.`,
	ask: (ref: string) => `Change autoscale for ${ref}?`,
	noAsk: 'autoscale changes how the project scales by itself, and nothing was asked: pass --yes to apply it',
	declined: 'Not changed. Nothing was changed.',
	done: (ref: string) => `${ref}: autoscale changed.`
} as const;

/** Which threshold each printed rule shows, for the default's mark. */
const RULE_KEYS: Record<'sizeUp' | 'sizeDown' | 'instancesUp' | 'instancesDown', ThresholdKey[]> = {
	sizeUp: ['sizeUpMinutes'],
	sizeDown: ['sizeDownHours', 'sizeDownMemoryPct'],
	instancesUp: ['instancesUpMinutes', 'instancesUpCpuPct'],
	instancesDown: ['instancesDownHours', 'instancesDownCpuPct']
};

function defaultsOf(p: AutoscalePolicy, keys: ThresholdKey[]): string {
	return keys.map((key) => (key.endsWith('Pct') ? `${p.defaults[key]}%` : key.endsWith('Hours') ? hours(p.defaults[key]) : minutes(p.defaults[key]))).join(', ');
}

/** The policy as lines a person reads: on or off, the ranges, then each rule with its default. */
export function describe(ref: string, p: AutoscalePolicy): string[] {
	const lines = [p.on ? AUTOSCALE_SAYS.on(ref) : AUTOSCALE_SAYS.off(ref), AUTOSCALE_SAYS.instances(p)];
	if (p.dedicated && p.size) {
		lines.push(AUTOSCALE_SAYS.size(p.size));
	}
	const rules = (p.dedicated ? (['sizeUp', 'sizeDown', 'instancesUp', 'instancesDown'] as const) : (['instancesUp', 'instancesDown'] as const));
	for (const rule of rules) {
		const keys = RULE_KEYS[rule];
		const mine = keys.some((key) => p.custom.includes(key));
		lines.push(`${AUTOSCALE_SAYS[rule](p)}${mine ? AUTOSCALE_SAYS.yours(defaultsOf(p, keys)) : AUTOSCALE_SAYS.isDefault}.`);
	}
	return lines;
}

/**
 * The words after `projects autoscale` that `--reset` names (a key, its flag, a comma list, or
 * `all`), and the rest (the ref). A word that names no setting is the ref.
 */
export function resetWords(words: string[]): { reset: AutoscaleKey[]; rest: string[] } {
	const reset: AutoscaleKey[] = [];
	const rest: string[] = [];
	for (const word of words) {
		const parts = word.split(',').filter((part) => part.trim() !== '');
		if (parts.length === 1 && parts[0]!.trim() === 'all') {
			reset.push(...AUTOSCALE_KEYS);
			continue;
		}
		const keys = parts.map(autoscaleKey);
		if (parts.length > 0 && keys.every((key): key is AutoscaleKey => key !== null)) {
			reset.push(...keys);
		} else {
			rest.push(word);
		}
	}
	return { reset: [...new Set(reset)], rest };
}

/** The flags as a `set`: --on/--off, each number flag, and what --reset names (null, the default). */
export function parseAutoscaleFlags(input: { on: boolean; off: boolean; values: Partial<Record<AutoscaleKey, string>>; reset: AutoscaleKey[] }): AutoscaleSet {
	if (input.on && input.off) {
		throw new UsageError(AUTOSCALE_SAYS.both);
	}
	const set: AutoscaleSet = {};
	if (input.on || input.off) {
		set.on = input.on;
	}
	for (const key of AUTOSCALE_KEYS) {
		const text = input.values[key];
		if (text === undefined) {
			continue;
		}
		const flag = AUTOSCALE_FLAGS[key];
		if (input.reset.includes(key)) {
			throw new UsageError(AUTOSCALE_SAYS.setAndReset(flag));
		}
		const n = Number(text);
		if (text.trim() === '' || !Number.isInteger(n)) {
			throw new UsageError(AUTOSCALE_SAYS.whole(flag));
		}
		set[key] = n;
	}
	for (const key of input.reset) {
		set[key] = null;
	}
	return set;
}

/** What the set changes against the policy as it stands, a line each; nothing when it changes nothing. */
export function changeLines(p: AutoscalePolicy, set: AutoscaleSet): string[] {
	const lines: string[] = [];
	if (set.on !== undefined && set.on !== p.on) {
		lines.push(AUTOSCALE_SAYS.change(AUTOSCALE_SAYS.label.on, AUTOSCALE_SAYS.onOff(p.on), AUTOSCALE_SAYS.onOff(set.on)));
	}
	for (const key of AUTOSCALE_KEYS) {
		const want = set[key];
		if (want === undefined) {
			continue;
		}
		const now = policyValue(p, key);
		if (want === null) {
			if (p.custom.includes(key)) {
				lines.push(AUTOSCALE_SAYS.change(AUTOSCALE_SAYS.label[key], String(now), AUTOSCALE_SAYS.toDefault));
			}
		} else if (want !== now) {
			lines.push(AUTOSCALE_SAYS.change(AUTOSCALE_SAYS.label[key], String(now), String(want)));
		}
	}
	return lines;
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

async function read(ref: string): Promise<AutoscalePolicy> {
	return (await call<{ autoscale: AutoscalePolicy }>('cloud-project-autoscale', { ref })).autoscale;
}

export async function autoscale(ref: string, options: { set: AutoscaleSet; yes: boolean; ask?: (question: string) => Promise<boolean> }): Promise<void> {
	const changing = Object.keys(options.set).length > 0;
	if (!changing) {
		const policy = await read(ref);
		emit({ ref, autoscale: policy }, () => {
			if (!policy.open) {
				say(AUTOSCALE_SAYS.notOpen);
				return;
			}
			for (const line of describe(ref, policy)) {
				say(line);
			}
		});
		return;
	}
	// Checked before anything is asked of the server: a script with no --yes fails the same way twice.
	if (!options.yes && !options.ask && !canAsk()) {
		throw new UsageError(AUTOSCALE_SAYS.noAsk);
	}
	const policy = await read(ref);
	if (!policy.open) {
		throw new CliFailure('forbidden', AUTOSCALE_SAYS.notOpen, { ref });
	}
	const lines = changeLines(policy, options.set);
	if (lines.length === 0) {
		emit({ ref, changed: false, autoscale: policy }, () => say(AUTOSCALE_SAYS.nothing(ref)));
		return;
	}
	// The change on stderr, so stdout stays the answer.
	process.stderr.write(`${lines.join('\n')}\n`);
	if (!options.yes) {
		const ask = options.ask ?? confirm;
		if (!(await ask(AUTOSCALE_SAYS.ask(ref)))) {
			throw new CliFailure('failed', AUTOSCALE_SAYS.declined);
		}
	}
	const next = (await call<{ autoscale: AutoscalePolicy }>('cloud-project-autoscale', { ref, set: options.set })).autoscale;
	emit({ ref, changed: true, autoscale: next }, () => {
		say(AUTOSCALE_SAYS.done(ref));
		for (const line of describe(ref, next)) {
			say(line);
		}
	});
}
