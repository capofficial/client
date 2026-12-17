import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCsv, getRangeStart, isWithinRange, collectHistoryItems, historyItemToCells, formatPnlCell, getHistoryItemLeverage } from "../historyExportCsv.js";
import { startHistoryExportJob } from "../historyExportJob.js";
import { ADDRESS_ZERO, CHAINDATA } from "../config.js";

// The history API returns the asset as an ERC-20 contract address and does not include
// a `leverage` field. Use the real asset addresses from the app config so fixtures match
// what the table receives.
const ASSETS = CHAINDATA[42161].assets;
const ASSET_LABELS = Object.fromEntries(Object.entries(ASSETS).map(([label, addr]) => [addr.toLowerCase(), label]));
function labelForAsset(address) {
	return ASSET_LABELS[String(address || "").toLowerCase()];
}

function fmtForTest(locale = "en-GB") {
	return {
		getLabelForAsset: labelForAsset,
		formatDate: (ts) => (ts && ts * 1 != 0 ? new Date(ts * 1000).toLocaleString(locale) : ""),
		formatForDisplay: (n) => (n * 1 ? String(+(n * 1)) : "0"),
		formatPriceForDisplay: (n) => String(+(n * 1)),
		formatOrderType: (t) => ["Market", "Limit", "Stop"][t * 1] || "Market",
		formatSide: (isLong, isReduceOnly) => (isLong ? "Long" : "Short") + (isReduceOnly ? " (Reduce-Only)" : ""),
		formatPnl: (p, pct) => (p > 0 ? "+" : "") + p + (pct ? "%" : ""),
		formatMarketName: (m) => m && m.replace("-", "/")
	};
}

const sample = {
	orderId: 42, timestamp: 1700000000, isLong: true, isReduceOnly: false, market: "ETH-USD",
	price: 1000, size: 2, margin: 1, orderType: 1, status: "executed", reason: "",
	pnl: 0.25, fee: 0.01, expiry: 0, cancelOrderId: 0, asset: ADDRESS_ZERO
};

test("fixture matches the raw history API shape (contract address, no leverage)", () => {
	assert.equal(sample.asset, ADDRESS_ZERO);
	assert.equal(sample.asset.length, 42);
	assert.equal("leverage" in sample, false);
});

test("getRangeStart computes a cutoff for preset ranges and null for all", () => {
	const now = 1000 * 60 * 60 * 24 * 10;
	assert.equal(getRangeStart("7d", now), 1000 * 60 * 60 * 24 * 3 / 1000);
	assert.equal(getRangeStart("30d", now), 1000 * 60 * 60 * 24 * -20 / 1000);
	assert.equal(getRangeStart("90d", now), 1000 * 60 * 60 * 24 * -80 / 1000);
	assert.equal(getRangeStart("all", now), null);
	assert.equal(getRangeStart("unknown", now), null);
});

test("isWithinRange filters by cutoff and drops invalid timestamps", () => {
	assert.equal(isWithinRange({ timestamp: 100 }, null), true);
	assert.equal(isWithinRange({ timestamp: 100 }, 100), true);
	assert.equal(isWithinRange({ timestamp: 99 }, 100), false);
	assert.equal(isWithinRange({}, 100), false);
});

test("leverage is derived from size/margin when the API omits it", () => {
	assert.equal(getHistoryItemLeverage(sample), 2);
	assert.equal(getHistoryItemLeverage({ ...sample, size: 3, margin: 2 }), 1.5);
	assert.equal(getHistoryItemLeverage({ ...sample, margin: 0 }), 0);
	assert.equal(getHistoryItemLeverage({ ...sample, margin: undefined }), 0);
});

test("historyItemToCells formats one row like the History table", () => {
	const cells = historyItemToCells(sample, fmtForTest()).map((c) => c.value);
	assert.equal(cells.length, 16);
	assert.equal(cells[0], 42);
	assert.equal(cells[1], new Date(1700000000 * 1000).toLocaleString("en-GB"));
	assert.equal(cells[2], "Long");
	assert.equal(cells[3], "ETH/USD");
	assert.equal(cells[4], "1000");
	assert.equal(cells[5], "2 ETH");
	assert.equal(cells[6], "1 ETH");
	assert.equal(cells[7], "2×");
	assert.equal(cells[8], "Limit");
	assert.equal(cells[9], "No");
	assert.equal(cells[10], "executed");
	assert.equal(cells[11], "-");
	assert.equal(cells[12], "+0.25 (+25%)");
	assert.equal(cells[13], "0.01 ETH");
	assert.equal(cells[14], "-");
	assert.equal(cells[15], "-");
});

