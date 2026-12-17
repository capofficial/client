// Production wiring for the history CSV export.
//
// This is an "in-page worker": a plain module that reports progress and byte chunks
// through callbacks, not a browser Worker. The Rollup config inlines all output
// (`inlineDynamicImports: true`) and has no worker plugin, so a real Worker would need
// build/serve changes (separate chunk, classic vs module type, merge into the main
// thread module graph). Every heavy step is yielded with `setTimeout(0)` between pages
// and between serialisation batches by historyExportJob.js, which gives the same
// non-blocking behaviour for this workload.
//
// This file only binds the page-fetching API and the display formatters (including the
// same getLabelForAsset() the History table uses) to the shared job implementation.

import { fetchHistoryPage } from '../api/history.js';
import {
	formatDate,
	formatForDisplay,
	formatMarketName,
	formatOrderType,
	formatPnl,
	formatPriceForDisplay,
	formatSide
} from './formatters.js';
import { startHistoryExportJob } from './historyExportJob.js';
import { getLabelForAsset } from './utils.js';

function getFormatter(locale) {
	return {
		getLabelForAsset,
		formatDate: (ts) => (ts && ts * 1 != 0 ? new Date(ts * 1000).toLocaleString(locale) : ''),
		formatForDisplay,
		formatPriceForDisplay,
		formatOrderType,
		formatSide: (isLong, isReduceOnly) => formatSide(isLong, isReduceOnly),
		formatPnl,
		formatMarketName
	};
}

// Starts a job and returns a handle with `cancel()`. `onEvent` receives
// { type: 'progress' | 'chunk' | 'done' | 'error', ... }; events after cancel are dropped.
export function startHistoryExport(params, onEvent) {
	const p = params || {};
	return startHistoryExportJob({
		fmt: getFormatter(p.locale),
		fetchPage: ({ skip, limit, signal }) => fetchHistoryPage({
			address: p.address,
			chain: p.chain || 'arbitrum',
			statuses: p.statuses || [],
			sortBy: 'timestamp',
			sortDirection: 'desc',
			first: limit,
			skip,
			signal
		})
	}, p, onEvent);
}
