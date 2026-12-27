const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../public/history-export.worker.js'), 'utf8');
const start = Date.parse('2024-02-29T00:00:00Z') / 1000;
const page = Array.from({ length: 50 }, (_, i) => order(i));

function order(i) {
	return { orderId: 'order-' + i, timestamp: start - i, status: 'executed', market: 'ETH', asset: '0xabc' };
}

async function run(fetch, options = {}) {
	const messages = [];
	const self = { postMessage: message => messages.push(message) };
	runInNewContext(source, { self, fetch, Blob, URL, URLSearchParams, TextEncoder });
	await self.onmessage({ data: {
		endpoint: 'https://data.example', address: '0x123', assets: { USDC: '0xabc' },
		pageSize: 50, statuses: ['executed', 'liquidated'], from: '', to: '', ...options
	} });
	const terminal = messages.filter(message => message.type !== 'progress');
	assert.equal(terminal.length, 1);
	return terminal[0];
}

test('exports over 10,000 distinct orders despite an overlapping page', async () => {
	const orders = Array.from({ length: 10001 }, (_, i) => order(i));
	orders.splice(50, 0, orders[49]);
	const result = await run(url => {
		const { pathname, searchParams } = new URL(url);
		assert.equal(pathname, '/history/0x123');
		assert.equal(searchParams.get('status'), 'executed,liquidated');
		assert.equal(searchParams.get('limit'), '50');
		const skip = Number(searchParams.get('skip'));
		return Response.json(orders.slice(skip, skip + 50));
	});
	assert.equal(result.type, 'done', result.message);
	assert.equal(result.count, 10001);
	const csv = await result.blob.text();
	assert.equal(csv.trim().split('\n').length, 10002);
	assert.equal(new Set(csv.match(/order-\d+/g)).size, 10001);
});

test('includes both ends of a UTC day, preserving liquidation IDs and exact values', async () => {
	const orders = [
		{ ...order(0), timestamp: start + 86400 },
		{ ...order(1), timestamp: start + 86399, reason: 'note, "quoted"' },
		{ ...order(2), timestamp: start, status: 'liquidated', size: '123456789.123456789012345678' },
		order(3)
	];
	const result = await run(() => Response.json(orders), { from: '2024-02-29', to: '2024-02-29' });
	assert.equal(result.type, 'done', result.message);
	assert.equal(result.count, 2);
	const csv = await result.blob.text();
	assert.deepEqual(csv.match(/order-\d+/g), ['order-1', 'order-2']);
	assert.match(csv, /"note, ""quoted"""/);
	assert.match(csv, /123456789\.123456789012345678/);
	assert.match(csv, /liquidated/i);
});

test('rejects reversed and nonexistent dates before sending a request', async () => {
	let calls = 0;
	for (const options of [{ from: '2024-03-01', to: '2024-02-29' }, { to: '2024-02-30' }]) {
		const result = await run(() => { calls++; return Response.json([]); }, options);
		assert.equal(result.type, 'error');
	}
	assert.equal(calls, 0);
});

test('empty history still exports the header', async () => {
	const result = await run(() => Response.json([]));
	assert.equal(result.type, 'done', result.message);
	assert.equal(result.count, 0);
	assert.match((await result.blob.text()).trim(), /^[^\n]+,[^\n]+$/);
});

test('stops after crossing the lower date boundary, including midnight ties', async () => {
	let calls = 0;
	const result = await run(() => {
		calls++;
		return Response.json(calls === 1 ? page.map(row => ({ ...row, timestamp: start })) :
			page.map((row, i) => ({ ...order(i + 50), timestamp: row.timestamp })));
	}, { from: '2024-02-29' });
	assert.equal(result.count, 51);
	assert.equal(calls, 2);
});

test('keeps distinct liquidations without IDs and protects spreadsheet text', async () => {
	const item = { ...order(0), orderId: null, status: 'liquidated', reason: '=1+2', pnl: '-3.001', metadata: {} };
	const result = await run(() => Response.json([item, { ...item, logIndex: 2 }, item]));
	assert.equal(result.count, 2);
	const csv = await result.blob.text();
	assert.match(csv, /"'=1\+2"/);
	assert.match(csv, /"-3\.001"/);
});

for (const [name, nextPage] of [
	['HTTP failure', () => new Response(null, { status: 503 })],
	['malformed page', () => Response.json({})],
	['unexpected status', () => Response.json([{ ...order(51), status: 'cancelled' }])],
	['missing timestamp', () => Response.json([{ orderId: '51', status: 'executed' }])],
	['repeated full page', () => Response.json(page)]
]) {
	test(name + ' rejects the export instead of downloading partial history', async () => {
		let calls = 0;
		const result = await run(() => {
			if (++calls === 1) return Response.json(page);
			// A broken loop should fail this test instead of hanging the suite.
			return calls <= 4 ? nextPage() : Response.json([]);
		});
		assert.equal(result.type, 'error');
		assert.ok(result.message);
	});
}
