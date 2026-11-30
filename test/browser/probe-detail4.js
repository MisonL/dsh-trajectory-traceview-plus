/* Fifth half of the browser assertions (see probe.js for the header comment).

   Small on purpose: the earlier halves sit close to the `agent-browser eval` 30s ceiling
   (an over-long eval fails with "Resource temporarily unavailable", not with a red
   assertion), so new cases get their own short file instead of extending a full one. */
(async () => {
	const failures = [];
	const info = {};
	const fail = (m) => failures.push(m);
	const tick = (ms) => new Promise((r) => setTimeout(r, ms));

	// 23x) A request whose `prompt` is ABSENT must still show the system prompt that
	// `systemFrom` recovered. `RequestView.prompt` is optional — it is missing exactly
	// when the request header fell outside the loaded window, which is the one case the
	// `systemPrompts` fallback exists for. The section used to be gated on
	// `req.prompt !== null`, so for that case the fold's recovered text was thrown away
	// and the panel simply showed no system prompt at all (verified: the section vanished
	// while the same fixture WITH `prompt` displayed it).
	{
		window.__h.reset();
		await tick(300);
		const cases = [
			["prompt present, empty system", { prompt: { config: { provider: "p", model: "m" }, system: "", tools: [] } }],
			["prompt ABSENT", {}]
		];
		for (const [label, extra] of cases) {
			window.__store.set({
				systemPrompts: [{ seq: 100, time: 900, turn: 1, step: 1, text: "窗口外的系统提示ABC", update: false }],
				eventNodes: [
					{ kind: "user", seq: 1, time: 1000, turn: 1, content: [{ type: "text", text: "问" }] },
					{ kind: "assistant", seq: 300, time: 4000, turn: 1, step: 1, messageId: "m1", blocks: [{ kind: "text", text: "答" }] }
				],
				requests: [{
					purpose: "assistant", turn: 1, step: 1, startSeq: 250, status: "complete",
					providerMetadata: { provider: "p", model: "m" }, startedAt: 3500, completedAt: 4000,
					...extra
				}],
				callSchemas: new Map(), runningCalls: [], partial: null
			});
			await tick(700);
			const station = [...document.querySelectorAll(".dstv_station")].find((o) => /步骤/.test(o.getAttribute("aria-label") || ""));
			if (station === void 0) { fail("the systemFrom fixture produced no step station"); break; }
			station.click();
			await tick(250);
			const tab = [...document.querySelectorAll("button.dstv_tab")].find((x) => (x.textContent || "").indexOf("原始请求") >= 0);
			if (tab === void 0) { fail("no request tab for the systemFrom check"); break; }
			tab.click();
			await tick(350);
			const body = document.querySelector(".dstv_detail .dstv_dBody");
			const text = body === null ? "" : (body.textContent || "");
			if (text.indexOf("窗口外的系统提示ABC") < 0) fail("the inherited system prompt was not shown when " + label + " — the reader is told the model saw nothing");
			if (text.indexOf("来自窗口外的系统事件") < 0) fail("the recovered system prompt is not labelled as coming from outside the window when " + label);
			if (/0 字/.test(text)) fail("the request page reports 0 chars for a request that does have a system prompt when " + label);
			info["systemFrom_" + label.replace(/[^a-z]+/gi, "_")] = "ok";
		}
		window.__h.reset();
		await tick(250);
	}

	return JSON.stringify({ failures, info });
})()
