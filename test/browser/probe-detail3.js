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

	// 23h) follow mode must NOT drag the view when the reader is on an older station.
	// 23c pins the "at the tip" half; this is the other half. A `followTipRef` that stayed
	// true would still pass 23c while yanking the viewport away from whatever the reader
	// deliberately opened.
	{
		const mkF = (n) => {
			const out = [];
			for (let i = 1; i <= n; i += 1) out.push({ kind: "user", seq: i * 10, time: 1000 + i * 1000, turn: i, content: [{ type: "text", text: "F" + i }] });
			return out;
		};
		const base = { requests: [], callSchemas: {}, runningCalls: {}, partial: null };
		const sc = document.querySelector(".dstv_scroller");
		const followBtn = () => [...document.querySelectorAll("button")].find((b) => /跟随/.test(((b.title || "") + (b.getAttribute("aria-label") || ""))));
		const atEnd = () => Math.abs(sc.scrollLeft + sc.clientWidth - sc.scrollWidth) < 8;
		const optsF = () => [...document.querySelectorAll("[role=option]")];
		if (sc === null) fail("no scroller for the follow-negative check");
		else if (followBtn() === void 0) fail("the follow toggle is missing (negative check)");
		else {
			window.__store.set(Object.assign({ eventNodes: mkF(12) }, base));
			await tick(450);
			if (followBtn().getAttribute("aria-pressed") !== "true") { followBtn().click(); await tick(250); }
			optsF()[3].click();
			await tick(300);
			// Selecting a station turns follow OFF by design; turn it back on to test the pin.
			if (followBtn().getAttribute("aria-pressed") !== "true") { followBtn().click(); await tick(250); }
			const beforeLeft = Math.round(sc.scrollLeft);
			window.__store.set(Object.assign({ eventNodes: mkF(13) }, base));
			await tick(500);
			const afterLeft = Math.round(sc.scrollLeft);
			if (atEnd()) fail("follow dragged the view to the newest station while the reader was on station 4 (scrollLeft " + beforeLeft + " -> " + afterLeft + ")");
			if (afterLeft !== beforeLeft) fail("follow scrolled " + beforeLeft + " -> " + afterLeft + " although the reader was on an older station");
			info.followNegative = { beforeLeft, afterLeft };
			window.__store.set(Object.assign({ partial: null }, healthySnap));
			await tick(250);
		}
	}

	// 23i) a huge message must not be poured into the DOM, and must not be LOST either.
	// `dstv_clamp4` hides the overflow but the text node and the `title` attribute kept the
	// whole string: 1 MB of assistant text painted in 1,575 ms with 1,000,007 characters in
	// the DOM (the tooltip alone carried the megabyte). The card now clamps; copy must still
	// hand over every byte.
	{
		const base = { requests: [], callSchemas: {}, runningCalls: {}, partial: null };
		const HUGE = "z".repeat(1e6);
		window.__store.set(Object.assign({ eventNodes: [{ kind: "user", seq: 1, time: 1, turn: 1, content: [{ type: "text", text: HUGE }] }] }, base));
		await tick(450);
		const inner = document.querySelector(".dstv_station .dstv_text");
		if (inner === null) fail("no station text node for the huge-message check");
		else {
			const shown = (inner.textContent || "").length;
			const tip = (inner.getAttribute("title") || "").length;
			if (shown > 20400) fail("the card rendered " + shown + " characters of a 1 MB message into the DOM");
			if (tip > 500) fail("the card tooltip carries " + tip + " characters");
			if (!/…$/.test(inner.textContent || "")) fail("the clamped card text does not say it was cut");
			// The full text must still be reachable: select the station and copy from the panel.
			const rootEl = document.querySelector(".dstv_root");
			const opts = [...document.querySelectorAll("[role=option]")];
			opts[0].click();
			await tick(400);
			const copyBtn = [...document.querySelectorAll(".dstv_root button")].find((b) => (b.getAttribute("aria-label") || "").indexOf("复制") >= 0 || (b.title || "").indexOf("复制") >= 0);
			if (copyBtn === void 0) fail("no copy button in the detail panel for the huge-message check");
			else {
				copyBtn.click();
				await tick(500);
				const tail = wrote.slice(-1)[0];
				const last = tail === void 0 ? "" : String(tail);
				// A lower bound, not equality: this button copies the whole step, which is the
				// 1 MB body plus its headings (measured 1,000,088). The property under test is
				// that clamping the CARD does not clamp what you get out of the panel.
				if (last.length < 1e6) {
					fail("copying a clamped card handed over only " + last.length + " characters of a 1000000-character message");
				}
				info.huge = { shown, tip, copied: last.length };
			}
			window.__store.set(Object.assign({ partial: null }, healthySnap));
			await tick(250);
		}
	}

	// 23j) three presses of → inside one tick must advance three stations.
	// The step functions read `revealed` from the render closure, so repeats that arrive
	// before React re-renders all saw the SAME value and collapsed into one step. Real key
	// auto-repeat sits on that boundary. They now use the functional form.
	{
		const mkA = (n) => {
			const out = [];
			for (let i = 1; i <= n; i += 1) out.push({ kind: "user", seq: i * 10, time: 1000 + i * 1000, turn: i, content: [{ type: "text", text: "A" + i }] });
			return out;
		};
		const base = { requests: [], callSchemas: {}, runningCalls: {}, partial: null };
		window.__store.set(Object.assign({ eventNodes: mkA(10) }, base));
		await tick(450);
		const rootK = document.querySelector(".dstv_root");
		const selIdx = () => [...document.querySelectorAll("[role=option]")].findIndex((o) => o.getAttribute("aria-selected") === "true");
		rootK.focus();
		rootK.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
		await tick(250);
		if (selIdx() !== 0) fail("Home did not land on the first station before the repeat check (" + selIdx() + ")");
		else {
			// One tick, three presses — no chance for React to re-render in between.
			for (let i = 0; i < 3; i += 1) {
				rootK.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
			}
			await tick(400);
			const landed = selIdx();
			if (landed !== 3) fail("three → presses in one tick advanced to station " + (landed + 1) + " instead of 4 (repeats were merged)");
			info.repeat = { landed };
			window.__store.set(Object.assign({ partial: null }, healthySnap));
			await tick(250);
		}
	}

	// 23k) an anchor OUTSIDE the window must page backwards until it is covered.
	// README §2's headline promise is "paste an anchor, press Enter, land on it". The probe
	// only ever tested an anchor INSIDE the loaded window and the "not in this window" note —
	// the paging loop between those two states was never exercised, because the fixture's
	// `loadOlder` resolved instantly and loaded nothing. It now really prepends, so this can
	// be driven end to end.
	{
		const mkN = (from, to) => {
			const out = [];
			for (let i = from; i <= to; i += 1) out.push({ kind: "user", seq: i, time: 1000 + i * 1000, turn: i, content: [{ type: "text", text: "N" + i }] });
			return out;
		};
		const base = { requests: [], callSchemas: {}, runningCalls: {}, partial: null };
		if (window.__sessionStore) window.__sessionStore.set(Object.assign({}, window.__sessionStore.value, { hasMore: true, loadingOlder: false }));
		window.__store.set(Object.assign({ eventNodes: mkN(100, 109) }, base));
		await tick(500);
		const box = document.querySelector("input.dstv_anchorInput");
		const optsN = () => [...document.querySelectorAll("[role=option]")];
		if (box === null) fail("no anchor box for the paging-jump check");
		else if (optsN().length !== 10) fail("the fixture did not start at 10 stations (" + optsN().length + ")");
		else {
			const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
			setter.call(box, "tvp1:e97");
			box.dispatchEvent(new Event("input", { bubbles: true }));
			box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			// The fixture prepends 3 stations per page after a 60 ms delay.
			let landed = -1;
			for (let i = 0; i < 10 && landed < 0; i += 1) {
				await tick(300);
				landed = optsN().findIndex((o) => o.getAttribute("aria-selected") === "true");
			}
			const grew = optsN().length;
			const note = [...document.querySelectorAll(".dstv_chip.warn")].map((e) => (e.textContent || "").trim()).join("/");
			if (grew <= 10) fail("pasting an anchor outside the window loaded no older history (" + grew + " stations)");
			if (landed !== 0) fail("pasting tvp1:e97 selected station " + landed + " after paging, expected the first (seq 97)");
			if (/不在当前窗口/.test(note)) fail("the anchor WAS reachable by paging but the panel said it is not in the window: " + JSON.stringify(note));
			info.anchorPaging = { stations: grew, landed, note };
			window.__sessionStore.set(Object.assign({}, window.__sessionStore.value, { hasMore: false }));
			window.__store.set(Object.assign({ partial: null }, healthySnap));
			await tick(250);
		}
	}

	// 23l) the card must tell a compaction REPLAY apart from a missing call.
	// Both used to read "调用不在窗口内". For a replay that is simply false, and it sends
	// the reader hunting for a bug that is not there.
	{
		const base = { requests: [], callSchemas: {}, runningCalls: {}, partial: null };
		window.__store.set(Object.assign({ eventNodes: [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "问" }] },
			{ kind: "assistant", seq: 2, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "tool-call", callId: "REPLAYED", name: "read", argsRaw: "{}" }] },
			{ kind: "tool-result", seq: 3, time: 3000, turn: 1, step: 1, callId: "REPLAYED", name: "read", callTime: 2000, content: [{ type: "text", text: "FILE" }] },
			{ kind: "user", seq: 50, time: 50000, turn: 2, content: [{ type: "text", text: "二" }] },
			{ kind: "tool-result", seq: 2085, time: 60000, turn: 2, step: 1, callId: "REPLAYED", name: "read", callTime: null, content: [{ type: "text", text: "FILE" }] },
			{ kind: "tool-result", seq: 3000, time: 70000, turn: 3, step: 1, callId: "NEVER-SEEN", name: "x", callTime: null, content: [{ type: "text", text: "OTHER" }] }
		] }, base));
		await tick(500);
		const cards = [...document.querySelectorAll("[role=option]")];
		const replayedCard = cards.find((o) => /压缩重放/.test(o.getAttribute("aria-label") || ""));
		const genuineCard = cards.filter((o) => /孤立工具结果/.test(o.getAttribute("aria-label") || ""));
		if (replayedCard === void 0) fail("the compaction replay is not labelled as a replay on screen (" + JSON.stringify(cards.map((o) => o.getAttribute("aria-label"))) + ")");
		else if (genuineCard.length !== 1) fail("expected exactly one genuine orphan, found " + genuineCard.length);
		else {
			const replayChip = [...replayedCard.querySelectorAll(".dstv_chip")].map((c) => (c.textContent || "").trim()).join("|");
			const genuineChip = [...genuineCard[0].querySelectorAll(".dstv_chip")].map((c) => (c.textContent || "").trim()).join("|");
			if (!/相同/.test(replayChip)) fail("the replay card's chip does not point at the original result: " + JSON.stringify(replayChip));
			if (!/不在窗口内/.test(genuineChip)) fail("the genuine orphan lost its 'outside the window' chip: " + JSON.stringify(genuineChip));
			info.replay = { replayChip, genuineChip };
		}
		window.__store.set(Object.assign({ partial: null }, healthySnap));
		await tick(250);
	}

	// 23m) a window that starts mid-conversation must still show the real system prompt.
	// `prompt.system` is empty in that case (contract), and the panel used to print
	// "0 字" + "…" — claiming the model ran without a system prompt.
	{
		const base = { callSchemas: new Map(), runningCalls: [], partial: null };
		window.__store.set(Object.assign({
			eventNodes: [
				{ kind: "user", seq: 100, time: 1000, turn: 1, content: [{ type: "text", text: "问" }] },
				{ kind: "assistant", seq: 101, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "text", text: "答" }] }
			],
			systemPrompts: [{ seq: 2, time: 500, turn: 0, step: 0, text: "你是助手，这是被窗口切掉的系统提示。", update: false }],
			requests: [{ purpose: "assistant", turn: 1, step: 1, status: "complete", startSeq: 100, startedAt: 900, completedAt: 2500, prompt: { system: "", tools: [], config: {} } }]
		}, base));
		await tick(700);
		const optsS = [...document.querySelectorAll("[role=option]")];
		if (optsS.length < 2) fail("the system-prompt fixture did not render two stations");
		else {
			optsS[1].click();
			await tick(500);
			const reqTab = [...document.querySelectorAll("button.dstv_tab")].find((x) => (x.textContent || "").indexOf("原始请求") >= 0);
			if (reqTab === void 0) fail("no 原始请求 tab for the system-prompt check");
			else {
				reqTab.click();
				await tick(600);
				const body = document.querySelector(".dstv_root").textContent || "";
				if (!/被窗口切掉的系统提示/.test(body)) fail("the system prompt that sits outside the window was not shown at all");
				if (!/来自窗口外的系统事件 e2/.test(body)) fail("the recovered system prompt is not labelled as coming from outside the window");
				if (/0 字/.test(body)) fail("the request page still reports 0 chars for a request that does have a system prompt");
				info.sysOutside = { ok: true };
			}
		}
		window.__store.set(Object.assign({ partial: null }, healthySnap));
		await tick(250);
	}

	// 23n) every number in the KPI strip must survive the export.
	// Screen said "900 ms 工具总耗时"; the export header said nothing about it.
	{
		const mkE = (n) => {
			const out = [];
			for (let i = 1; i <= n; i += 1) {
				out.push({ kind: "user", seq: i * 10, time: 1000 + i * 1000, turn: i, content: [{ type: "text", text: "问" + i }] });
				out.push({ kind: "assistant", seq: i * 10 + 1, time: 1500 + i * 1000, turn: i, step: 1, messageId: "m" + i, blocks: [{ kind: "tool-call", callId: "c" + i, name: "bash", argsRaw: "{}" }] });
				out.push({ kind: "tool-result", seq: i * 10 + 2, time: 1800 + i * 1000, turn: i, step: 1, callId: "c" + i, name: "bash", callTime: 1500 + i * 1000, content: [{ type: "text", text: "输出" }] });
			}
			return out;
		};
		window.__store.set(Object.assign({ eventNodes: mkE(2) }, { requests: [], callSchemas: new Map(), runningCalls: [], partial: null }));
		await tick(600);
		const kpiStrip = [...document.querySelectorAll(".dstv_kpi")].map((e) => (e.textContent || "").replace(/\s+/g, " ").trim());
		const durText = kpiStrip.find((x) => /耗时|time/i.test(x)) || "";
		const durNum = (durText.match(/(\d+(?:\.\d+)?)/) || [])[1] || "";
		if (durNum === "") fail("the KPI strip shows no tool-time number to compare against");
		else {
			const btn = [...document.querySelectorAll(".dstv_root button")].find((b) => /Markdown/.test(b.textContent || ""));
			if (btn === void 0) fail("no export button for the KPI/export check");
			else {
				btn.click();
				await tick(700);
				const md = String(wrote[wrote.length - 1] || "");
				const head = md.split("\n").slice(0, 6).join("\n");
				if (!/工具总耗时|Tool time/.test(head)) fail("the export header does not carry the tool-time KPI at all");
				if (durNum !== "" && head.indexOf(durNum) < 0) fail("the export header omits the tool-time number shown on screen (" + durText + ")");
				info.exportKpi = { durText, found: head.indexOf(durNum) >= 0 };
			}
		}
		window.__store.set(Object.assign({ partial: null }, healthySnap));
		await tick(250);
	}

	// 23o) the match counter must follow a LIVE partial.
	// The probe pinned the counter's behaviour for a static window, and the streaming
	// groups pinned what a partial renders — nobody pinned the two together. The counter
	// is derived from the same station list the partial rebuilds, so a cache key that
	// ignored streaming would leave it frozen at a stale number while the card updated.
	{
		const baseS = { requests: [], callSchemas: new Map(), runningCalls: [] };
		const nodesS = [
			{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "找关键词 alpha" }] },
			{ kind: "assistant", seq: 2, time: 2000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "text", text: "这里有 alpha" }] }
		];
		window.__store.set(Object.assign({ eventNodes: nodesS, partial: null }, baseS));
		await tick(600);
		const inputS = document.querySelector("input.dstv_searchInput:not(.dstv_anchorInput)");
		if (inputS === null) fail("the search input vanished before the live-counter check");
		else {
			const setterS = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inputS), "value").set;
			setterS.call(inputS, "alpha");
			inputS.dispatchEvent(new Event("input", { bubbles: true }));
			await tick(350);
			const counterS = () => (document.querySelector(".dstv_searchCount") || {}).textContent || "";
			const typed = counterS();
			if (!/\/\s*2\b/.test(typed)) fail("expected 2 matches for a static window, got " + JSON.stringify(typed));
			window.__store.set(Object.assign({ eventNodes: nodesS, partial: { turn: 1, step: 2, blocks: [{ kind: "text", text: "新的 alpha 正在输出" }] } }, baseS));
			await tick(450);
			if (!/\/\s*3\b/.test(counterS())) fail("the counter did not follow a partial that adds a match: " + JSON.stringify(counterS()));
			window.__store.set(Object.assign({ eventNodes: nodesS, partial: { turn: 1, step: 2, blocks: [{ kind: "text", text: "不含关键词的输出" }] } }, baseS));
			await tick(450);
			if (!/\/\s*2\b/.test(counterS())) fail("the counter did not drop back when the partial lost its match: " + JSON.stringify(counterS()));
			info.searchLive = { typed, final: counterS() };
		}
		// Restore the SHARED healthy snapshot, not the local fixture: these two groups run
		// right before the English-chrome probe, which needs a window that has a step
		// station in it. Restoring the local 4-user-message window left it with none and
		// the next file failed with "no step station to open the English detail panel on".
		window.__store.set(Object.assign({}, healthySnap));
		await tick(250);
	}

	// 23p) replay must keep advancing when new events arrive mid-play.
	// Replay keys its interval on `[playing, speedMs, N]`; a new event changes `N`, which
	// REBUILDS the interval. If the rebuild dropped the playhead, the reader would see
	// replay freeze the moment the model emitted anything — a real scenario, not a corner.
	{
		const baseP = { requests: [], callSchemas: new Map(), runningCalls: [] };
		const mkP = (n) => { const o = []; for (let i = 1; i <= n; i += 1) o.push({ kind: "user", seq: i * 10, time: 1000 + i * 1000, turn: i, content: [{ type: "text", text: "Q" + i }] }); return o; };
		const selP = () => { const a = [...document.querySelectorAll("[role=option]")].map((o, i) => o.getAttribute("aria-selected") === "true" ? i : -1).filter((i) => i >= 0); return a.length ? a[0] : -1; };
		window.__store.set(Object.assign({ eventNodes: mkP(4), partial: null }, baseP));
		await tick(600);
		const playP = [...document.querySelectorAll("button")].find((b) => /开始回放/.test((b.getAttribute("aria-label") || "") + (b.textContent || "")));
		if (playP === void 0) fail("no replay button for the mid-play check");
		else {
			playP.click();
			await tick(300);
			const atStart = selP();
			// New event arrives while playing: the window grows 4 -> 5.
			window.__store.set(Object.assign({ eventNodes: mkP(4).concat([{ kind: "user", seq: 99, time: 99000, turn: 9, content: [{ type: "text", text: "新来的" }] }]), partial: null }, baseP));
			const advanced = await waitFor(() => selP() > atStart, 6000);
			if (!advanced) fail("replay froze when a new event arrived mid-play (" + atStart + " -> " + selP() + ")");
			else if (selP() >= 5) fail("replay advanced past the last station: " + selP());
			info.replayLive = { atStart, landed: selP(), stations: document.querySelectorAll("[role=option]").length };
			const pauseP = [...document.querySelectorAll("button")].find((b) => /暂停/.test((b.getAttribute("aria-label") || "") + (b.textContent || "")));
			if (pauseP !== void 0) { pauseP.click(); await tick(250); }
		}
		// Restore the SHARED healthy snapshot, not the local fixture: these two groups run
		// right before the English-chrome probe, which needs a window that has a step
		// station in it. Restoring the local 4-user-message window left it with none and
		// the next file failed with "no step station to open the English detail panel on".
		window.__store.set(Object.assign({}, healthySnap));
		await tick(250);
	}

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



	return JSON.stringify({ failures, info });
})()
