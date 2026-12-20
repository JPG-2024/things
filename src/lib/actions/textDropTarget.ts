export type TextDropHandler = (text: string) => void | Promise<void>;

/**
 * Svelte action making an element accept plain-text drops (selected text from
 * anywhere in the view and draggable entity chips).
 *
 * Only drags that carry `text/plain` are accepted; hover state is exposed as
 * the `drop-over` class on the node so each consumer styles its own highlight.
 */
export function textDropTarget(node: HTMLElement, handler?: TextDropHandler) {
	let currentHandler = handler;
	let dragDepth = 0;

	function hasPlainText(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('text/plain');
	}

	function setOver(value: boolean) {
		node.classList.toggle('drop-over', value);
	}

	function handleDragEnter(event: DragEvent) {
		if (!currentHandler || !event.dataTransfer || !hasPlainText(event)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
		dragDepth += 1;
		setOver(true);
	}

	function handleDragOver(event: DragEvent) {
		if (!currentHandler || !event.dataTransfer || !hasPlainText(event)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
		setOver(true);
	}

	function handleDragLeave() {
		if (!currentHandler) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) setOver(false);
	}

	function handleDrop(event: DragEvent) {
		if (!currentHandler || !event.dataTransfer || !hasPlainText(event)) return;
		event.preventDefault();
		dragDepth = 0;
		setOver(false);
		const text = event.dataTransfer.getData('text/plain');
		if (!text.trim()) return;
		void Promise.resolve(currentHandler(text)).catch((error) => {
			console.error('Text drop handler failed', error);
		});
	}

	node.addEventListener('dragenter', handleDragEnter);
	node.addEventListener('dragover', handleDragOver);
	node.addEventListener('dragleave', handleDragLeave);
	node.addEventListener('drop', handleDrop);

	return {
		update(nextHandler?: TextDropHandler) {
			currentHandler = nextHandler;
			if (!nextHandler) {
				dragDepth = 0;
				setOver(false);
			}
		},
		destroy() {
			node.removeEventListener('dragenter', handleDragEnter);
			node.removeEventListener('dragover', handleDragOver);
			node.removeEventListener('dragleave', handleDragLeave);
			node.removeEventListener('drop', handleDrop);
			setOver(false);
		}
	};
}
