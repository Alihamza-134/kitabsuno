// src/lib/ocrPreprocess.worker.ts?worker
function WorkerWrapper(options) {
	return new Worker("/assets/ocrPreprocess.worker-BSUvdOpk.js", { name: options?.name });
}
export { WorkerWrapper as default };
