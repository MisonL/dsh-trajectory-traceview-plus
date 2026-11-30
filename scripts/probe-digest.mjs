#!/usr/bin/env node
/**
 * One definition of "what the browser probe actually verified".
 *
 * USED BY BOTH SIDES. `browser-check.mjs` stamps the digest into
 * `test/browser/probe-receipt.json` after a PASS; `probe-receipt-check.mjs` recomputes it.
 * If the two computed it separately they would drift, and the drift would look exactly
 * like a stale receipt — the worst possible failure mode for a guard whose whole job is
 * "the evidence matches the tree".
 *
 * WHY THE TEST FILES ARE IN HERE. The first version hashed `src/*.js` only, which left
 * the one hole that matters most: WEAKENING AN ASSERTION changed nothing, so deleting
 * 100 assertions kept the receipt green. `fixture.js` is the host stub (a wrong fixture
 * tests nothing), the `probe*.js` files hold the assertions, and the two scripts are the
 * driver. All of them are part of the claim "the probe passed", so all of them are in the
 * digest.
 *
 * NOT INCLUDED, deliberately: `scripts/readme-numbers.mjs` and the other gates. They
 * verify the probe's OUTPUT (counts, docs) and are themselves gated; folding them in
 * would make unrelated documentation work invalidate the receipt.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Files/dirs whose content the receipt covers. Order is normalised below. */
const SRC_DIR = 'src';
const FILES = [
	'test/browser/fixture.js',
	'test/browser/probe.js',
	'test/browser/probe-detail.js',
	'test/browser/probe-detail2.js',
	'test/browser/probe-detail3.js',
	'test/browser/probe-detail4.js',
	'test/browser/probe-detail5.js',
	'test/browser/probe-en.js',
	'scripts/browser-check.mjs',
	'scripts/browser-harness.mjs',
	'scripts/probe-digest.mjs'
];

/** The list the receipt covers, for error messages. */
export const probeInputs = () => {
	const src = join(SRC_DIR);
	const srcFiles = readdirSync(src).filter((f) => f.endsWith('.js')).sort().map((f) => join(SRC_DIR, f));
	return [...srcFiles, ...FILES];
};

/**
 * sha256 over every covered file. A missing file throws: a receipt that cannot describe
 * the tree must not silently describe a smaller one.
 */
export const digestProbeInputs = (root) => {
	const hash = createHash('sha256');
	for (const rel of probeInputs()) {
		const abs = join(root, rel);
		if (!existsSync(abs)) throw new Error('probe-digest: missing input ' + rel);
		hash.update(rel + '\u0000');
		hash.update(readFileSync(abs));
		hash.update('\u0000');
	}
	return hash.digest('hex');
};
