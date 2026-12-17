// Pure helpers for exporting trading history to CSV.
// Kept free of Svelte / DOM / alias imports so they can run under `node --test`.

export const EXPORT_RANGES = [
	{ key: '7d', label: 'Last 7 days', days: 7 },
	{ key: '30d', label: 'Last 30 days', days: 30 },
	{ key: '90d', label: 'Last 90 days', days: 90 },
	{ key: 'all', label: 'All time', days: null }
];

// Columns in the same order as the History table (Account.svelte -> allColumns.history).
export const EXPORT_COLUMNS = [
	{ key: 'id', label: 'ID' },
	{ key: 'timestamp', label: 'Time' },
	{ key: 'isLong', label: 'Side' },
	{ key: 'market', label: 'Market' },
	{ key: 'price', label: 'Price' },
	{ key: 'size', label: 'Size' },
	{ key: 'margin', label: 'Margin' },
	{ key: 'leverage', label: 'Leverage' },
	{ key: 'orderType', label: 'Type' },
	{ key: 'isReduceOnly', label: 'Reduce-Only' },
	{ key: 'status', label: 'Status' },
	{ key: 'reason', label: 'Reason' },
	{ key: 'pnl', label: 'P/L' },
	{ key: 'fee', label: 'Fee' },
	{ key: 'expiry', label: 'Expiry' },
	{ key: 'cancelOrderId', label: 'OCO' }
];

export const EXPORT_PAGE_SIZE = 50;
// Hard cap on records per export, protects the browser memory and the data endpoint.
export const EXPORT_MAX_ITEMS = 10000;
// Rows serialised per UI yield; keeps each synchronous step small.
export const EXPORT_BATCH_SIZE = 250;

// Timestamp (seconds) of the start of the selected range, or null for "all".
export function getRangeStart(rangeKey, nowMs) {
	const range = EXPORT_RANGES.find((r) => r.key == rangeKey);
	const now = nowMs === undefined ? Date.now() : nowMs;
	if (!range || !range.days) return null;
	return Math.floor((now - range.days * 24 * 60 * 60 * 1000) / 1000);
}

export function isWithinRange(item, rangeStart) {
	if (rangeStart === null) return true;
	const ts = Number(item && item.timestamp);
	if (!isFinite(ts)) return false;
	return ts >= rangeStart;
}

