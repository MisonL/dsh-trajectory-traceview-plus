/* Harness fixture: mount the plugin's real slot component with stub host services.
   Everything below is a stand-in for the host: the component itself is the shipped code. */
(function () {
	var React = require("react");
	var ReactDOM = require("react-dom/client");
	var runtimeErrors = [];
	window.__errors = runtimeErrors;
	window.addEventListener("error", function (e) { runtimeErrors.push(String(e.message)); });
	window.addEventListener("unhandledrejection", function (e) { runtimeErrors.push("unhandled: " + String(e.reason)); });

	/* ---- external store so the component re-renders like it does in the host ---- */
	function makeStore(initial) {
		var s = { value: initial, subs: new Set() };
		s.set = function (next) { s.value = next; s.subs.forEach(function (f) { f(); }); };
		s.hook = function (selector) {
			var st = React.useState(0);
			var force = st[1];
			React.useEffect(function () {
				var fn = function () { force(function (n) { return n + 1; }); };
				s.subs.add(fn);
				return function () { s.subs.delete(fn); };
			}, []);
			return selector === void 0 ? s.value : selector(s.value);
		};
		return s;
	}

	/* ---- session fixture: multi-turn, tools, an error, a compaction, a retry ---- */
	function buildNodes(opts) {
		var o = opts || {};
		var nodes = [];
		var seq = 0;
		var base = Date.UTC(2026, 10, 20, 2, 0, 0);
		nodes.push({ kind: "user", seq: ++seq, time: base, turn: 1, content: [{ type: "text", text: "帮我看看这个报错：TypeError: x is undefined" }] });
		nodes.push({
			kind: "assistant", seq: ++seq, time: base + 800, turn: 1, step: 1, messageId: "m1",
			blocks: [
				{ kind: "reasoning", text: "先复现，再看堆栈。" },
				{ kind: "text", text: "我先列一下目录，确认项目结构。" },
				{ kind: "tool-call", callId: "c1", name: "pwsh", argsRaw: "{\"cmd\":\"Get-ChildItem\"}" }
			]
		});
		nodes.push({ kind: "tool-result", seq: ++seq, time: base + 2600, turn: 1, step: 1, callId: "c1", callTime: base + 900, name: "pwsh", content: [{ type: "text", text: "src/ test/ package.json" }], isError: false });
		nodes.push({
			kind: "assistant", seq: ++seq, time: base + 3200, turn: 1, step: 2, messageId: "m2",
			blocks: [
				{ kind: "text", text: "目录里没有 config.js，所以那条报错来自旧的缓存。" },
				{ kind: "tool-call", callId: "c2", name: "read", argsRaw: "{\"path\":\"src/index.js\"}" }
			]
		});
		nodes.push({ kind: "tool-result", seq: ++seq, time: base + 3400, turn: 1, step: 2, callId: "c2", callTime: base + 3250, name: "read", content: [{ type: "text", text: "export const x = 1;" }], isError: true, error: { name: "ENOENT", message: "no such file" } });
		nodes.push({ kind: "user", seq: ++seq, time: base + 120000, turn: 2, content: [{ type: "text", text: "那就直接改吧" }] });
		nodes.push({
			kind: "assistant", seq: ++seq, time: base + 121000, turn: 2, step: 1, messageId: "m3",
			blocks: [
				{ kind: "reasoning", text: "改之前先备份。" },
				{ kind: "text", text: "好的，我改一下并跑测试。" },
				{ kind: "tool-call", callId: "c3", name: "bash", argsRaw: "{\"cmd\":\"npm test\"}" }
			]
		});
		nodes.push({ kind: "tool-result", seq: ++seq, time: base + 330000, turn: 2, step: 1, callId: "c3", callTime: base + 122000, name: "bash", content: [{ type: "text", text: "128 passing" }], isError: false, subCalls: [{ callId: "s1", name: "jest", argsRaw: "{}" }] });
		nodes.push({ kind: "compaction", seq: ++seq, time: base + 400000, turn: 3, summary: "早期 12 轮对话压缩成摘要：修了 undefined 报错，补了 3 个测试。", shadowedItemCount: 12, shadowedTokenCount: 34000 });
		nodes.push({ kind: "turn-error", seq: ++seq, time: base + 500000, turn: 4, message: "上游返回 429 限流，重试 3 次后放弃", code: "RATE_LIMIT" });
		nodes.push({ kind: "model-retry", seq: ++seq, time: base + 501000, turn: 5, retry: 2, maxRetries: 5, provider: "deepseek", retryState: "waiting", failure: { message: "429 from upstream", code: "429" } });
		nodes.push({ kind: "unknown", seq: ++seq, time: base + 502000, turn: 6, type: "future-event-kind", data: { note: "本版本不认识的事件" } });
		if (o.extraTurns) {
			for (var t = 7; t < 7 + o.extraTurns; t += 1) {
				nodes.push({ kind: "user", seq: ++seq, time: base + 600000 + t * 1000, turn: t, content: [{ type: "text", text: "第 " + t + " 轮问题" }] });
				nodes.push({ kind: "assistant", seq: ++seq, time: base + 600000 + t * 1000 + 500, turn: t, step: 1, messageId: "m" + t, blocks: [{ kind: "text", text: "第 " + t + " 轮回答" }] });
			}
		}
		if (o.streaming) {
			nodes.push({ kind: "user", seq: ++seq, time: base + 900000, turn: 20, content: [{ type: "text", text: "流式输出测试" }] });
		}
		return nodes;
	}

	function buildRequests() {
		return [
			{ purpose: "assistant", turn: 1, step: 1, status: "ok", startSeq: 2, startedAt: 1, completedAt: 901, requestConfig: { model: "deepseek-chat", provider: "deepseek", temperature: 0.3 }, usage: { inputTokens: 500, outputTokens: 40, cacheReadTokens: 320, cacheWriteTokens: 60, reasoningTokens: 12 }, prompt: { system: "你是助手。\n请遵守规则。", tools: [{ name: "pwsh", description: "run" }] } },
			{ purpose: "assistant", turn: 1, step: 2, status: "error", startSeq: 4, startedAt: 1, completedAt: 400, requestConfig: { model: "deepseek-chat", provider: "deepseek" }, usage: { inputTokens: 140, outputTokens: 10 }, error: { name: "ENOENT", message: "no such file" }, prompt: { system: "你是助手。\n请遵守规则。\n新增一条。", tools: [{ name: "pwsh", description: "run" }, { name: "read", description: "read" }] }, promptChange: { kind: "system-and-tools", previous: { system: "你是助手。\n请遵守规则。", tools: [{ name: "pwsh", description: "run" }] } } },
			{ purpose: "assistant", turn: 2, step: 1, status: "ok", startSeq: 7, startedAt: 1, completedAt: 500, requestConfig: { model: "deepseek-chat", provider: "deepseek", reasoningEffort: "high" }, usage: { inputTokens: 300, outputTokens: 90 }, prompt: { system: "你是助手。", tools: [] }, promptChange: { kind: "system-and-tools", previous: { system: "你是助手。\n请遵守规则。\n新增一条。", tools: [{ name: "pwsh", description: "run" }, { name: "read", description: "read" }] } } }
		];
	}

	// `callSchemas` is a ReadonlyMap in the official TrajectorySnapshot, not a plain object.
// The fixture shipped `{}` for a year, which the plugin correctly treats as "no schemas" —
// so the schema path had data in no browser test at all. Real hosts send a Map.
	var store = makeStore({
		eventNodes: buildNodes({ extraTurns: 3 }),
		requests: buildRequests(),
		callSchemas: new Map([
			["c1", { name: "pwsh", description: "Run a PowerShell command", parameters: { type: "object", properties: { cmd: { type: "string" } } } }]
		]),
		runningCalls: [],
		partial: null
	});
	var sessionStore = makeStore({ openState: "open", hasMore: true, historyLoadStatus: "idle", loadingOlder: false });
	// How many prepared "older" pages the fixture hands back before it says hasMore=false.
	var olderPagesDrained = 0;
	window.__store = store;
	window.__sessionStore = sessionStore;

	var host = {
		localeDicts: {},
		register: function (ns, dicts) { host.localeDicts[ns] = dicts; },
		// Which dictionary to read. The panel ships zh + en, and nothing in a browser
		// test ever rendered the English one — a hardcoded Chinese literal would have
		// shown up only to an English user. `__setLocale` re-renders against `en` so the
		// probe can assert the chrome carries no CJK (§13.69).
		lang: "zh",
		bind: function (ns) {
			return function (key, vars) {
				var d = host.localeDicts[ns] || {};
				var dict = d[host.lang] || d.zh;
				var s = (dict && dict[key] !== void 0) ? dict[key] : key;
				if (vars) { for (var k in vars) s = s.split("{" + k + "}").join(String(vars[k])); }
				return s;
			};
		}
	};
	var captured = null;
	var ctx = {
		effect: function (fn) { fn(); },
		locale: host,
		// `loadOlder` used to resolve instantly and load NOTHING, so the anchor-jump loop
		// ("paste an anchor, page backwards until it is covered") could never reach a real
		// page and that whole path was untested end to end. It now prepends one older turn
		// after a short delay and flips `hasMore` off when the fixture runs out, so the probe
		// can drive a REAL paging jump — and cancel one halfway through.
		sessions: {
			binding: function () {
				return {
					session: {
						getSnapshot: function () { return sessionStore.value; },
						loadOlder: function () {
							if (olderPagesDrained >= 3) {
								sessionStore.set(Object.assign({}, sessionStore.value, { hasMore: false }));
								return Promise.resolve();
							}
							olderPagesDrained += 1;
							return new Promise(function (resolve) {
								setTimeout(function () {
									var cur = store.value.eventNodes || [];
									var firstSeq = cur.length > 0 ? Number(cur[0].seq) : 100;
									var older = [];
									for (var k = 3; k >= 1; k -= 1) {
										var q = firstSeq - k;
										older.push({ kind: "user", seq: q, time: Date.UTC(2026, 10, 19, 2, 0, 0) + q * 1000, turn: -k, content: [{ type: "text", text: "更早的问题 " + q }] });
									}
									store.set(Object.assign({}, store.value, { eventNodes: older.concat(cur) }));
									if (olderPagesDrained >= 3) sessionStore.set(Object.assign({}, sessionStore.value, { hasMore: false }));
									resolve();
								}, 60);
							});
						}
					}
				};
			}
		},
		slots: {
			inject: function (name, fn) { if (fn) fn(); },
			register: function (spec, Component) { captured = { spec: spec, Component: Component }; return {}; }
		}
	};
	window.__plugin.apply(ctx);
	if (captured === null) throw new Error("fixture: the plugin did not register a view");

	var extra = captured.spec.inject("session-1");
	var seat = document.getElementById("seat");
	var root = ReactDOM.createRoot(seat);
	var viewProps = {
		useSession: sessionStore.hook,
		useTrajectory: store.hook,
		t: host.bind("trajectoryTraceView"),
		viewRequest: null,
		completeViewRequest: function () {},
		loadOlder: extra.loadOlder,
		sessionKey: extra.sessionKey
	};
	if (new URLSearchParams(location.search).get("layout") === "free") document.documentElement.setAttribute("data-layout", "free");
	window.__render = function (overrides) {
		var p = Object.assign({}, viewProps, overrides || {});
		root.render(React.createElement(captured.Component, p));
	};
	window.__render();
	/**
	 * Switch the dictionary and REMOUNT. The probe uses this for the English pass.
	 *
	 * A plain re-render is not enough: `t` is one stable closure here, so every
	 * `useMemo(…, [t])` keeps its cached value and the panel re-renders with the
	 * PREVIOUS language baked into strings (measured: 22 station labels still Chinese
	 * after switching to en). A real host swaps the whole locale binding, which changes
	 * `t`'s identity — remounting reproduces that without me having to fake a new function.
	 */
	window.__setLocale = function (lang) {
		host.lang = lang === "en" ? "en" : "zh";
		window.__remount();
	};
	/**
	 * Switch the dictionary WITHOUT remounting — the shape a real host actually has.
	 *
	 * `__setLocale` above remounts only because the fixture hands the component one stable
	 * `t` closure; a real host swaps the locale binding, so `t` gets a NEW identity while the
	 * component instance stays alive. That is the case the element caches have to survive
	 * (they are keyed by station content and would otherwise keep the previous language's
	 * text), and remounting hides it completely: a fresh instance starts with empty caches.
	 */
	window.__setLocaleInPlace = function (lang) {
		host.lang = lang === "en" ? "en" : "zh";
		viewProps.t = host.bind("trajectoryTraceView");
		window.__render();
	};

	/* ---- helpers the tests drive from outside ---- */
	/**
	 * Mimic what the host does on a tab switch: unmount the panel and mount a fresh one.
	 * The probe uses this to prove view state survives a remount — and to prove it does
	 * NOT leak into another conversation.
	 */
	/**
	 * Deterministic in-page benchmark: N keyboard steps, each timed from dispatch to the
	 * frame that follows. Run it in the SAME browser session before and after a change —
	 * absolute numbers vary by machine, the ratio does not.
	 */
	window.__bench = function (steps) {
		return new Promise(function (resolve) {
			var root = document.querySelector(".dstv_root");
			if (root === null) { resolve(null); return; }
			root.focus();
			var n = steps === void 0 ? 24 : steps;
			var samples = [];
			var i = 0;
			var done = function () {
				if (i >= n) {
					samples.sort(function (a, b) { return a - b; });
					resolve({ n: samples.length, median: samples[Math.floor(samples.length / 2)], p90: samples[Math.floor(samples.length * 0.9)], min: samples[0], max: samples[samples.length - 1] });
					return;
				}
				i += 1;
				var t0 = performance.now();
				var before = document.querySelector("[role=option][aria-selected=true]");
				document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
				// Poll the DOM instead of waiting on rAF: a backgrounded window throttles rAF
				// to ~1 Hz and every sample would then measure the throttle, not the render.
				var poll = function () {
					var now = document.querySelector("[role=option][aria-selected=true]");
					if (now !== before || performance.now() - t0 > 500) { samples.push(Math.round(performance.now() - t0)); done(); return; }
					setTimeout(poll, 1);
				};
				setTimeout(poll, 1);
			};
			document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
			requestAnimationFrame(function () { requestAnimationFrame(done); });
		});
	};

	window.__remount = function (overrides) {
		root.unmount();
		root = ReactDOM.createRoot(seat);
		window.__render(overrides);
		return true;
	};
	/** Host theme switch, on the SAME element the host uses (<body>). */
	window.__setTheme = function (dark) {
		if (dark === true) document.body.setAttribute("data-ds-dark-theme", "true");
		else document.body.removeAttribute("data-ds-dark-theme");
		return document.body.hasAttribute("data-ds-dark-theme");
	};
	// Rebuild the seed snapshot from the fixture constructors. Each probe half used to
	// take its "known good" state from whatever the PREVIOUS half left in the store
	// (`window.__detailBase`), which made the files order-dependent in a way nothing
	// declared: a group that changed the store and did not restore it silently moved the
	// starting point of every later half. Building from scratch makes each half start
	// from the same place no matter what ran before it.
	//
	// The constructors are called again (not aliased) so a half that mutates its copy
	// cannot poison the seed for the next one.
	function seedSnap() {
		return {
			eventNodes: buildNodes({ extraTurns: 3 }),
			requests: buildRequests(),
			callSchemas: new Map([["c1", {
				name: "pwsh",
				description: "Run a PowerShell command",
				parameters: { type: "object", properties: { cmd: { type: "string" } } }
			}]]),
			runningCalls: [],
			partial: null
		};
	}
	window.__h = {
		reset: function () { store.set(seedSnap()); },
		seed: function () { return seedSnap(); },
		setNodes: function (nodes) { store.set(Object.assign({}, store.value, { eventNodes: nodes })); },
		setSnap: function (patch) { store.set(Object.assign({}, store.value, patch)); },
		setPartial: function (partial) { store.set(Object.assign({}, store.value, { partial: partial })); },
		setSession: function (patch) { sessionStore.set(Object.assign({}, sessionStore.value, patch)); },
		nodes: function () { return store.value.eventNodes; },
		errors: function () { return runtimeErrors.slice(); },
		ready: true
	};
})();
