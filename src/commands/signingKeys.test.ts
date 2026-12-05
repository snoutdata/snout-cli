/**
 * `keys signing`: the words are checked before anything is read or sent, a private key never
 * leaves the machine, and a PEM public key becomes the JWK Realtime verifies with.
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { UsageError } from '../args.js';
import { checkUrl, jwksFromJson, jwksFromPem, outcomeLine, parseSigning, usableKeys } from './signingKeys.js';

test('the words and flags are checked before anything is read or sent', () => {
	assert.deepEqual(parseSigning([], {}), { action: 'show' });
	assert.deepEqual(parseSigning(['clear'], {}), { action: 'clear' });
	assert.deepEqual(parseSigning(['set'], { jwksUrl: 'https://bamboo.example/.well-known/jwks.json', issuer: ' https://bamboo.example ' }), {
		action: 'set',
		jwksUrl: 'https://bamboo.example/.well-known/jwks.json',
		jwksFile: null,
		pemFile: null,
		kid: null,
		issuer: 'https://bamboo.example',
		audience: null
	});
	assert.throws(() => parseSigning(['set'], {}), UsageError);
	assert.throws(() => parseSigning(['set'], { jwksUrl: 'http://bamboo.example/jwks' }), UsageError);
	assert.throws(() => parseSigning(['set'], { jwksFile: 'a.json', pemFile: 'a.pem' }), UsageError);
	assert.throws(() => parseSigning(['set'], { jwksFile: 'a.json', kid: 'k' }), UsageError);
	assert.throws(() => parseSigning(['clear'], { issuer: 'x' }), UsageError);
	assert.throws(() => parseSigning(['set', 'extra'], { jwksUrl: 'https://x.example' }), UsageError);
	assert.throws(() => parseSigning(['rotate'], {}), UsageError);
});

test('a JWKS file is a JWKS or one key, and a private key in it is refused before it is sent', () => {
	const pub = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' };
	assert.deepEqual(jwksFromJson(JSON.stringify({ keys: [pub] })), { keys: [pub] });
	assert.deepEqual(jwksFromJson(JSON.stringify(pub)), { keys: [pub] });
	assert.throws(() => jwksFromJson(JSON.stringify({ keys: [{ ...pub, d: 'secret' }] })), /private/);
	assert.throws(() => jwksFromJson(JSON.stringify({ kty: 'oct', k: 'c2VjcmV0' })), /private or secret/);
	assert.throws(() => jwksFromJson('not json'), UsageError);
	assert.throws(() => jwksFromJson('{"keys":[]}'), UsageError);
});

test('a PEM public key becomes a signing JWK; a private key, a short RSA key or another curve is refused', () => {
	const ed = generateKeyPairSync('ed25519');
	const edJwks = jwksFromPem(ed.publicKey.export({ type: 'spki', format: 'pem' }).toString(), 'staff-1');
	assert.equal(edJwks.keys.length, 1);
	assert.equal(edJwks.keys[0]?.alg, 'EdDSA');
	assert.equal(edJwks.keys[0]?.kid, 'staff-1');
	assert.equal(edJwks.keys[0]?.use, 'sig');

	const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const ecJwks = jwksFromPem(ec.publicKey.export({ type: 'spki', format: 'pem' }).toString(), null);
	assert.equal(ecJwks.keys[0]?.alg, 'ES256');
	assert.equal(String(ecJwks.keys[0]?.kid).length, 16, 'a thumbprint when no kid is given');
	assert.equal(jwksFromPem(ec.publicKey.export({ type: 'spki', format: 'pem' }).toString(), null).keys[0]?.kid, ecJwks.keys[0]?.kid, 'the same key, the same kid');

	const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
	assert.equal(jwksFromPem(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(), null).keys[0]?.alg, 'RS256');

	assert.throws(() => jwksFromPem(ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), null), /private key/);
	const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
	assert.throws(() => jwksFromPem(small.publicKey.export({ type: 'spki', format: 'pem' }).toString(), null), /2048/);
	const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
	assert.throws(() => jwksFromPem(p384.publicKey.export({ type: 'spki', format: 'pem' }).toString(), null), UsageError);
	assert.throws(() => jwksFromPem('-----BEGIN PUBLIC KEY-----\nnope\n-----END PUBLIC KEY-----', null), UsageError);
});

test('a JWKS URL that answers nothing usable is a warning', async () => {
	const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
	const ed = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' };
	assert.equal(await checkUrl('https://x.example/jwks', answer(200, { keys: [ed] })), null);
	assert.match((await checkUrl('https://x.example/jwks', answer(200, { keys: [{ kty: 'oct', k: 'x' }] }))) ?? '', /no RS256/);
	assert.match((await checkUrl('https://x.example/jwks', answer(404, {}))) ?? '', /answered 404/);
	const failing = (async () => {
		throw new Error('offline');
	}) as unknown as typeof fetch;
	assert.match((await checkUrl('https://x.example/jwks', failing)) ?? '', /could not be read/);
	assert.equal(usableKeys({ keys: [ed, { kty: 'EC', crv: 'P-384' }, { ...ed, use: 'enc' }] }), 1);
});

test('each change is a sentence', () => {
	assert.match(outcomeLine({ ref: 'abc', keys: null, outcome: 'set' }) ?? '', /Set abc's signing keys/);
	assert.match(outcomeLine({ ref: 'abc', keys: null, outcome: 'cleared' }) ?? '', /only the project's own tokens/);
	assert.equal(outcomeLine({ ref: 'abc', keys: null }), null);
});
