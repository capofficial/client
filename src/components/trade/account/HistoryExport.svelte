<script>
	import { onDestroy } from 'svelte'

	import { EXPORT_RANGES, getRangeStart, buildExportFilename } from '../../../lib/historyExportCsv'
	import { address, chainId, historyOrderStatusToShow, locale } from '@lib/stores'
	import { showToast } from '@lib/ui'
	import { CHAINDATA } from '@lib/config'

	// The worker yields between pages/rows so the page stays interactive. It runs in the page
	// context because the build inlines everything into a single bundle (see worker file).
	import { startHistoryExport } from '../../../lib/historyExportCsvWorker'

	let rangeKey = '30d';
	let isExporting = false;
	let progress = 0;
	let job = null;
	let activeJobId = null;
	let chunks = [];
	let destroyed = false;

	function startExport() {
		if (isExporting) return;
		const chainData = CHAINDATA[$chainId];
		if (!$address || !chainData) {
			showToast('Connect your wallet to export history.', 0);
			return;
		}
		isExporting = true;
		progress = 0;
		chunks = [];
		activeJobId = `export-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const rangeStart = getRangeStart(rangeKey);
		job = startHistoryExport({
			jobId: activeJobId,
			address: $address,
			chain: chainData.label,
			statuses: $historyOrderStatusToShow,
			rangeKey,
			rangeStart,
			locale: $locale
		}, (ev) => {
			if (destroyed) return;
			if (ev.jobId && ev.jobId != activeJobId) return;
			if (ev.type == 'progress') {
				progress = ev.count;
			} else if (ev.type == 'chunk') {
				chunks.push(ev.bytes);
			} else if (ev.type == 'done') {
				const blob = new Blob(chunks, { type: 'text/csv;charset=utf-8' });
				chunks = [];
				isExporting = false;
				job = null;
				if (ev.count == 0) {
					showToast('No trades found in the selected period.', 2);
					return;
				}
				const url = URL.createObjectURL(blob);
				const link = document.createElement('a');
				link.href = url;
				link.download = ev.filename || buildExportFilename(rangeKey);
				document.body.appendChild(link);
				link.click();
				link.remove();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
				if (ev.truncated) {
					showToast(`Exported ${ev.count} trades — export limit reached, CSV truncated.`, 2);
				} else {
					showToast(`Exported ${ev.count} trade${ev.count == 1 ? '' : 's'}.`, 1);
				}
			} else if (ev.type == 'error') {
				isExporting = false;
				chunks = [];
				job = null;
				if (ev.code == 'CANCELLED') {
					showToast('Export cancelled.', 2);
				} else {
					showToast(ev.message || 'Export failed.', 0);
				}
			}
		});
	}

	function cancelExport() {
		if (job && isExporting) job.cancel();
	}

	onDestroy(() => {
		destroyed = true;
		if (job) job.cancel();
	});

</script>

<style>
	.export {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	select, button {
		height: 26px;
		padding: 0 6px;
		border-radius: var(--base-radius);
		background-color: var(--layer100);
		color: var(--text0);
		font-size: 85%;
		width: auto;
	}
	select:hover, button:hover {
		background-color: var(--layer200);
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.progress {
		font-size: 85%;
		color: var(--text400);
		white-space: nowrap;
	}
</style>

<div class='export'>
	<select bind:value={rangeKey} disabled={isExporting} aria-label='Export timeframe'>
		{#each EXPORT_RANGES as range}
			<option value={range.key}>{range.label}</option>
		{/each}
	</select>
	{#if isExporting}
		<button on:click|stopPropagation={cancelExport}>Cancel</button>
		<span class='progress'>{progress} trades</span>
	{:else}
		<button on:click|stopPropagation={startExport}>Export CSV</button>
	{/if}
</div>
