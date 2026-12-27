'use strict';

const header = [
	'Order ID', 'Timestamp (UTC)', 'Market', 'Side', 'Asset', 'Asset Address',
	'Price', 'Size', 'Margin', 'Leverage', 'Order Type', 'Reduce Only',
	'Status', 'Reason', 'PnL', 'Fee', 'Funding Fee', 'Expiry (UTC)', 'Cancel Order ID'
];

function csvLine(fields) {
	return fields.map(value => {
		if (value != null && typeof value === 'object') throw new Error('Invalid history field.');
		if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
			throw new Error('Invalid or imprecise history field.');
		}
		let text = String(value ?? '');
		// Treat formula-like text as literal in spreadsheets, keeping negative amounts numeric.
		if (/^[\s\x00-\x1f]*[=+@-]|^[\t\r\n]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text)) {
			text = "'" + text;
		}
		return '"' + text.replace(/"/g, '""') + '"';
	}).join(',') + '\r\n';
}

function day(value, fallback) {
	if (value === '' || value === undefined) return fallback;
	const time = Date.parse(value + 'T00:00:00Z');
	if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
		throw new Error('Invalid UTC date. Use YYYY-MM-DD.');
	}
	return time;
}

function seconds(value) {
	const time = Number(value) * 1000;
	if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(String(value)) || !Number.isFinite(new Date(time).getTime())) {
		throw new Error('Invalid history timestamp.');
	}
	return time;
}

function flag(value) {
	if (value == null) return null;
	if ([true, 1, '1', 'true'].includes(value)) return true;
	if ([false, 0, '0', 'false'].includes(value)) return false;
	throw new Error('Invalid history flag.');
}

function orderKey(row, statuses) {
	if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid history row.');
	if (!statuses.includes(row.status)) throw new Error('Invalid order status for this filter. Please try again.');
	for (const id of [row.orderId, row.cancelOrderId]) {
		if (id != null && typeof id !== 'string' && !Number.isSafeInteger(id)) {
			throw new Error('Invalid history ID.');
		}
	}
	for (const text of [row.market, row.status, row.asset, row.reason]) {
		if (text != null && typeof text !== 'string') throw new Error('Invalid history text.');
	}
	// Liquidations can share a placeholder order ID and timestamp.
	if (row.status === 'liquidated') return JSON.stringify(row, Object.keys(row).sort());
	if (!String(row.orderId ?? '').trim()) {
		throw new Error('Missing or invalid history order ID.');
	}
	return 'order:' + row.orderId;
}

function trade(row, time, symbols) {
	const long = flag(row.isLong);
	const reduce = flag(row.isReduceOnly);
	const side = long == null ? '' : reduce ? (long ? 'Close Short' : 'Close Long') : (long ? 'Long' : 'Short');
	const type = ['Market', 'Limit', 'Stop'];
	const leverage = row.size != null && row.margin > 0 ? row.size / row.margin : NaN;
	const expiry = row.expiry == null || row.expiry === '' || row.expiry === '0' || row.expiry === 0
		? '' : new Date(seconds(row.expiry)).toISOString();
	return csvLine([
		row.orderId, new Date(time).toISOString(), row.market, side,
		symbols.get(row.asset?.toLowerCase()) ?? row.asset, row.asset,
		row.price, row.size, row.margin, row.leverage ?? (Number.isFinite(leverage) ? leverage : ''),
		/^[012]$/.test(row.orderType) ? type[row.orderType] : row.orderType,
		reduce == null ? '' : reduce ? 'Yes' : 'No', row.status, row.reason,
		row.pnl, row.fee, row.fundingFee, expiry, row.cancelOrderId
	]);
}

async function exportHistory({endpoint, address, statuses, assets, pageSize, from, to}) {
	if (!Number.isSafeInteger(pageSize) || pageSize < 1 || !Array.isArray(statuses) || !statuses.length ||
		!address.trim() || !endpoint.trim()) throw new Error('Invalid history export settings.');
	const start = day(from, -Infinity);
	const end = day(to, Infinity) + 86400000;
	if (start >= end) throw new Error('Start date must not follow end date.');
	const symbols = new Map(Object.entries(assets).map(([symbol, asset]) => [asset.toLowerCase(), symbol]));
	const base = endpoint.replace(/\/+$/, '') + '/history/' + encodeURIComponent(address.toLowerCase());
	const status = statuses.map(encodeURIComponent).join(',');
	const seen = new Set();
	const chunks = [csvLine(header)];
	let count = 0;

	for (let skip = 0; ; skip += pageSize) {
		const url = base + '?chain=arbitrum&limit=' + pageSize + '&skip=' + skip +
			'&sortBy=timestamp&sortDirection=desc&status=' + status;
		const response = await fetch(url, {method: 'GET'});
		if (!response.ok) throw new Error('History request failed (HTTP ' + response.status + ').');
		const rows = await response.json();
		if (!Array.isArray(rows) || rows.length > pageSize) throw new Error('Invalid history page.');

		const previous = seen.size;
		let reachedStart = false;
		let chunk = '';
		for (const row of rows) {
			const key = orderKey(row, statuses);
			const time = seconds(row.timestamp);
			if (time < start) reachedStart = true;
			if (seen.has(key)) continue;
			seen.add(key);
			if (time < start || time >= end) continue;
			chunk += trade(row, time, symbols);
			count++;
		}
		if (rows.length === pageSize && previous === seen.size) {
			throw new Error('History API repeated a full page. Export stopped to avoid incomplete results.');
		}
		if (chunk) chunks.push(chunk);
		self.postMessage({type: 'progress', count});
		// The API sorts newest first. Include all ties at midnight before stopping.
		if (rows.length < pageSize || reachedStart) break;
	}
	const blob = new Blob(chunks, {type: 'text/csv;charset=utf-8'});
	self.postMessage({type: 'done', count, blob});
}

self.onmessage = async event => {
	try {
		await exportHistory(event.data);
	} catch (error) {
		self.postMessage({type: 'error', message: error?.message || 'History export failed.'});
	}
};
