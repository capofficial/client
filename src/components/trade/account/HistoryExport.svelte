<script>
	import { onDestroy } from 'svelte'
	import { address, historyOrderStatusToShow } from '@lib/stores'
	import { DEFAULT_HISTORY_COUNT } from '@lib/config'
	import { getChainData } from '@lib/utils'

	let dialog, worker;
	let from = '', to = '', message = '';

	function stop() {
		if (worker) worker.terminate();
		worker = null;
	}

	onDestroy(stop);

	function download(blob) {
		const link = document.createElement('a');
		link.href = URL.createObjectURL(blob);
		link.download = `cap-history-${from || 'start'}-${to || 'latest'}.csv`;
		try {
			link.click();
		} finally {
			// Allow the browser to start reading the file before releasing it.
			setTimeout(() => URL.revokeObjectURL(link.href), 30000);
		}
	}

	function start() {
		if (worker || !$historyOrderStatusToShow.length) return;
		message = 'Loading history…';

		function fail() {
			stop();
			message = 'Could not export history. Please try again.';
		}

		try {
			const task = new Worker('/history-export.worker.js');
			worker = task;
			task.onerror = task.onmessageerror = () => {
				if (worker === task) fail();
			};
			task.onmessage = ({ data }) => {
				if (task !== worker) return;
				if (data.type === 'progress') {
					message = `Preparing CSV… ${data.count.toLocaleString()} matching rows`;
					return;
				}

				stop();
				if (data.type === 'error') {
					message = data.message;
				} else if (!data.count) {
					message = 'No history matches these dates and filters.';
				} else {
					try {
						download(data.blob);
						dialog.close();
					} catch {
						fail();
					}
				}
			};
			task.postMessage({
				endpoint: getChainData('dataEndpoint'),
				address: $address,
				statuses: $historyOrderStatusToShow,
				assets: getChainData('assets'),
				pageSize: DEFAULT_HISTORY_COUNT,
				from, to
			});
		} catch {
			fail();
		}
	}
</script>

<style>
	dialog {
		width: min(390px, 92vw);
		box-sizing: border-box;
		padding: var(--base-padding);
		background: var(--layer0);
		color: var(--text0);
		border: 1px solid var(--layer100);
		border-radius: var(--base-radius);
	}
	dialog::backdrop { background: rgba(0,0,0,.65); }
	h2 { font-size: 1.15rem; margin: 0; }
	p { font-size: .9rem; line-height: 1.5; color: var(--text200); }
	.dates, .actions { display: flex; flex-wrap: wrap; gap: 12px; }
	label { flex: 1 1 150px; min-width: 0; }
	input, button {
		background: var(--layer100);
		color: inherit;
		border-radius: var(--base-radius);
		padding: 10px;
	}
	input { box-sizing: border-box; width: 100%; margin-top: 6px; }
	button { width: auto; }
	button:focus-visible, input:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
	button:disabled { cursor: default; opacity: .6; }
	button:hover:enabled { filter: brightness(1.15); }
	.export { padding: 4px 8px; background: var(--primary-highlighted); color: var(--primary); white-space: nowrap; }
	.actions { justify-content: flex-end; }
	.download { background: var(--primary); color: var(--primary-darkest); font-weight: 600; }
</style>

<button class='export' aria-haspopup='dialog' on:click={() => { message = ''; dialog.showModal(); }}>Export CSV</button>

<dialog bind:this={dialog} aria-labelledby='history-export-title' on:cancel={stop} on:close={stop}>
	<form on:submit|preventDefault={start}>
		<h2 id='history-export-title'>Export trading history</h2>
		<p>Dates include the full day in UTC. Leave both blank for all dates.</p>
		<div class='dates'>
			<label>From<input type='date' bind:value={from} max={to || undefined} disabled={!!worker} /></label>
			<label>Through<input type='date' bind:value={to} min={from || undefined} disabled={!!worker} /></label>
		</div>
		<p>Order status: {$historyOrderStatusToShow.join(', ') || 'Select a status in the history filter.'}</p>
		<p role='status'>{message}</p>
		<div class='actions'>
			<button type='button' on:click={() => { stop(); dialog.close(); }}>Cancel</button>
			<button class='download' type='submit' disabled={!!worker || !$historyOrderStatusToShow.length}>Download CSV</button>
		</div>
	</form>
</dialog>
