// In-page export job: collects history pages, then serialises and encodes the CSV in
// small slices, yielding to the UI between steps. It is a plain module (not a browser
// Worker) and is free of Svelte / DOM / alias imports so the production path can be
// exercised under `node --test` with injected `fetchPage` and display formatters.
//
// `deps.fetchPage({ skip, limit, signal })` returns the raw page array or throws.
// `deps.fmt` is the display formatter bundle expected by historyExportCsv.js, including
// `getLabelForAsset` so the CSV shows ETH/USDC exactly like the History table.

import {
	EXPORT_BATCH_SIZE,
	EXPORT_MAX_ITEMS,
	EXPORT_PAGE_SIZE,
	buildCsvHeader,
	buildCsvRows,
	buildExportFilename,
	collectHistoryItems
} from './historyExportCsv.js';

const UTF8_CHUNK = 16384;
const UTF8_BOM = '\uFEFF';
const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));

// Encodes a string to bytes, pushing them to `sink` in slices so encoding a large CSV
// never blocks for long. `isCancelled` is read live so a cancel during encoding is seen.
async function encodeCsv(text, sink, isCancelled) {
	const encoder = new TextEncoder();
	if (isCancelled()) throw new Error('CANCELLED');
	for (let i = 0; i < text.length; i += UTF8_CHUNK) {
		if (isCancelled()) throw new Error('CANCELLED');
		sink(encoder.encode(text.slice(i, i + UTF8_CHUNK)));
		await yieldToUi();
		if (isCancelled()) throw new Error('CANCELLED');
	}
}

class ExportHandle {
	constructor(deps, params, onEvent) {
		this.fetchPage = deps.fetchPage;
		this.fmt = deps.fmt;
		this.jobId = params.jobId || `export-${Date.now()}`;
		this.rangeKey = params.rangeKey;
		this.rangeStart = params.rangeStart === undefined ? null : params.rangeStart;
		this.pageSize = params.pageSize || EXPORT_PAGE_SIZE;
		this.maxItems = params.maxItems || EXPORT_MAX_ITEMS;
		this.onEvent = onEvent;
		this.cancelled = false;
		this.finished = false;
		this.abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
	}

	// Marks the job as cancelled and aborts the in-flight request. The single CANCELLED
	// event is emitted by run(); emitting here as well would show the toast twice.
	cancel() {
		if (this.cancelled || this.finished) return;
		this.cancelled = true;
		if (this.abortController) this.abortController.abort();
	}

	async run() {
		try {
			if (this.cancelled) throw new Error('CANCELLED');

			const stats = { truncated: false };
			let lastProgress = 0;
			const emitProgress = ({ count }) => {
				const now = Date.now();
				if (now - lastProgress > 250) {
					lastProgress = now;
					this.onEvent({ type: 'progress', jobId: this.jobId, count });
				}
			};

			const items = await collectHistoryItems({
				fetchPage: (skip, limit) => this.fetchPage({
					skip,
					limit,
					signal: this.abortController ? this.abortController.signal : undefined
				}),
				rangeStart: this.rangeStart,
				pageSize: this.pageSize,
				maxItems: this.maxItems,
				isCancelled: () => this.cancelled,
				// fetchPage always requests sortBy=timestamp&sortDirection=desc.
				stopBeforeRange: true,
				stats,
				onProgress: emitProgress
			});

			const sink = (bytes) => this.onEvent({ type: 'chunk', jobId: this.jobId, bytes });
			// The BOM lets spreadsheet apps detect UTF-8 when the file is opened directly.
			await encodeCsv(UTF8_BOM + buildCsvHeader() + '\r\n', sink, () => this.cancelled);
			for (let i = 0; i < items.length; i += EXPORT_BATCH_SIZE) {
				if (this.cancelled) throw new Error('CANCELLED');
				const rows = buildCsvRows(items.slice(i, i + EXPORT_BATCH_SIZE), this.fmt)
					.map((row) => row + '\r\n')
					.join('');
				await encodeCsv(rows, sink, () => this.cancelled);
				emitProgress({ count: items.length });
			}
			if (this.cancelled) throw new Error('CANCELLED');
			this.finished = true;
			this.onEvent({
				type: 'done',
				jobId: this.jobId,
				count: items.length,
				truncated: stats.truncated,
				filename: buildExportFilename(this.rangeKey)
			});
		} catch (e) {
			this.finished = true;
			if (this.cancelled) {
				this.onEvent({ type: 'error', jobId: this.jobId, code: 'CANCELLED', message: 'CANCELLED' });
			} else {
				this.onEvent({
					type: 'error',
					jobId: this.jobId,
					code: 'FAILED',
					message: e && e.message ? e.message : 'Export failed'
				});
			}
		}
	}
}

// Starts a job and returns a handle with `cancel()`. `onEvent` receives
// { type: 'progress' | 'chunk' | 'done' | 'error', ... }. After cancel() only the
// final CANCELLED error event is delivered; progress/chunk/done events are dropped.
export function startHistoryExportJob(deps, params, onEvent) {
	let handle;
	handle = new ExportHandle(deps, params || {}, (ev) => {
		if (handle && handle.cancelled && ev.code != 'CANCELLED') return;
		onEvent(ev);
	});
	handle.run();
	return handle;
}
