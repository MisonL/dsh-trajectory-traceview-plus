#!/usr/bin/env node
/**
 * Which helper functions does the smoke test never execute?
 *
 * This is a *survey* tool, not a gate: it prints the answer and exits 0. Adding it to
 * `npm run check` would create a number to satisfy rather than a question to ask.
 *
 * Why it exists: on 2026-12-01 this question found that `cardText` — the only thing
 * keeping a 197 KB reasoning block out of the DOM — had never been executed by a single
 * assertion. `AUDIT1` verified that the *call site* existed, which is not the same thing.
 * The fix was CLAMP1 (see DESIGN §13.86).
 *
 *   node scripts/coverage-check.mjs
 *
 * How it works: `NODE_V8_COVERAGE` makes V8 dump per-function hit counts. The smoke test
 * loads the helper region into a `vm` context with `filename: "traceview-helpers.js"`,
 * so that name is how the region shows up in the dump — `lib/client.js` itself is *not*
 * covered (only the extracted slice runs).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "tvp-cov-"));
const HELPERS = "traceview-helpers.js";

try {
	execFileSync(process.execPath, ["test/smoke.test.cjs"], {
		cwd: root,
		env: { ...process.env, NODE_V8_COVERAGE: dir },
		stdio: ["ignore", "ignore", "pipe"],
	});

	const hits = new Map();
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".json")) continue;
		let cov;
		try {
			cov = JSON.parse(readFileSync(join(dir, file), "utf8"));
		} catch {
			continue;
		}
		for (const script of cov.result ?? []) {
			if (!script.url || !script.url.endsWith(HELPERS)) continue;
			for (const fn of script.functions ?? []) {
				const name = fn.functionName || "(anonymous)";
				const ran = (fn.ranges ?? []).some((range) => range.count > 0);
				hits.set(name, (hits.get(name) ?? false) || ran);
			}
		}
	}

	if (hits.size === 0) {
		console.error(`coverage-check: no ${HELPERS} record found — did the smoke test change its vm filename?`);
		process.exitCode = 1;
	} else {
		const missed = [...hits.entries()].filter(([, ran]) => !ran).map(([name]) => name).sort();
		const total = hits.size;
		const covered = total - missed.length;
		const pct = ((covered / total) * 100).toFixed(0);
		console.log(`coverage-check: ${covered}/${total} helper functions executed (${pct}%)`);
		if (missed.length === 0) {
			console.log("every helper function ran at least once");
		} else {
			console.log("");
			console.log("never executed (decide case by case — view-only helpers are covered");
			console.log("by the browser probe, which has no line coverage of its own):");
			for (const name of missed) console.log(`  - ${name}`);
		}
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}
