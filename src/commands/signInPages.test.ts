import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHATGPT_SIGN_IN, CLAUDE_SIGN_IN, chooserPage, codePage, donePage, failedPage } from './signInPages.js';

test('the sign-in page offers every way in, each carrying this run’s token', () => {
	const html = chooserPage({ token: 'tok123', google: true, chatGpt: true });
	assert.match(html, /Continue with Google/);
	assert.match(html, /Continue with GitHub/);
	assert.match(html, /data-oai-siwc-button href="\/chatgpt\?t=tok123"[\s\S]*Continue with ChatGPT/);
	assert.match(html, /Work email/);
	assert.match(html, /href="\/google\?t=tok123"/);
	assert.match(html, /href="\/github\?t=tok123"/);
	assert.match(html, /name="t" value="tok123"/);
	assert.equal(chooserPage({ token: 'x', google: true }).includes('ChatGPT'), CHATGPT_SIGN_IN);
	// A build with no Google client offers no button that cannot work.
	assert.ok(!chooserPage({ token: 'x', google: false }).includes('Continue with Google'));
});

test('Claude is offered in Anthropic\'s own button, carrying this run\'s token, and only when switched on', () => {
	const html = chooserPage({ token: 'tok123', google: true, claude: true });
	assert.match(html, /<a class="claude-button" href="\/claude\?t=tok123"><svg[^>]*aria-hidden="true"><path fill="#D97757"[\s\S]*?<\/svg>Continue with Claude<\/a>/);
	assert.ok(!chooserPage({ token: 'x', google: true, claude: false }).includes('href="/claude'));
	assert.equal(chooserPage({ token: 'x', google: true }).includes('Continue with Claude'), CLAUDE_SIGN_IN);
});

test('nothing typed or sent back is written into a page as markup', () => {
	const evil = '"><img src=x onerror=alert(1)>';
	for (const html of [
		chooserPage({ token: 't', google: true, email: evil, error: evil, profile: evil }),
		codePage({ token: 't', email: evil, error: evil, notice: evil }),
		donePage({ email: evil, profile: evil }),
		failedPage(evil)
	]) {
		assert.ok(!html.includes('<img src=x'), html);
	}
});

test('the done page says whose session it is and what to type next, with the profile', () => {
	const html = donePage({ email: 'ana@acme.example', profile: 'acme' });
	assert.match(html, /Signed in/);
	assert.match(html, /ana@acme\.example/);
	assert.match(html, /snoutdata projects list --profile acme/);
	assert.ok(!donePage({}).includes('--profile'));
});

test('a failed sign-in says what happened and how to try again', () => {
	const html = failedPage('The user declined');
	assert.match(html, /Sign-in failed/);
	assert.match(html, /The user declined/);
	assert.match(html, /snoutdata login/);
});

test('the pages follow the system theme and honour reduced motion', () => {
	const html = donePage({});
	assert.match(html, /color-scheme: light dark/);
	assert.match(html, /prefers-reduced-motion: reduce/);
	// No em-dash in what a person reads (the design rule for user-facing text).
	for (const page of [chooserPage({ token: 't', google: true }), codePage({ token: 't', email: 'a@b.co' }), html, failedPage('x')]) {
		assert.ok(!page.replace(/<style>[\s\S]*?<\/style>/, '').includes('—'));
	}
});
