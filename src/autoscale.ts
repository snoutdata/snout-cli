/**
 * Autoscale's contract with `cloud-project-autoscale`, shared by
 * `projects autoscale` and the MCP tool `autoscale_project`. Pure: types, the keys and their flags,
 * and the check a `set` passes before it is sent.
 */

/** The thresholds an owner may set, and the instance range, by their name in `set`. */
export const AUTOSCALE_KEYS = [
	'instancesMin',
	'instancesMax',
	'sizeUpMinutes',
	'sizeDownHours',
	'sizeDownMemoryPct',
	'instancesUpCpuPct',
	'instancesUpMinutes',
	'instancesDownCpuPct',
	'instancesDownHours'
] as const;

export type AutoscaleKey = (typeof AUTOSCALE_KEYS)[number];

export type ThresholdKey = Exclude<AutoscaleKey, 'instancesMin' | 'instancesMax'>;

/** A key left out is unchanged; null goes back to the default. */
export type AutoscaleSet = { on?: boolean } & Partial<Record<AutoscaleKey, number | null>>;

/** `cloud-project-autoscale`'s answer, `{ autoscale }`. */
export interface AutoscalePolicy {
	open: boolean;
	on: boolean;
	dedicated: boolean;
	size: { current: string; min: string; max: string } | null;
	instances: { current: number; min: number; max: number; floor: number; planMax: number };
	sizeUp: { minutes: number };
	sizeDown: { hours: number; memoryPct: number };
	instancesUp: { cpuPct: number; minutes: number };
	instancesDown: { cpuPct: number; hours: number };
	defaults: Record<ThresholdKey, number>;
	bounds: Record<ThresholdKey, [number, number]>;
	custom: string[];
}

/** Each key's flag on `projects autoscale`. */
export const AUTOSCALE_FLAGS: Record<AutoscaleKey, string> = {
	instancesMin: 'instances-min',
	instancesMax: 'instances-max',
	sizeUpMinutes: 'size-up-minutes',
	sizeDownHours: 'size-down-hours',
	sizeDownMemoryPct: 'size-down-memory-pct',
	instancesUpCpuPct: 'instances-up-cpu',
	instancesUpMinutes: 'instances-up-minutes',
	instancesDownCpuPct: 'instances-down-cpu',
	instancesDownHours: 'instances-down-hours'
};

/** A key as a person or a model may name it: its flag (with or without --) or its name in `set`. */
export function autoscaleKey(word: string): AutoscaleKey | null {
	const bare = word.trim().replace(/^--/, '');
	for (const key of AUTOSCALE_KEYS) {
		if (bare === key || bare === AUTOSCALE_FLAGS[key]) {
			return key;
		}
	}
	return null;
}

/** A threshold's value in the policy as it stands. */
export function thresholdValue(policy: AutoscalePolicy, key: ThresholdKey): number {
	switch (key) {
		case 'sizeUpMinutes':
			return policy.sizeUp.minutes;
		case 'sizeDownHours':
			return policy.sizeDown.hours;
		case 'sizeDownMemoryPct':
			return policy.sizeDown.memoryPct;
		case 'instancesUpCpuPct':
			return policy.instancesUp.cpuPct;
		case 'instancesUpMinutes':
			return policy.instancesUp.minutes;
		case 'instancesDownCpuPct':
			return policy.instancesDown.cpuPct;
		case 'instancesDownHours':
			return policy.instancesDown.hours;
	}
}

/** A key's value in the policy as it stands. */
export function policyValue(policy: AutoscalePolicy, key: AutoscaleKey): number {
	return key === 'instancesMin' ? policy.instances.min : key === 'instancesMax' ? policy.instances.max : thresholdValue(policy, key);
}

/**
 * The shape check a `set` passes before it is sent: known keys, a boolean `on`, whole numbers or
 * null. The bounds are the control plane's to refuse, in its words. Null when it is right, else
 * the sentence.
 */
export function checkSet(set: Record<string, unknown>): string | null {
	const keys = Object.keys(set);
	if (keys.length === 0) {
		return 'set is empty: name what to change (on, or a threshold), or leave set out to read the policy.';
	}
	for (const key of keys) {
		const value = set[key];
		if (key === 'on') {
			if (typeof value !== 'boolean') {
				return 'on is true or false.';
			}
			continue;
		}
		if (!(AUTOSCALE_KEYS as readonly string[]).includes(key)) {
			return `${key} is not an autoscale setting. They are: on, ${AUTOSCALE_KEYS.join(', ')}.`;
		}
		if (value !== null && !(typeof value === 'number' && Number.isInteger(value))) {
			return `${key} is a whole number, or null for its default.`;
		}
	}
	return null;
}