test("historyItemToCells uses the asset label resolver instead of the raw address", () => {
	const usdc = ASSETS.USDC;
	const cells = historyItemToCells({ ...sample, asset: usdc, isLong: false, pnl: 0, fee: 0.02 }, fmtForTest()).map((c) => c.value);
	assert.equal(cells[5], "2 USDC");
	assert.equal(cells[6], "1 USDC");
	assert.equal(cells[13], "0.02 USDC");
	assert.equal(cells.join("|").includes(usdc), false);
});

test("liquidated orders show liq and missing values become placeholders", () => {
	const cells = historyItemToCells({ ...sample, status: "liquidated", margin: 0, pnl: 0, cancelOrderId: 5 }, fmtForTest()).map((c) => c.value);
	assert.equal(cells[0], "liq");
	assert.equal(cells[7], "N/A");
	assert.equal(cells[12], "-");
	assert.equal(cells[15], "5");
});

test("formatPnlCell handles zero pnl and zero margin", () => {
	const fmt = fmtForTest();
	assert.equal(formatPnlCell({ pnl: 0, margin: 1 }, fmt), "-");
	assert.equal(formatPnlCell({ pnl: 1, margin: 0 }, fmt), "+1 (N/A)");
});

test("buildCsv emits the header, one line per item and a final CRLF", () => {
	const csv = buildCsv([sample], fmtForTest());
	const lines = csv.split("\r\n");
	assert.equal(lines[0], "ID,Time,Side,Market,Price,Size,Margin,Leverage,Type,Reduce-Only,Status,Reason,P/L,Fee,Expiry,OCO");
	assert.ok(lines[1].startsWith("42,"));
	assert.ok(lines[1].includes(",2 ETH,1 ETH,2×,"));
	assert.equal(lines[2], "");
	assert.equal(lines.length, 3);
});

test("buildCsv escapes commas, quotes, newlines and neutralises formula cells", () => {
	const item = { ...sample, orderId: "=1+1", reason: 'a,b"c\nd' };
	const csv = buildCsv([item], fmtForTest());
	const body = csv.split("\r\n")[1];
	assert.ok(body.startsWith("'=1+1,"), "formula cells keep the quote prefix");
	assert.ok(body.includes('"a,b""c\nd"'), "reason is quoted with doubled quotes and a kept newline");
	assert.ok(body.includes(",-,"), "placeholder cells stay plain dashes");
});

test("buildCsv handles an empty list with only the header", () => {
	assert.equal(buildCsv([], fmtForTest()), "ID,Time,Side,Market,Price,Size,Margin,Leverage,Type,Reduce-Only,Status,Reason,P/L,Fee,Expiry,OCO\r\n");
});

test("collectHistoryItems pages with skip until a short page returns", async () => {
	const pages = [
		[{ ...sample, orderId: 1, timestamp: 300 }, { ...sample, orderId: 2, timestamp: 250 }],
		[{ ...sample, orderId: 3, timestamp: 200 }]
	];
	const calls = [];
	const items = await collectHistoryItems({
		pageSize: 2,
		fetchPage: async (skip, limit) => { calls.push([skip, limit]); return pages[calls.length - 1] || []; }
	});
	assert.deepEqual(calls, [[0, 2], [2, 2]]);
	assert.deepEqual(items.map((i) => i.orderId), [1, 2, 3]);
});

test("collectHistoryItems filters by timeframe without stopping early on out-of-range rows", async () => {
	const pages = [[
		{ ...sample, orderId: 1, timestamp: 1000 },
		{ ...sample, orderId: 2, timestamp: 100 }
	], [
		{ ...sample, orderId: 3, timestamp: 900 },
		{ ...sample, orderId: 4, timestamp: 50 }
	], []];
	let skipCalls = 0;
	const items = await collectHistoryItems({
		pageSize: 2,
		rangeStart: 500,
		fetchPage: async () => pages[skipCalls++] || []
	});
	assert.equal(skipCalls, 3);
	assert.deepEqual(items.map((i) => i.orderId), [1, 3]);
});

