/* Sixth half of the browser assertions (see probe.js for the header comment).

   Split out of probe-detail3.js, which had drifted to 29.8 s end to end against the
   `agent-browser eval` 30 s cap: a group at the cap does not fail with a red assertion,
   it fails with "Resource temporarily unavailable", which reads like a broken probe.
   This half owns the groups that were added after the previous split. */

/* Fourth half of the browser assertions (see probe.js for the header comment).

   Split a THIRD time for the same reason as the first two (§13.70): `agent-browser eval`
   aborts at 30 s and a dead probe reports an unparsable result instead of a red
   assertion. Measured before this split: probe-detail2.js spent 37 s end to end, so the
   mutation run that proves these groups CAN fail died at the cap instead of failing.

   This half owns the groups added after 0.11.6 — each one builds its own fixture and
   restores the healthy snapshot afterwards, so it can run on the state the previous
   halves leave. */

(async function () {
	const tick = (ms) => new Promise((r) => setTimeout(r, ms === void 0 ? 120 : ms));
	// Replay advances on its own interval; a fixed sleep would either be flaky (too short)
	// or slow (too long). Poll the condition and report whether the budget ran out.
	const waitFor = async (fn, budgetMs) => {
		const until = Date.now() + (budgetMs === void 0 ? 3000 : budgetMs);
		while (Date.now() < until) {
			if (fn()) return true;
			await tick(60);
		}
		return fn();
	};
	window.__h.reset();
	await tick(400);
	const healthySnap = window.__h.seed();
	const failures = [];
	const info = {};
	const fail = (m) => failures.push(m);
	const opts = () => [...document.querySelectorAll("[role=option]")];
	const wrote = [];
	try {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async (t) => { wrote.push(t); } }
		});
	} catch { /* an earlier half already installed a working stub */ }
	// 23q) opening the detail panel for a 1 MB message must not parse it all.
	// The card was capped long ago (`CARD_TEXT_MAX`), but the DETAIL panel still handed the
	// whole string to the markdown parser and into one text node: measured 488 ms and
	// 1,000,042 characters of textContent just to click a station. The panel now renders
	// DETAIL_TEXT_MAX characters and offers "show all"; nothing is truncated in the DATA,
	// so copy/export still see every byte.
	{
		const baseQ = { requests: [], callSchemas: new Map(), runningCalls: [], partial: null };
		const huge = "z".repeat(1000000);
		window.__store.set(Object.assign({ eventNodes: [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "大消息" }] },
			{ kind: "assistant", seq: 2, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "text", text: huge }] }
		] }, baseQ));
		await tick(900);
		const optsQ = [...document.querySelectorAll("[role=option]")];
		if (optsQ.length < 2) fail("the 1 MB fixture did not render two stations");
		else {
			const t0 = performance.now();
			optsQ[1].click();
			let foldQ = null;
			for (let i = 0; i < 120; i += 1) {
				await new Promise((r) => requestAnimationFrame(r));
				foldQ = document.querySelector(".dstv_foldBtn");
				if (foldQ !== null) break;
			}
			const openMs = Math.round(performance.now() - t0);
			if (foldQ === null) fail("a 1 MB message has no fold control, so the whole string went into the DOM");
			else {
				// Generous: the unfixed version measured 421-488 ms, the fold lands ~20 ms.
				if (openMs > 200) fail("opening a 1 MB detail panel took " + openMs + " ms; it must not parse the whole body");
				if (!/950000/.test(foldQ.textContent || "")) fail("the fold control must state how much is hidden, got " + JSON.stringify(foldQ.textContent));
				const beforeLen = (document.querySelector(".dstv_root").textContent || "").length;
				if (beforeLen > 200000) fail("the DOM still holds " + beforeLen + " characters before expanding");
				// It must be a REAL toggle: the button stays, and every ARIA state it
				// announces must exist. The first version replaced itself with the full
				// text while carrying a hard-coded `aria-expanded="false"` — a state that
				// could never become true, describing a region nothing pointed at.
				const regionId = foldQ.getAttribute("aria-controls");
				if (regionId === null || document.getElementById(regionId) === null) fail("the fold button does not point at the region it controls");
				if (foldQ.getAttribute("aria-expanded") !== "false") fail("a collapsed fold must report aria-expanded=false, got " + JSON.stringify(foldQ.getAttribute("aria-expanded")));
				foldQ.click();
				let expandedBtn = null;
				for (let i = 0; i < 240; i += 1) {
					await new Promise((r) => requestAnimationFrame(r));
					expandedBtn = document.querySelector(".dstv_foldBtn");
					if (expandedBtn !== null && expandedBtn.getAttribute("aria-expanded") === "true") break;
				}
				if (expandedBtn === null || expandedBtn.getAttribute("aria-expanded") !== "true") fail("clicking the fold did not flip aria-expanded to true");
				// Nothing may be LOST: after expanding, the whole body must be reachable.
				const afterLen = (document.querySelector(".dstv_root").textContent || "").length;
				if (afterLen < 1000000) fail("expanding did not bring the full body back (" + afterLen + " characters)");
				// And it must come back down, or the reader is stuck with the expensive DOM.
				expandedBtn.click();
				let collapsedBtn = null;
				for (let i = 0; i < 240; i += 1) {
					await new Promise((r) => requestAnimationFrame(r));
					collapsedBtn = document.querySelector(".dstv_foldBtn");
					if (collapsedBtn !== null && collapsedBtn.getAttribute("aria-expanded") === "false") break;
				}
				const backLen = (document.querySelector(".dstv_root").textContent || "").length;
				if (collapsedBtn === null || collapsedBtn.getAttribute("aria-expanded") !== "false") fail("the fold did not collapse again");
				else if (backLen > 200000) fail("collapsing left " + backLen + " characters in the DOM");
				info.bigDetail = { openMs, beforeLen, afterLen, backLen };
			}
		}
		window.__store.set(Object.assign({}, healthySnap));
		await tick(300);
	}


	// Every group shares ONE store. A group that changes it and forgets to put it back is
	// invisible at the point it happens: the failure surfaces later, inside an unrelated
	// group, as "the fixture is wrong" (measured — a group restored a local four-message
	// window instead of the shared one, and the English-chrome probe then failed with
	// "no step station to open the English detail panel on"). Catching it at the end of the
	// half names the half that did it; the alternative is a bisect.
	{
		const seedEnd = window.__h.seed();
		const endNow = window.__store.value;
		const endNodes = (endNow.eventNodes || []).length;
		if (endNodes !== seedEnd.eventNodes.length) {
			fail("this half left " + endNodes + " event nodes behind, expected " + seedEnd.eventNodes.length + " — some group did not restore the store");
		}
		if ((endNow.partial ?? null) !== null) fail("this half left a streaming partial behind");
	}

	// 23r) tool results must be folded exactly like message bodies.
	// The Markdown path was fixed first (1 MB message: 488 ms → 19 ms), but the tool
	// result — the LARGEST body this panel renders — still went to one text node with
	// the section already `open: true`. Measured before the fix: selecting that station
	// put 1,000,047 characters in the panel. It is the same bug in the branch next door;
	// this is the assertion that keeps the two branches honest together.
	{
		const big = "R".repeat(1000000);
		window.__store.set({ eventNodes: [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "跑" }] },
			{ kind: "assistant", seq: 2, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "tool-call", callId: "c1", name: "bash", argsRaw: "{}" }] },
			{ kind: "tool-result", seq: 3, time: 3000, turn: 1, step: 1, callId: "c1", call: { name: "bash", argsRaw: "{}" }, callTime: 2000, content: [{ type: "text", text: big }] }
		], requests: [], callSchemas: new Map([["c1", { name: "bash", parameters: {} }]]), runningCalls: [], partial: null });
		await tick(1200);
		const optsR = [...document.querySelectorAll("[role=option]")];
		const stepR = optsR.find((o) => /步/.test(o.getAttribute("aria-label") || "")) || optsR[1];
		if (stepR === void 0) fail("the big tool-result fixture did not render a step station");
		else {
			stepR.click();
			let foldR = null;
			for (let i = 0; i < 240; i += 1) {
				await new Promise((r) => requestAnimationFrame(r));
				foldR = document.querySelector(".dstv_foldBtn");
				if (foldR !== null) break;
			}
			if (foldR === null) fail("a 1 MB TOOL RESULT has no fold control, so the whole result went into the DOM");
			else {
				const bodyLen = (document.querySelector(".dstv_dBody").textContent || "").length;
				if (bodyLen > 200000) fail("the detail panel holds " + bodyLen + " characters with the result collapsed");
				if (!/950000/.test(foldR.textContent || "")) fail("the fold control must state how much is hidden, got " + JSON.stringify(foldR.textContent));
				if (foldR.getAttribute("aria-expanded") !== "false") fail("a collapsed tool result must report aria-expanded=false");
				foldR.click();
				for (let i = 0; i < 240; i += 1) {
					await new Promise((r) => requestAnimationFrame(r));
					if (document.querySelector(".dstv_dBody").textContent.length > 1000000) break;
				}
				const expandedLen = (document.querySelector(".dstv_dBody").textContent || "").length;
				if (expandedLen < 1000000) fail("expanding did not bring the full tool result back (" + expandedLen + ")");
				info.toolFold = { bodyLen, expandedLen };
			}
		}
		window.__h.reset();
		await tick(300);
	}

	// 23s) a restored position must survive the mount, and must not be written back over.
	// The panel remounts on ordinary things (chat tab and back), `initDone` is a fresh ref
	// each time, and in an ACTIVE session the "first landing" effect always finds a live
	// station — so it overwrote the restored `revealed`, and the persistence effect then
	// saved the NEW value. Measured with the guard removed: selection jumped 1 → 14 and the
	// stored `{revealed:2}` became `{revealed:15}`.
	{
		const SK = "probe-23s";
		window.__h.reset();
		await tick(300);
		window.__h.setPartial({ turn: 9, step: 1, blocks: [{ kind: "text", text: "正在写…" }] });
		await tick(400);
		const storeKey = "dstv:view:1:" + SK;
		window.sessionStorage.setItem(storeKey, JSON.stringify({ revealed: 2, query: "" }));
		window.__remount({ sessionKey: SK });
		await tick(1400);
		const optsS = [...document.querySelectorAll("[role=option]")];
		const selS = optsS.map((o) => o.getAttribute("aria-selected")).indexOf("true");
		if (selS !== 1) fail("a restored position (revealed=2) landed on station index " + selS + " after remount");
		const storedS = window.sessionStorage.getItem(storeKey);
		if (storedS === null || !/"revealed":2/.test(storedS)) fail("the remount overwrote the stored position: " + JSON.stringify(storedS));
		info.restore = { selected: selS, stored: storedS };
		window.sessionStorage.removeItem(storeKey);
		window.__h.reset();
		await tick(300);
	}

	// 23t) focus must not fall to <body> when a re-render removes the focused node.
	// The detail body is re-keyed on the active station, and the tab row disappears when
	// the next station has no request. Either way the focused element is REMOVED, focus
	// drops to <body>, and every documented shortcut silently stops working — the keydown
	// no longer reaches the panel root. Measured with the guard disabled: focus became
	// `body` and ArrowRight did nothing at all.
	{
		window.__h.reset();
		await tick(400);
		const optsT = () => [...document.querySelectorAll("[role=option]")];
		const selT = () => optsT().map((o) => o.getAttribute("aria-selected")).indexOf("true");
		// Find a step station whose PRECEDING station is a user message: the tab row then
		// vanishes on ArrowLeft, which is exactly the case that dropped focus.
		let targetT = -1;
		for (let i = 1; i < optsT().length; i += 1) {
			if (/步/.test(optsT()[i].getAttribute("aria-label") || "") && /用户/.test(optsT()[i - 1].getAttribute("aria-label") || "")) { targetT = i; break; }
		}
		if (targetT < 0) fail("the fixture has no step station preceded by a user station");
		else {
			optsT()[targetT].click();
			await tick(600);
			const tabT = document.querySelector(".dstv_tab");
			if (tabT === null) fail("the step station rendered no tab button, so this case cannot be exercised");
			else {
				tabT.focus();
				tabT.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
				await tick(700);
				const rootT = document.querySelector(".dstv_root");
				if (document.activeElement === document.body) fail("focus fell to <body> after the tab row unmounted");
				else if (rootT === null || !rootT.contains(document.activeElement)) fail("focus left the panel after the tab row unmounted");
				else {
					// And the shortcuts must still work from the restored focus.
					const beforeT = selT();
					document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
					await tick(500);
					if (selT() === beforeT) fail("shortcuts stopped working after the focus restore (selection stayed at " + beforeT + ")");
					info.focusGuard = { restored: String(document.activeElement.className || "").split(" ")[0], before: beforeT, after: selT() };
				}
			}
		}
		window.__h.reset();
		await tick(300);
	}

	// 23u) while the reader is inside a scrollable body, PageDown/Space/ArrowDown must
	// scroll it — not jump a turn, not start the replay. Measured before the fix: a long
	// answer (1710 px in a 227 px window) could not be read at all by keyboard, because
	// PageDown switched stations and Space toggled playback.
	{
		window.__h.reset();
		await tick(400);
		const longText = "很长的回答。".repeat(400);
		window.__store.set({ eventNodes: [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "问" }] },
			{ kind: "assistant", seq: 2, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "text", text: longText }] },
			{ kind: "user", seq: 3, time: 3000, turn: 2, content: [{ kind: "text", text: "再问" }] }
		], requests: [], callSchemas: new Map(), runningCalls: [], partial: null });
		await tick(900);
		const optsU = () => [...document.querySelectorAll("[role=option]")];
		const selU = () => optsU().map((o) => o.getAttribute("aria-selected")).indexOf("true");
		const stepU = optsU().find((o) => /步/.test(o.getAttribute("aria-label") || ""));
		if (stepU === void 0) fail("the long-answer fixture produced no step station");
		else {
			stepU.click();
			await tick(600);
			const bodyU = document.querySelector(".dstv_dBody");
			if (bodyU === null) fail("no detail body to scroll");
			else if (bodyU.scrollHeight <= bodyU.clientHeight + 1) fail("the long-answer fixture did not overflow, so this case cannot be exercised");
			else {
				bodyU.setAttribute("tabindex", "-1");
				bodyU.focus();
				const beforeU = selU();
				const playU = document.querySelector(".dstv_transport button");
				const playTextU = playU === null ? "" : String(playU.textContent);
				for (const key of ["PageDown", "ArrowDown", " "]) {
					bodyU.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
					await tick(200);
				}
				if (selU() !== beforeU) fail("PageDown/Space inside a scrollable body changed the station (" + beforeU + " -> " + selU() + ")");
				const playNow = document.querySelector(".dstv_transport button");
				if (playTextU !== (playNow === null ? "" : String(playNow.textContent))) fail("Space inside a scrollable body toggled playback");
				// At the bottom the key must fall through to station navigation again.
				bodyU.scrollTop = bodyU.scrollHeight;
				await tick(150);
				const atBottomU = selU();
				bodyU.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
				await tick(400);
				if (selU() === atBottomU) fail("at the bottom of the body PageDown no longer falls through to turn navigation");
				info.scrollKeys = { stationHeld: beforeU, fellThroughAtBottom: selU() };
			}
		}
		window.__h.reset();
		await tick(300);
	}

	// 23v) a retry station must not print contract enums in a localised UI.
	// `retryState` is 'scheduled' | 'started' | 'cancelled', and the counter/code chips
	// were literal English ("retry #3/5", "code: rate_limit") — in a Chinese panel the
	// only localised part was the station's own name.
	{
		window.__store.set({ eventNodes: [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "q" }] },
			{ kind: "model-retry", seq: 4, time: 4000, turn: 1, step: 1, provider: "p", retry: 3, maxRetries: 5, mode: "normal", retryState: "scheduled", failure: { name: "E", code: "rate_limit", message: "m" } }
		], requests: [], callSchemas: new Map(), runningCalls: [], partial: null });
		await tick(700);
		const rv = [...document.querySelectorAll("[role=option]")].find((o) => /重试/.test(o.getAttribute("aria-label") || ""));
		if (rv === void 0) fail("the retry fixture produced no station");
		else {
			rv.click();
			await tick(400);
			const zhText = (document.querySelector(".dstv_dBody") || { textContent: "" }).textContent || "";
			if (/scheduled|started|cancelled/.test(zhText)) fail("the Chinese retry panel prints a raw retryState enum: " + JSON.stringify(zhText.slice(0, 120)));
			if (!/第 3 次重试/.test(zhText)) fail("the Chinese retry panel does not localise the retry counter: " + JSON.stringify(zhText.slice(0, 120)));
			if (!/错误码/.test(zhText)) fail("the Chinese retry panel does not localise the error code chip: " + JSON.stringify(zhText.slice(0, 120)));
			info.retryI18n = zhText.slice(0, 60);
		}
		window.__h.reset();
		await tick(250);
	}



	// 23y) an orphaned tool result must say WHY, not just WHAT. The badge already
	// said "the call is not in the window", which sends a reader who does not know
	// about compaction looking for a plugin bug; measured on a real session, all 45
	// orphans sat at a compaction boundary.
	{
		window.__h.reset();
		await tick(300);
		window.__store.set({
			eventNodes: [
				{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "问" }] },
				{ kind: "tool-result", seq: 10, time: 2000, turn: 1, step: 1, callId: "call-outer", call: { name: "bash" }, content: [{ type: "text", text: "孤立结果正文" }] }
			],
			requests: [], callSchemas: new Map(), runningCalls: [], partial: null
		});
		await tick(700);
		const orphan = [...document.querySelectorAll("[role=option]")].find((o) => /孤立工具结果/.test(o.getAttribute("aria-label") || ""));
		if (orphan === void 0) fail("the orphan fixture produced no orphan station");
		else {
			orphan.click();
			await tick(300);
			const hint = document.querySelector(".dstv_detail .dstv_dHint");
			if (hint === null) fail("the orphan detail shows no explanation of why the call is missing");
			else {
				const why = hint.textContent || "";
				if (!/上下文压缩/.test(why)) fail("the orphan explanation does not mention compaction: " + JSON.stringify(why.slice(0, 60)));
				if (/\*\*/.test(why)) fail("the orphan explanation leaks markdown asterisks into plain text");
			}
			const body = document.querySelector(".dstv_detail .dstv_dBody");
			if (body !== null && /\*\*/.test(body.textContent || "")) fail("the orphan detail body leaks markdown asterisks");
		}
		window.__h.reset();
		await tick(250);
	}

	return JSON.stringify({ failures, info });
})()

