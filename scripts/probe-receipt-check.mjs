#!/usr/bin/env node
/**
 * Refuse to be green unless the browser probe actually ran against the current `src/`.
 *
 * WHY THIS IS NOT THE TEST ITSELF
 *   `scripts/browser-check.mjs` needs a real Chrome over CDP, and wiring that into the
 *   CI runner is deliberately not done (see the note at the bottom of
 *   `.github/workflows/check.yml`: a flaky browser job trains people to ignore red
 *   builds). So the observation groups and assertions run on a maintainer machine only.
 *   (The counts are deliberately NOT written here: `readme-numbers.mjs` derives them from
 *   the probe files and guards the READMEs. A second copy in a comment is a second truth
 *   source, and a second truth source rots first — this line said "48 / 314" within a day.)
 *
 *   That left a hole this script closes. Twice in one week a change was justified by a
 *   probe run that could not be trusted:
 *
 *     1. A probe that hit `agent-browser eval`'s 30 s cap reported "did not return a
 *        parsable result". Read quickly, that looks like a tool problem — not a red
 *        assertion — so a mutation run appeared to pass.
 *     2. `src/` moved on after the probe ran, and nothing anywhere said so.
 *
 *   `browser-check.mjs` now writes `test/browser/probe-receipt.json` on PASS, carrying a
 *   digest of everything the probe actually verified — `src/`, the fixture, every probe
 *   file and the two driver scripts (see `probe-digest.mjs`). This script recomputes that
 *   digest and fails on any mismatch.
 *
 *   The digest deliberately covers the ASSERTIONS too. A receipt over `src/` alone stayed
 *   green while someone deleted a hundred assertions — it recorded that "a probe passed",
 *   not that "this probe passed".
 *
 * WHAT IT PROVES: the probe passed, on a tree whose src/ digest is this one.
 * WHAT IT DOES NOT PROVE: that the probe would still pass right now (only running it
 * proves that), or that anyone looked at the result. It is a signal, not a guarantee —
 * and it is the signal that was missing, not a weaker substitute for a test that could
 * exist.
 *
 *   node scripts/probe-receipt-check.mjs            # fail on mismatch
 *   node scripts/probe-receipt-check.mjs --explain  # say what to run instead of failing
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestProbeInputs } from './probe-digest.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RECEIPT = join(ROOT, 'test', 'browser', 'probe-receipt.json');
const explain = process.argv.includes('--explain');

const digestOfSrc = () => digestProbeInputs(ROOT);

if (!existsSync(RECEIPT)) {
	console.error('probe-receipt: MISSING — the browser probe has never run against this tree.');
	console.error('  run: node scripts/browser-check.mjs   (needs agent-browser + Chrome)');
	process.exit(explain ? 0 : 1);
}

let receipt;
try {
	receipt = JSON.parse(readFileSync(RECEIPT, 'utf8'));
} catch (e) {
	console.error('probe-receipt: unreadable (' + e.message + ')');
	process.exit(explain ? 0 : 1);
}

const actual = digestOfSrc();
if (receipt.src_digest !== actual) {
	console.error('probe-receipt: STALE — the probe inputs changed after the probe last passed.');
	console.error('  (src/, the fixture, the probe files, or the driver scripts)');
	console.error('  receipt: ' + String(receipt.src_digest).slice(0, 16) + '…  (' + String(receipt.ran_at) + ')');
	console.error('  actual:  ' + actual.slice(0, 16) + '…');
	console.error('  run: node scripts/browser-check.mjs');
	process.exit(explain ? 0 : 1);
}

console.log('probe-receipt: OK — the probe passed against this exact src/ (' +
	String(receipt.ran_at) + ', ' + String(receipt.groups) + ' observation groups)');