test("collectHistoryItems stops early only when a whole page is strictly older than the range", async () => {
	const pages = [
		[{ ...sample, orderId: 1, timestamp: 1000 }, { ...sample, orderId: 2, timestamp: 500 }],
		[{ ...sample, orderId: 3, timestamp: 499 }, { ...sample, orderId: 4, timestamp: 100 }],
		[{ ...sample, orderId: 5, timestamp: 600 }, { ...sample, orderId: 6, timestamp: 400 }]
	];
	let calls = 0;
	const items = await collectHistoryItems({
		pageSize: 2,
		rangeStart: 500,
		stopBeforeRange: true,
		fetchPage: async () => pages[calls++] || []
	});
	assert.equal(calls, 2);
	assert.deepEqual(items.map((i) => i.orderId), [1, 2]);
});

test("collectHistoryItems does not stop early without the descending-order opt-in", async () => {
	const pages = [
		[{ ...sample, orderId: 1, timestamp: 100 }, { ...sample, orderId: 2, timestamp: 90 }],
		[{ ...sample, orderId: 3, timestamp: 1000 }]
	];
	let calls = 0;
	const items = await collectHistoryItems({
		pageSize: 2,
		rangeStart: 500,
		fetchPage: async () => pages[calls++] || []
	});
	assert.equal(calls, 2);
	assert.deepEqual(items.map((i) => i.orderId), [3]);
});

test("collectHistoryItems de-duplicates ids and stops when the API stops advancing", async () => {
	const page = [{ ...sample, orderId: 7, timestamp: 1000 }, { ...sample, orderId: 8, timestamp: 900 }];
	const items = await collectHistoryItems({ pageSize: 2, fetchPage: async () => page });
	assert.deepEqual(items.map((i) => i.orderId), [7, 8]);
});

test("collectHistoryItems enforces the record cap and reports truncation", async () => {
	const many = Array.from({ length: 10 }, (_, i) => ({ ...sample, orderId: i, timestamp: 1000 - i }));
	const stats = { truncated: false };
	const capped = await collectHistoryItems({ pageSize: 4, maxItems: 3, stats, fetchPage: async () => many.slice(0, 4) });
	assert.equal(capped.length, 3);
	assert.equal(stats.truncated, true);
});

test("collectHistoryItems stops when cancelled between pages", async () => {
	let calls = 0;
	let cancelled = false;
	await assert.rejects(async () => {
		await collectHistoryItems({
			pageSize: 2,
			isCancelled: () => cancelled,
			fetchPage: async () => { calls++; const out = [{ ...sample, orderId: calls, timestamp: 1000 - calls }, { ...sample, orderId: calls + 100, timestamp: 999 }]; cancelled = calls > 1; return out; }
		});
	}, /CANCELLED/);
	assert.equal(calls, 2);
});

test("collectHistoryItems rejects a non-array response", async () => {
	await assert.rejects(collectHistoryItems({ pageSize: 2, fetchPage: async () => ({}) }), /BAD_RESPONSE/);
});

// --- production job path (historyExportJob.js, wired to the API by historyExportCsvWorker.js) ---

function concatChunks(events) {
	const chunks = events.filter((e) => e.type === "chunk").map((e) => e.bytes);
	const total = chunks.reduce((n, b) => n + b.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const b of chunks) {
		out.set(b, offset);
		offset += b.length;
	}
	return out;
}

function createJob(pages, params = {}, fmt = fmtForTest()) {
	const events = [];
	const calls = [];
	let settle;
	const finished = new Promise((resolve) => { settle = resolve; });
	const fetchPage = async ({ skip, limit, signal }) => {
		calls.push({ skip, limit, signal });
		if (typeof pages === "function") return pages(skip, limit, signal);
		return pages[Math.floor(skip / (params.pageSize || 50))] || [];
	};
	const job = startHistoryExportJob({ fetchPage, fmt }, { jobId: "job-1", rangeKey: "all", ...params }, (ev) => {
		events.push(ev);
		if (ev.type === "done" || ev.type === "error") settle(ev);
	});
	return { job, events, calls, finished };
}

