import {
  executeWithPyodideInstance,
  PYODIDE_INDEX_URL,
  PYODIDE_MJS_URL,
  PyodideInstance,
  PythonExecutionRequest
} from './pythonRuntimeCore';

type WorkerScopeLike = {
  postMessage: (msg: unknown) => void;
  addEventListener: (type: 'message', listener: (ev: MessageEvent) => void) => void;
};

const workerScope = globalThis as unknown as WorkerScopeLike;

let pyodideInstancePromise: Promise<PyodideInstance> | null = null;
let execQueue: Promise<void> = Promise.resolve();

async function ensureWorkerPyodide(): Promise<PyodideInstance> {
  if (pyodideInstancePromise) return pyodideInstancePromise;
  pyodideInstancePromise = (async () => {
    const mod = (await import(/* @vite-ignore */ PYODIDE_MJS_URL)) as {
      loadPyodide: (opts?: { indexURL?: string }) => Promise<PyodideInstance>;
    };
    if (typeof mod?.loadPyodide !== 'function') {
      throw new Error('Pyodide ESM loader unavailable inside Web Worker');
    }
    return await mod.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
  })();
  return pyodideInstancePromise;
}

type WorkerInboundMessage =
  | { type: 'preload'; id: number }
  | {
      type: 'exec';
      id: number;
      req: Omit<PythonExecutionRequest, 'onStdout' | 'onStderr'>;
    };

workerScope.addEventListener('message', (ev: MessageEvent) => {
  const msg = ev.data as WorkerInboundMessage | undefined;
  if (!msg) return;

  if (msg.type === 'preload') {
    void ensureWorkerPyodide()
      .then(() => {
        workerScope.postMessage({ type: 'preload-ok', id: msg.id });
      })
      .catch((err) => {
        workerScope.postMessage({
          type: 'preload-err',
          id: msg.id,
          error: err instanceof Error ? err.message : String(err)
        });
      });
    return;
  }

  if (msg.type === 'exec') {
    execQueue = execQueue.then(async () => {
      try {
        const pyodide = await ensureWorkerPyodide();
        workerScope.postMessage({ type: 'ready', id: msg.id });
        const result = await executeWithPyodideInstance(pyodide, msg.req, {
          inWorker: true,
          onStdoutLine: (text) => {
            workerScope.postMessage({ type: 'stdout', id: msg.id, text });
          },
          onStderrLine: (text) => {
            workerScope.postMessage({ type: 'stderr', id: msg.id, text });
          }
        });
        workerScope.postMessage({ type: 'result', id: msg.id, result });
      } catch (err) {
        workerScope.postMessage({
          type: 'exec-err',
          id: msg.id,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    });
  }
});
