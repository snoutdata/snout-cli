/**
 * `snoutdata keys signing …` — a project's own signing keys (feedback 16.1): the public keys your
 * backend signs user tokens with, when your users live in your own system rather than in the
 * project's sign-in. Realtime accepts a token signed by one of them beside the tokens the project's
 * secret signs, and policies read its claims through `snout_identity.claims()`.
 *
 *   snoutdata keys signing [show]
 *   snoutdata keys signing set --jwks-url URL | --jwks-file F | --pem-file F [--kid K] [--issuer I] [--audience A]
 *   snoutdata keys signing clear
 *
 * All three go through `cloud-project-jwt-keys`, which decides (reading needs Database read, a
 * change Database write) and checks what is given. `set` replaces what was there.
 *
 * **A private key never leaves this machine.** A JWKS holding private members (`d`, …) or a PEM
 * holding a PRIVATE KEY is refused here, before anything is sent. A PEM public key is turned into
 * a JWK here, with Node's own crypto, so the control plane only ever sees a JWKS.
 */

import { createHash, createPublicKey, type JsonWebKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { call } from '../api.js';
import { UsageError } from '../args.js';
import { dim, emit, say, table, warn } from '../output.js';

export interface Jwks {
	keys: JsonWebKey[];
}

export interface SigningKeys {
	jwksUrl: string | null;
	jwks: Jwks | null;
	issuer: string | null;
	audience: string | null;
	updatedAt: string | null;
}

export interface SigningKeysAnswer {
	ref: string;
	keys: SigningKeys | null;
	outcome?: 'set' | 'changed' | 'unchanged' | 'cleared' | 'none';
}

export interface SigningFlags {
	jwksUrl?: string | undefined;
	jwksFile?: string | undefined;
	pemFile?: string | undefined;
	kid?: string | undefined;
	issuer?: string | undefined;
	audience?: string | undefined;
}

export type SigningAsk =
	| { action: 'show' }
	| { action: 'clear' }
	| { action: 'set'; jwksUrl: string | null; jwksFile: string | null; pemFile: string | null; kid: string | null; issuer: string | null; audience: string | null };

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'];

/** What the words and flags after `keys signing` ask for, checked before anything is read or sent. */
export function parseSigning(words: readonly string[], flags: SigningFlags): SigningAsk {
	const [verb = 'show', ...extra] = words;
	if (extra.length > 0) {
		throw new UsageError(`keys signing ${verb} takes no argument`);
	}
	const given = Object.entries(flags).filter(([, value]) => value !== undefined).map(([name]) => name);
	switch (verb) {
		case 'show':
		case 'list':
		case 'clear':
			if (given.length > 0) {
				throw new UsageError(`keys signing ${verb} takes no options`);
			}
			return { action: verb === 'clear' ? 'clear' : 'show' };
		case 'set': {
			if (flags.jwksFile !== undefined && flags.pemFile !== undefined) {
				throw new UsageError('give --jwks-file or --pem-file, not both');
			}
			if (flags.jwksUrl === undefined && flags.jwksFile === undefined && flags.pemFile === undefined) {
				throw new UsageError('keys signing set needs --jwks-url URL, --jwks-file FILE or --pem-file FILE');
			}
			if (flags.jwksUrl !== undefined && !/^https:\/\/[^\s/?#@]+(\/\S*)?$/.test(flags.jwksUrl)) {
				throw new UsageError('--jwks-url must be an https URL, such as https://example.com/.well-known/jwks.json');
			}
			if (flags.kid !== undefined && flags.pemFile === undefined) {
				throw new UsageError('--kid names the key in --pem-file; a JWKS names its own keys');
			}
			return {
				action: 'set',
				jwksUrl: flags.jwksUrl ?? null,
				jwksFile: flags.jwksFile ?? null,
				pemFile: flags.pemFile ?? null,
				kid: flags.kid ?? null,
				issuer: flags.issuer?.trim() || null,
				audience: flags.audience?.trim() || null
			};
		}
		default:
			throw new UsageError(`unknown command: keys signing ${verb}. keys signing [show|set|clear]`);
	}
}

/** A JWKS file's contents as a JWKS: `{ keys: [...] }`, or one JWK on its own. Refuses private keys. */
export function jwksFromJson(text: string): Jwks {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new UsageError('the JWKS file is not JSON');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new UsageError('the JWKS file must hold { "keys": [ ... ] } or one key');
	}
	const object = parsed as Record<string, unknown>;
	const keys = Array.isArray(object.keys) ? object.keys : 'kty' in object ? [object] : null;
	if (!keys || keys.length === 0) {
		throw new UsageError('the JWKS file holds no keys');
	}
	for (const key of keys) {
		if (!key || typeof key !== 'object' || Array.isArray(key)) {
			throw new UsageError('each key in the JWKS file must be an object');
		}
		if (PRIVATE_MEMBERS.some((member) => member in key)) {
			throw new UsageError('the JWKS file holds a private or secret key: give the public keys only. Nothing was sent.');
		}
	}
	return { keys: keys as JsonWebKey[] };
}

/**
 * A PEM public key as a one-key JWKS, with its `alg`, `use: sig` and a `kid` (the given one, or the
 * key's RFC 7638 thumbprint, shortened). RSA of 2048 bits or more, P-256, or Ed25519.
 */
export function jwksFromPem(pem: string, kid: string | null): Jwks {
	if (/PRIVATE KEY/.test(pem)) {
		throw new UsageError('the PEM file holds a private key: give the public key only (openssl pkey -pubout). Nothing was sent.');
	}
	let key;
	try {
		key = createPublicKey(pem);
	} catch {
		throw new UsageError('the PEM file is not a public key');
	}
	const jwk = key.export({ format: 'jwk' });
	let alg: string;
	if (key.asymmetricKeyType === 'rsa') {
		if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
			throw new UsageError('an RSA key must be at least 2048 bits');
		}
		alg = 'RS256';
	} else if (key.asymmetricKeyType === 'ec' && jwk.crv === 'P-256') {
		alg = 'ES256';
	} else if (key.asymmetricKeyType === 'ed25519') {
		alg = 'EdDSA';
	} else {
		throw new UsageError('the key must be RSA (RS256), EC P-256 (ES256) or Ed25519 (EdDSA)');
	}
	return { keys: [{ ...jwk, alg, use: 'sig', kid: kid ?? thumbprint(jwk) }] };
}