test("history export job pages to completion, converts asset labels and writes a BOM", async () => {
	const usdc = ASSETS.USDC;
	const pages = [[
		{ ...sample, orderId: 1, timestamp: 1000 },
		{ ...sample, orderId: 2, timestamp: 900, asset: usdc, isLong: false, pnl: 0, fee: 0.02 }
	], [
		{ ...sample, orderId: 3, timestamp: 800 }
	]];
	const { events, calls, finished } = createJob(pages, { pageSize: 2 });
	const terminal = await finished;
	assert.equal(terminal.type, "done");
	assert.equal(terminal.count, 3);
	assert.equal(terminal.truncated, false);
	assert.deepEqual(calls.map((c) => c.skip), [0, 2]);
	assert.ok(calls.every((c) => c.signal instanceof AbortSignal));

	const bytes = concatChunks(events);
	assert.deepEqual(Array.from(bytes.slice(0, 3)), [0xEF, 0xBB, 0xBF], "CSV stream starts with a UTF-8 BOM");
	const csv = new TextDecoder().decode(bytes.slice(3));
	const lines = csv.split("\r\n");
	assert.equal(lines[0], "ID,Time,Side,Market,Price,Size,Margin,Leverage,Type,Reduce-Only,Status,Reason,P/L,Fee,Expiry,OCO");
	assert.ok(lines[1].includes(",2 ETH,1 ETH,2×,"), lines[1]);
	assert.ok(lines[2].includes(",2 USDC,1 USDC,2×,"), lines[2]);
	assert.equal(csv.includes(ADDRESS_ZERO), false);
	assert.equal(csv.includes(usdc), false);
	assert.equal(lines.length, 5);
});

test("cancel aborts the in-flight page request and emits a single CANCELLED event", async () => {
	const { job, events, calls, finished } = createJob((skip, limit, signal) => new Promise((resolve, reject) => {
		signal.addEventListener("abort", () => {
			const err = new Error("The operation was aborted");
			err.name = "AbortError";
			reject(err);
		});
	}), { pageSize: 2 });
	await new Promise((resolve) => setTimeout(resolve, 10));
	job.cancel();
	const terminal = await finished;
	assert.equal(terminal.type, "error");
	assert.equal(terminal.code, "CANCELLED");
	assert.equal(events.filter((e) => e.type === "error").length, 1);
	assert.equal(events.some((e) => e.type === "done"), false);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].signal.aborted, true);
});

test("cancel during encoding stops the stream and emits a single CANCELLED event", async () => {
	const events = [];
	let settle;
	const finished = new Promise((resolve) => { settle = resolve; });
	let job;
	job = startHistoryExportJob({
		fmt: fmtForTest(),
		fetchPage: async () => [{ ...sample, orderId: 1, timestamp: 1000 }]
	}, { jobId: "job-enc", rangeKey: "all", pageSize: 2 }, (ev) => {
		events.push(ev);
		// Cancel as soon as the header chunk is emitted, while rows still have to be encoded.
		if (ev.type === "chunk") job.cancel();
		if (ev.type === "done" || ev.type === "error") settle(ev);
	});
	const terminal = await finished;
	assert.equal(terminal.type, "error");
	assert.equal(terminal.code, "CANCELLED");
	assert.equal(events.filter((e) => e.type === "error").length, 1);
	assert.equal(events.some((e) => e.type === "done"), false);
	assert.equal(events[events.length - 1], terminal);
});

test("history export job reports truncation when the record cap is reached", async () => {
	const many = Array.from({ length: 10 }, (_, i) => ({ ...sample, orderId: i + 1, timestamp: 1000 - i }));
	const { finished } = createJob((skip, limit) => many.slice(skip, skip + limit), { pageSize: 2, maxItems: 3 });
	const terminal = await finished;
	assert.equal(terminal.type, "done");
	assert.equal(terminal.count, 3);
	assert.equal(terminal.truncated, true);
});

test("history export job stops paging once a full page is older than the requested range", async () => {
	const pages = [
		[{ ...sample, orderId: 1, timestamp: 1000 }, { ...sample, orderId: 2, timestamp: 900 }],
		[{ ...sample, orderId: 3, timestamp: 400 }, { ...sample, orderId: 4, timestamp: 300 }],
		[{ ...sample, orderId: 5, timestamp: 800 }, { ...sample, orderId: 6, timestamp: 700 }]
	];
	const { calls, finished } = createJob(pages, { pageSize: 2, rangeKey: "7d", rangeStart: 500 });
	const terminal = await finished;
	assert.equal(terminal.type, "done");
	assert.equal(terminal.count, 2);
	assert.deepEqual(calls.map((c) => c.skip), [0, 2]);
});
