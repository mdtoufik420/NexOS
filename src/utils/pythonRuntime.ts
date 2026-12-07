import {
  executeWithPyodideInstance,
  PYODIDE_INDEX_URL,
  PYODIDE_SCRIPT_URL,
  PyodideInstance,
  PythonExecutionRequest,
  PythonExecutionResult,
  runJsPythonFallback
} from './pythonRuntimeCore';

export type { PythonExecutionRequest, PythonExecutionResult };

declare global {
  interface Window {
    loadPyodide?: (opts?: { indexURL?: string }) => Promise<PyodideInstance>;
  }
}

let mainThreadPyodidePromise: Promise<PyodideInstance | null> | null = null;
let cachedMainThreadPyodide: PyodideInstance | null = null;
const fallbackNamespaces = new Map<string, Record<string, unknown>>();

let pyWorker: Worker | null = null;
let workerReady = false;
let workerDisabled = false;
let nextMsgId = 1;

interface PendingWorkerTask {
  req: PythonExecutionRequest;
  streamedStdout: string[];
  streamedStderr: string[];
  resolve: (res: PythonExecutionResult) => void;
  reject: (err: Error) => void;
}

const pendingTasks = new Map<number, PendingWorkerTask>();
const pendingPreloads = new Map<number, (ok: boolean) => void>();

function teardownWorker(reason?: string) {
  if (pyWorker) {
    try {
      pyWorker.terminate();
    } catch {
      // Ignore terminate edge cases
    }
    pyWorker = null;
  }
  workerReady = false;

  for (const [, cb] of pendingPreloads.entries()) {
    cb(false);
  }
  pendingPreloads.clear();

  for (const [, task] of pendingTasks.entries()) {
    if (reason === 'cancelled') {
      task.resolve({
        stdout: task.streamedStdout,
        stderr: [...task.streamedStderr, 'KeyboardInterrupt'],
        exitCode: 130,
        nextVfs: task.req.vfs,
        engine: 'pyodide'
      });
    } else {
      task.reject(new Error(reason || 'Pyodide worker terminated'));
    }
  }
  pendingTasks.clear();
}

function getOrCreateWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') return null;
  if (pyWorker) return pyWorker;

  try {
    const worker = new Worker(new URL('./pyodideWorker.ts', import.meta.url), {
      type: 'module'
    });

    worker.addEventListener('message', (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'preload-ok'; id: number }
        | { type: 'preload-err'; id: number; error?: string }
        | { type: 'ready'; id: number }
        | { type: 'stdout'; id: number; text: string }
        | { type: 'stderr'; id: number; text: string }
        | { type: 'result'; id: number; result: PythonExecutionResult }
        | { type: 'exec-err'; id: number; error?: string }
        | undefined;
      if (!msg) return;

      if (msg.type === 'preload-ok') {
        workerReady = true;
        const cb = pendingPreloads.get(msg.id);
        pendingPreloads.delete(msg.id);
        cb?.(true);
        return;
      }

      if (msg.type === 'preload-err') {
        const cb = pendingPreloads.get(msg.id);
        pendingPreloads.delete(msg.id);
        cb?.(false);
        return;
      }

      if (msg.type === 'ready') {
        workerReady = true;
        return;
      }

      const task = pendingTasks.get(msg.id);
      if (!task) return;

      if (msg.type === 'stdout') {
        task.streamedStdout.push(msg.text);
        task.req.onStdout?.(msg.text);
        return;
      }

      if (msg.type === 'stderr') {
        task.streamedStderr.push(msg.text);
        task.req.onStderr?.(msg.text);
        return;
      }

      if (msg.type === 'result') {
        workerReady = true;
        pendingTasks.delete(msg.id);
        task.resolve(msg.result);
        return;
      }

      if (msg.type === 'exec-err') {
        pendingTasks.delete(msg.id);
        task.reject(new Error(msg.error || 'Worker Pyodide execution error'));
      }
    });

    worker.addEventListener('error', () => {
      workerDisabled = true;
      teardownWorker('Worker failed to initialize');
    });

    pyWorker = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

function loadPyodideScript(timeoutMs = 8000): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (typeof window.loadPyodide === 'function') return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ok);
    };

    const timer = window.setTimeout(() => finish(false), timeoutMs);

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${PYODIDE_SCRIPT_URL}"]`
    );
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        finish(typeof window.loadPyodide === 'function');
        return;
      }
      if (existing.dataset.failed === 'true') {
        finish(false);
        return;
      }
      existing.addEventListener('load', () => finish(typeof window.loadPyodide === 'function'), {
        once: true
      });
      existing.addEventListener('error', () => finish(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = PYODIDE_SCRIPT_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      script.dataset.loaded = 'true';
      finish(typeof window.loadPyodide === 'function');
    };
    script.onerror = () => {
      script.dataset.failed = 'true';
      finish(false);
    };
    document.head.appendChild(script);
  });
}