// Escapes a single CSV cell (RFC 4180) and neutralises spreadsheet formula injection
// for text cells by prefixing a single quote. Numeric cells are written verbatim.
export function escapeCsvValue(value, isNumeric) {
	if (value === null || value === undefined) return '';
	let str = String(value);
	// Placeholder "-" cells (empty P/L, price, reason...) are written as-is; only real text
	// that could be evaluated by a spreadsheet gets the prefix.
	if (!isNumeric && value !== '-' && /^[=+\-@\t\r]/.test(str)) {
		str = "'" + str;
	}
	if (/[",\r\n]/.test(str)) {
		return '"' + str.replace(/"/g, '""') + '"';
	}
	return str;
}

export function toCsvRow(values, numericFlags) {
	return values.map((v, i) => escapeCsvValue(v, numericFlags ? numericFlags[i] : false)).join(',');
}

// The history endpoint returns the asset as an ERC-20 address; the table shows its label
// (ETH/USDC) via getLabelForAsset(). Reuse that resolver when available, falling back to
// the raw value only for unknown assets.
function getAssetLabel(item, fmt) {
	if (fmt && typeof fmt.getLabelForAsset === 'function') {
		const label = fmt.getLabelForAsset(item && item.asset);
		if (label) return label;
	}
	return (item && item.asset) || '';
}

// Leverage is not returned by the history API; the History table derives it from size
// and margin in formatHistoryItem(): margin > 0 ? size / margin : 0.
export function getHistoryItemLeverage(item) {
	if (!item) return 0;
	return item.margin * 1 > 0 ? item.size * 1 / item.margin : 0;
}

// Formats one history item into the cells shown by the History table.
// `fmt` bundles the display formatters so this module stays free of app imports.
// It may also provide `getLabelForAsset(address)`, the same resolver the table uses.
export function historyItemToCells(item, fmt) {
	const price = Number(item.price);
	const cancelOrderId = Number(item.cancelOrderId);
	const asset = getAssetLabel(item, fmt);
	const leverage = getHistoryItemLeverage(item);
	return [
		{ value: item.status == 'liquidated' ? 'liq' : item.orderId, numeric: false },
		{ value: fmt.formatDate(item.timestamp) || '', numeric: false },
		{ value: fmt.formatSide(item.isLong, item.isReduceOnly, item.pnl), numeric: false },
		{ value: fmt.formatMarketName(item.market) || '', numeric: false },
		{ value: price > 0 ? fmt.formatPriceForDisplay(item.price) : '-', numeric: false },
		{ value: `${fmt.formatForDisplay(item.size)} ${asset}`.trim(), numeric: false },
		{ value: `${fmt.formatForDisplay(item.margin)} ${asset}`.trim(), numeric: false },
		{ value: leverage ? `${fmt.formatForDisplay(leverage)}×` : 'N/A', numeric: false },
		{ value: fmt.formatOrderType(item.orderType) || '', numeric: false },
		{ value: item.isReduceOnly ? 'Yes' : 'No', numeric: false },
		{ value: item.status || '', numeric: false },
		{ value: item.reason || '-', numeric: false },
		{ value: formatPnlCell(item, fmt), numeric: false },
		{ value: `${fmt.formatForDisplay(item.fee)} ${asset}`.trim(), numeric: false },
		{ value: fmt.formatDate(item.expiry) || '-', numeric: false },
		{ value: cancelOrderId > 0 ? String(item.cancelOrderId) : '-', numeric: true }
	];
}

export function formatPnlCell(item, fmt) {
	if (!item.pnl) return '-';
	const pnl = fmt.formatPnl(item.pnl);
	const margin = Number(item.margin);
	const percent = item.pnl * 1 == 0 ? fmt.formatPnl(0, true) : (margin > 0 ? fmt.formatPnl(100 * item.pnl / margin, true) : 'N/A');
	return `${pnl} (${percent})`;
}

export function buildCsv(items, fmt, columns) {
	const lines = [buildCsvHeader(columns)]
	lines.push(...buildCsvRows(items, fmt, columns));
	return lines.join('\r\n') + '\r\n';
}

// Header line only (no trailing line break), for chunked writers.
export function buildCsvHeader(columns) {
	const cols = columns || EXPORT_COLUMNS;
	return cols.map((c) => escapeCsvValue(c.label, false)).join(',');
}

// Body rows only, line-terminated, for chunked writers.
export function buildCsvRows(items, fmt, columns) {
	const cols = columns || EXPORT_COLUMNS;
	const lines = [];
	for (const item of items) {
		const cells = historyItemToCells(item, fmt);
		const byKey = {};
		cols.forEach((c, i) => { byKey[c.key] = cells[i] || { value: '', numeric: false }; });
		lines.push(cols.map((c) => escapeCsvValue(byKey[c.key].value, byKey[c.key].numeric)).join(','));
	}
	return lines;
}

export function buildExportFilename(rangeKey, nowMs) {
	const now = new Date(nowMs === undefined ? Date.now() : nowMs);
	const pad = (n) => String(n).padStart(2, '0');
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
	return `cap-trading-history-${rangeKey || 'all'}-${stamp}.csv`;
}

// Walks the history endpoint page by page and returns the deduplicated, filtered items.
// `fetchPage(skip, limit)` must return the raw page array or throw on failure.
// `stopBeforeRange` may only be set when pages are ordered by timestamp descending;
// a page consisting solely of records strictly older than `rangeStart` then ends the walk.
// When the record cap (or the safety page budget) stops the walk early, `stats.truncated`
// is set to true so callers can tell the user that the export was cut short.
export async function collectHistoryItems(opts) {
	const {
		fetchPage,
		rangeStart = null,
		pageSize = EXPORT_PAGE_SIZE,
		maxItems = EXPORT_MAX_ITEMS,
		isCancelled = () => false,
		onProgress = () => {},
		stopBeforeRange = false,
		stats
	} = opts;

	const seen = new Map();
	const outOfRangeSeen = new Set();
	let totalNew = 0;
	let skip = 0;
	const statsOut = stats || {};
	statsOut.truncated = statsOut.truncated === true;

	while (true) {
		if (isCancelled()) throw new Error('CANCELLED');
		const page = await fetchPage(skip, pageSize);
		if (!Array.isArray(page)) throw new Error('BAD_RESPONSE');
		if (page.length == 0) break;

		// Records are ordered newest first, so once a whole page is strictly older than
		// the range start, later pages cannot contain an in-range record. Records exactly
		// on the boundary (or pages with invalid timestamps) keep the scan going.
		if (stopBeforeRange && rangeStart !== null && rangeStart !== undefined && page.every((item) => {
			const ts = Number(item && item.timestamp);
			return isFinite(ts) && ts < rangeStart;
		})) break;

		let newIds = 0;
		for (const item of page) {
			const key = item && item.orderId !== undefined && item.orderId !== null ? String(item.orderId) : null;
			if (key !== null) {
				if (seen.has(key) || outOfRangeSeen.has(key)) continue;
				newIds++;
				if (!isWithinRange(item, rangeStart)) {
					outOfRangeSeen.add(key);
					continue;
				}
				seen.set(key, item);
			} else {
				newIds++;
				if (!isWithinRange(item, rangeStart)) continue;
				seen.set(`__anon_${seen.size}`, item);
			}
			if (seen.size >= maxItems) {
				statsOut.truncated = true;
				break;
			}
		}
		totalNew += newIds;

		skip += page.length;
		onProgress({ pages: skip / pageSize, count: seen.size });

		if (seen.size >= maxItems) {
			statsOut.truncated = true;
			break;
		}
		// Short page means the last page. Otherwise progress is measured by the number of new
		// ids seen on this page (not kept rows), so a full page of already-known ids means the
		// API is not advancing, and a full page that is all out of range simply continues.
		if (page.length < pageSize) break;
		if (newIds == 0) break;
		if (totalNew > 0 && skip >= 20 * maxItems) {
			statsOut.truncated = true;
			break;
		}
	}

	return Array.from(seen.values());
}