/** RFC 7638's thumbprint, the first 16 characters: a stable name for a key nobody named. */
export function thumbprint(jwk: JsonWebKey): string {
	const members =
		jwk.kty === 'RSA'
			? { e: jwk.e, kty: jwk.kty, n: jwk.n }
			: jwk.kty === 'EC'
				? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }
				: { crv: jwk.crv, kty: jwk.kty, x: jwk.x };
	return createHash('sha256').update(JSON.stringify(members)).digest('base64url').slice(0, 16);
}

/** How many keys of a JWKS Realtime can verify with: RS256, ES256 on P-256, EdDSA on Ed25519. */
export function usableKeys(jwks: unknown): number {
	const keys = (jwks as { keys?: unknown } | null)?.keys;
	if (!Array.isArray(keys)) {
		return 0;
	}
	return keys.filter((key: JsonWebKey & { use?: string }) => {
		if (!key || typeof key !== 'object' || PRIVATE_MEMBERS.some((member) => member in key) || (key.use && key.use !== 'sig')) {
			return false;
		}
		return key.kty === 'RSA' || (key.kty === 'EC' && key.crv === 'P-256') || (key.kty === 'OKP' && key.crv === 'Ed25519');
	}).length;
}

export async function signingCommand(ref: string, words: readonly string[], flags: SigningFlags): Promise<void> {
	const asked = parseSigning(words, flags);
	const body: Record<string, unknown> = { ref, action: asked.action };
	if (asked.action === 'set') {
		let jwks: Jwks | null = null;
		if (asked.jwksFile) {
			jwks = jwksFromJson(readText(asked.jwksFile));
		} else if (asked.pemFile) {
			jwks = jwksFromPem(readText(asked.pemFile), asked.kid);
		}
		Object.assign(body, { jwksUrl: asked.jwksUrl, jwks, issuer: asked.issuer, audience: asked.audience });
		if (asked.jwksUrl) {
			const caution = await checkUrl(asked.jwksUrl);
			if (caution) {
				warn(caution);
			}
		}
	}
	const result = await call<SigningKeysAnswer>('cloud-project-jwt-keys', body);
	emit(result, () => printResult(result));
}

function readText(path: string): string {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		throw new UsageError(`cannot read ${path}`);
	}
}

/**
 * Fetch the URL from here, once, to say at once when it answers nothing usable. A warning, never a
 * refusal: Realtime fetches it itself, from our servers, and this machine's view may differ.
 */
export async function checkUrl(url: string, fetcher: typeof fetch = fetch): Promise<string | null> {
	try {
		const response = await fetcher(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
		if (!response.ok) {
			return `${url} answered ${response.status} from here; Realtime fetches it from our servers and will refuse tokens until it answers a JWKS.`;
		}
		const usable = usableKeys(await response.json());
		return usable === 0 ? `${url} holds no RS256, ES256 or EdDSA public key that Realtime can verify with.` : null;
	} catch {
		return `${url} could not be read from here; Realtime fetches it from our servers and will refuse tokens until it answers a JWKS.`;
	}
}

/** What one change did, in a sentence. */
export function outcomeLine(result: SigningKeysAnswer): string | null {
	switch (result.outcome) {
		case 'set':
			return `Set ${result.ref}'s signing keys. Realtime accepts tokens signed with them within about a minute.`;
		case 'changed':
			return `Changed ${result.ref}'s signing keys. Realtime uses the new ones within about a minute.`;
		case 'unchanged':
			return 'Those keys were already set.';
		case 'cleared':
			return `Cleared ${result.ref}'s signing keys: only the project's own tokens are accepted again.`;
		case 'none':
			return 'There were no signing keys to clear.';
		default:
			return null;
	}
}

function printResult(result: SigningKeysAnswer): void {
	const line = outcomeLine(result);
	if (line) {
		say(line);
	}
	const keys = result.keys;
	if (!keys) {
		if (result.outcome !== 'cleared' && result.outcome !== 'none') {
			say(`${result.ref} accepts only the tokens its own secret signs (no signing keys of yours are set).`);
			say(dim('  snoutdata keys signing set --jwks-url https://example.com/.well-known/jwks.json'));
		}
		return;
	}
	const rows: string[][] = [['', '']];
	if (keys.jwksUrl) {
		rows.push(['JWKS URL', keys.jwksUrl]);
	}
	for (const key of keys.jwks?.keys ?? []) {
		rows.push(['key', `${key.kty}${key.crv ? ` ${key.crv}` : ''}${key.kid ? `  kid ${key.kid}` : ''}`]);
	}
	rows.push(['issuer (iss)', keys.issuer ?? dim('any')]);
	rows.push(['audience (aud)', keys.audience ?? dim('any')]);
	process.stdout.write(`${table(rows.slice(1))}\n`);
	say(dim('Tokens signed with these keys need exp, and role snout_member or snout_app; never the server role.'));
}