async function preloadMainThreadPyodide(): Promise<PyodideInstance | null> {
  if (cachedMainThreadPyodide) return cachedMainThreadPyodide;
  if (mainThreadPyodidePromise) return mainThreadPyodidePromise;

  mainThreadPyodidePromise = (async () => {
    try {
      const scriptOk = await loadPyodideScript(8000);
      if (!scriptOk || typeof window.loadPyodide !== 'function') {
        return null;
      }
      const instance = await Promise.race([
        window.loadPyodide({ indexURL: PYODIDE_INDEX_URL }),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 16000))
      ]);
      if (instance) {
        cachedMainThreadPyodide = instance;
      }
      return instance;
    } catch {
      return null;
    }
  })();

  return mainThreadPyodidePromise;
}

export function isPyodideLoaded(): boolean {
  return workerReady || Boolean(cachedMainThreadPyodide);
}

export async function preloadPyodide(): Promise<PyodideInstance | null> {
  const worker = getOrCreateWorker();
  if (worker) {
    if (workerReady) return null;
    const id = nextMsgId++;
    const workerOk = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        pendingPreloads.delete(id);
        resolve(false);
      }, 18000);
      pendingPreloads.set(id, (ok) => {
        window.clearTimeout(timer);
        resolve(ok);
      });
      try {
        worker.postMessage({ type: 'preload', id });
      } catch {
        window.clearTimeout(timer);
        pendingPreloads.delete(id);
        resolve(false);
      }
    });
    if (workerOk) return null;
    workerDisabled = true;
    teardownWorker('Preload fallback');
  }
  return preloadMainThreadPyodide();
}

export function cancelPythonExecution(): boolean {
  if (pendingTasks.size === 0) return false;
  teardownWorker('cancelled');
  return true;
}

async function runInWorker(req: PythonExecutionRequest): Promise<PythonExecutionResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    throw new Error('Worker unavailable');
  }

  const id = nextMsgId++;
  const serializableReq: Omit<PythonExecutionRequest, 'onStdout' | 'onStderr'> = {
    code: req.code,
    vfs: req.vfs,
    cwd: req.cwd,
    argv: req.argv,
    scriptPath: req.scriptPath,
    replSessionId: req.replSessionId,
    env: req.env,
    processes: req.processes,
    installedPackages: req.installedPackages
  };

  return await new Promise<PythonExecutionResult>((resolve, reject) => {
    pendingTasks.set(id, {
      req,
      streamedStdout: [],
      streamedStderr: [],
      resolve,
      reject
    });
    try {
      worker.postMessage({ type: 'exec', id, req: serializableReq });
    } catch (err) {
      pendingTasks.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function runPythonWithVfs(
  req: PythonExecutionRequest
): Promise<PythonExecutionResult> {
  // Primary path: Dedicated Pyodide Web Worker (zero UI freeze + live line-by-line streaming)
  if (!workerDisabled && typeof Worker !== 'undefined') {
    try {
      return await runInWorker(req);
    } catch {
      // If worker initialization fails in restricted environments, fall back cleanly
      workerDisabled = true;
      teardownWorker('Fallback to main thread');
    }
  }

  // Fallback path 1: Main-thread Pyodide WASM
  const pyodide = await preloadMainThreadPyodide();
  if (pyodide) {
    try {
      return await executeWithPyodideInstance(pyodide, req, {
        inWorker: false,
        onStdoutLine: req.onStdout,
        onStderrLine: req.onStderr
      });
    } catch {
      // Fall through to built-in JS Python fallback
    }
  }

  // Fallback path 2: Built-in lightweight JS Python evaluator
  const ns = req.replSessionId ? (fallbackNamespaces.get(req.replSessionId) ?? {}) : {};
  if (req.replSessionId) {
    fallbackNamespaces.set(req.replSessionId, ns);
  }
  const res = runJsPythonFallback(
    req.code,
    req.vfs,
    req.cwd,
    ns,
    Boolean(req.replSessionId),
    req.scriptPath,
    req.onStdout,
    req.onStderr
  );
  return {
    ...res,
    engine: 'builtin-fallback'
  };
}

export function clearPythonReplSession(replSessionId: string) {
  fallbackNamespaces.delete(replSessionId);
}
