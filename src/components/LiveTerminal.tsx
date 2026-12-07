import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  FileUp,
  FolderPlus,
  HardDrive,
  Plug,
  RotateCcw,
  Terminal as TerminalIcon,
  Unplug,
  X
} from 'lucide-react';
import { WORKFLOW_STAGES } from '../data/nexosData';
import {
  BASE_INSTALLED_PACKAGES,
  DEFAULT_HOME,
  INITIAL_ENV,
  InstalledPackageState,
  LARGE_FILE_LOCALSTORAGE_LIMIT,
  NEXOS_VM_STORAGE_KEY,
  ProcessRow,
  SubsystemName,
  VfsNode
} from '../types/osState';
import {
  APT_CATALOG,
  applyPackagesToVfs,
  formatAptProgressBar,
  formatUbuntuNotFoundMessage,
  getPackageForCommand,
  isBinaryInstalled,
  normalizePackageName,
  resolveAptInstallPlan
} from '../utils/aptPackageManager';
import {
  applyFioArtifactsToVfs,
  FioReportResult,
  formatFioProgressLine,
  resolveFioConfigsFromVfs,
  runFioJobWithHardware
} from '../utils/fioSimulator';
import {
  collectVfsFileMap,
  createZipBlob,
  diffModifiedOutputs,
  ensureVfsDirectory,
  HostDirectoryHandle,
  importFilesIntoVfsDir,
  ModifiedOutputEntry,
  MountedVolumeMeta,
  mountFromDirectoryHandle,
  mountFromWebkitDirectoryFiles,
  processDroppedDataTransfer,
  streamBinaryFileToDirectoryHandle,
  triggerBrowserDownload,
  writeFileToDirectoryHandle
} from '../utils/hostMountBridge';
import {
  BridgeHelloInfo,
  BridgeStatus,
  NativeUbuntuBridgeClient,
  PYTHON_WS_BRIDGE_COMMAND
} from '../utils/nativeUbuntuBridge';
import {
  cloneVfs,
  executeTier1Command,
  formatPromptCwd,
  getAutocompleteSuggestions,
  getNodeAt,
  getParentAndName,
  resolveAbsPath,
  splitChainedCommands,
  splitPipelineAndRedirect,
  tokenizeArgs
} from '../utils/posixShell';
import {
  cancelPythonExecution,
  clearPythonReplSession,
  isPyodideLoaded,
  preloadPyodide,
  runPythonWithVfs
} from '../utils/pythonRuntime';
import { executeTier2ClientCommand } from '../utils/tier2Emulator';
import { DiskIoSubmissionPanel } from './DiskIoSubmissionPanel';
import {
  EditorLaunchConfig,
  TerminalCodeEditorModal
} from './TerminalCodeEditorModal';
import { KernelPanicInfo } from './KernelPanicOverlay';
import { ScrollReveal } from './ScrollReveal';

interface TerminalLine {
  id: number;
  type: 'command' | 'output' | 'accent' | 'emerald' | 'error';
  prompt?: string;
  text: string;
}

interface LiveTerminalProps {
  vfs: VfsNode;
  onUpdateVfs: (nextVfs: VfsNode) => void;
  processes: ProcessRow[];
  onUpdateProcesses: (nextProcesses: ProcessRow[]) => void;
  externalCommand: { cmd: string; seq: number } | null;
  focusTrigger: number;
  rebootTrigger: number;
  onHighlightPath: (stages: number[], scrollToDiagram?: boolean) => void;
  onTriggerPanic: (panic: KernelPanicInfo) => void;
  onResetVmState?: () => void;
}

interface PersistedTerminalMeta {
  cwd?: string;
  env?: Record<string, string>;
  installedPackages?: Record<string, InstalledPackageState>;
  aptUpdatedAt?: string | null;
  history?: string[];
}

const REPL_SESSION_ID = 'nexsh-tty0';

const INITIAL_LINES: TerminalLine[] = [
  {
    id: 1,
    type: 'accent',
    text: 'Ubuntu 24.04.1 LTS (NexOS v2.4.0-amd64) · VirtualBox Guest Shell /dev/tty0'
  },
  {
    id: 2,
    type: 'output',
    text: 'Persistent VFS & apt state active. Try: sudo apt update && sudo apt install -y fio python3'
  }
];

const C_STARTER_TEMPLATE = `#include <stdio.h>

int main() {
    printf("Hello from NexOS Ring 3!\\n");
    return 0;
}
`;

const QUICK_COMMANDS = [
  'help',
  'neofetch',
  'sudo apt update && sudo apt install -y fio python3',
  'python3 -c "print(sum(range(1, 11)))"',
  'fio --name=nvme_bench --rw=randread --bs=4k --size=64M',
  'lsblk && lscpu',
  'nano hello.c',
  'gcc hello.c -o hello && ./hello',
  'panic --test',
  'clear'
];

function loadPersistedMeta(): PersistedTerminalMeta {
  try {
    const raw = window.localStorage.getItem(NEXOS_VM_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedTerminalMeta;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function stagesForSubsystem(subsystem: SubsystemName): {
  stages: number[];
  summary: string;
} {
  switch (subsystem) {
    case 'Process Manager':
      return {
        stages: [7, 8, 9, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 9 (Process Manager) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'Memory Manager':
      return {
        stages: [7, 8, 10, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 10 (Memory Manager) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'File System':
      return {
        stages: [7, 8, 11, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 11 (File System) -> Stage 12 (Kernel) -> Stage 13 (HW)'
      };
    case 'Kernel/HAL':
    default:
      return {
        stages: [7, 8, 12, 13],
        summary: 'Stage 7 -> Stage 8 -> Stage 12 (Kernel Core / HAL) -> Stage 13 (HW Execution)'
      };
  }
}

function longestCommonPrefix(items: string[]): string {
  if (items.length === 0) return '';
  let prefix = items[0];
  for (let i = 1; i < items.length; i++) {
    while (!items[i].startsWith(prefix) && prefix.length > 0) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function LiveTerminal({
  vfs,
  onUpdateVfs,
  processes,
  onUpdateProcesses,
  externalCommand,
  focusTrigger,
  rebootTrigger,
  onHighlightPath,
  onTriggerPanic,
  onResetVmState
}: LiveTerminalProps) {
  const initialMetaRef = useRef<PersistedTerminalMeta | null>(null);
  if (initialMetaRef.current === null) {
    initialMetaRef.current = loadPersistedMeta();
  }

  const [lines, setLines] = useState<TerminalLine[]>(INITIAL_LINES);
  const [cwd, setCwd] = useState<string>(() => {
    const saved = initialMetaRef.current?.cwd;
    return saved && getNodeAt(vfs, saved)?.type === 'dir' ? saved : DEFAULT_HOME;
  });
  const [env, setEnv] = useState<Record<string, string>>(() => ({
    ...INITIAL_ENV,
    ...(initialMetaRef.current?.env ?? {})
  }));
  const [installedPackages, setInstalledPackages] = useState<Record<string, InstalledPackageState>>(
    () => ({
      ...BASE_INSTALLED_PACKAGES,
      ...(initialMetaRef.current?.installedPackages ?? {})
    })
  );
  const [aptUpdatedAt, setAptUpdatedAt] = useState<string | null>(
    () => initialMetaRef.current?.aptUpdatedAt ?? null
  );
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>(() => initialMetaRef.current?.history ?? []);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [isStreamingBoot, setIsStreamingBoot] = useState<boolean>(false);
  const [isExecutingChain, setIsExecutingChain] = useState<boolean>(false);
  const [replMode, setReplMode] = useState<boolean>(false);
  const [replBuffer, setReplBuffer] = useState<string>('');
  const [editorConfig, setEditorConfig] = useState<EditorLaunchConfig | null>(null);
  const [mountedVolumes, setMountedVolumes] = useState<MountedVolumeMeta[]>([]);
  const [modifiedOutputs, setModifiedOutputs] = useState<ModifiedOutputEntry[]>([]);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [execMode, setExecMode] = useState<'sandbox' | 'bridge'>('sandbox');
  const [bridgeUrl, setBridgeUrl] = useState<string>('ws://localhost:8765');
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus>('disconnected');
  const [bridgeDetail, setBridgeDetail] = useState<string>('');
  const [bridgeHello, setBridgeHello] = useState<BridgeHelloInfo | null>(null);
  const [bridgeCwd, setBridgeCwd] = useState<string>('');
  const [showBridgeDrawer, setShowBridgeDrawer] = useState<boolean>(false);
  const [copiedBridgeCmd, setCopiedBridgeCmd] = useState<boolean>(false);
  const [lastTrace, setLastTrace] = useState<{
    command: string;
    tier: string;
    subsystem: SubsystemName;
    stages: number[];
    summary: string;
  }>({
    command: 'init',
    tier: 'Tier 1 · POSIX Built-in',
    subsystem: 'Kernel/HAL',
    stages: [6, 7],
    summary: 'Stage 6 (Start Shell) -> Stage 7 (NexOS>_ active TTY)'
  });

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirHandlesRef = useRef<Map<string, HostDirectoryHandle>>(new Map());
  const bridgeClientRef = useRef<NativeUbuntuBridgeClient | null>(null);
  const baselineVfsMapRef = useRef<ReturnType<typeof collectVfsFileMap>>(
    collectVfsFileMap(vfs, [DEFAULT_HOME, '/tmp'])
  );
  const lastSyncedHostMapRef = useRef<ReturnType<typeof collectVfsFileMap>>(new Map());
  const hostSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const nextIdRef = useRef(10);
  const prevExternalSeqRef = useRef<number>(0);
  const prevFocusTriggerRef = useRef<number>(focusTrigger);
  const prevRebootTriggerRef = useRef<number>(rebootTrigger);
  const bootTimersRef = useRef<number[]>([]);
  const cancelledRef = useRef<boolean>(false);

  const clearBootTimers = useCallback(() => {
    bootTimersRef.current.forEach((id) => window.clearTimeout(id));
    bootTimersRef.current = [];
  }, []);

  useEffect(() => {
    const dirEl = dirInputRef.current;
    if (dirEl) {
      dirEl.setAttribute('webkitdirectory', '');
      dirEl.setAttribute('directory', '');
    }
  }, []);

  const scheduleBackgroundHostSync = useCallback(
    (nextVfs: VfsNode) => {
      if (dirHandlesRef.current.size === 0) return;

      const jobs: {
        mountPath: string;
        dirHandle: HostDirectoryHandle;
        relParts: string[];
        name: string;
        size: number;
        content: string;
        isLargeBinary: boolean;
        opfsKey?: string;
      }[] = [];

      for (const [mountPath, dirHandle] of dirHandlesRef.current.entries()) {
        const currentMap = collectVfsFileMap(nextVfs, [mountPath]);
        for (const [absPath, info] of currentMap.entries()) {
          if (!absPath.startsWith(`${mountPath}/`)) continue;
          const prev = lastSyncedHostMapRef.current.get(absPath);
          const isLargeBinary =
            info.backing === 'opfs-sparse' || info.size > LARGE_FILE_LOCALSTORAGE_LIMIT;
          const changed =
            !prev ||
            prev.size !== info.size ||
            prev.backing !== info.backing ||
            prev.opfsKey !== info.opfsKey ||
            prev.mtime !== info.mtime ||
            (!isLargeBinary && prev.content !== info.content);

          if (changed) {
            lastSyncedHostMapRef.current.set(absPath, info);
            jobs.push({
              mountPath,
              dirHandle,
              relParts: absPath.slice(mountPath.length + 1).split('/').filter(Boolean),
              name: info.name,
              size: info.size,
              content: info.content,
              isLargeBinary,
              opfsKey: info.opfsKey
            });
          }
        }
      }

      if (jobs.length === 0) return;

      hostSyncQueueRef.current = hostSyncQueueRef.current
        .then(async () => {
          for (const job of jobs) {
            if (job.isLargeBinary) {
              const ok = await streamBinaryFileToDirectoryHandle(
                job.dirHandle,
                job.relParts,
                job.size,
                job.opfsKey
              );
              if (ok) {
                const folder = job.mountPath.split('/').pop() || job.mountPath;
                const mib = (job.size / (1024 * 1024)).toFixed(1);
                setLines((prev) => [
                  ...prev,
                  {
                    id: nextIdRef.current++,
                    type: 'emerald',
                    text: `[HOST SYNC] Streamed '${job.name}' (${mib} MiB · ${job.size.toLocaleString()} B) to readwrite host folder '${folder}'.`
                  }
                ]);
              }
            } else {
              await writeFileToDirectoryHandle(job.dirHandle, job.relParts, job.content);
            }
          }
        })
        .catch(() => {
          // Non-fatal background sync guard; never interrupt terminal or Python writes
        });
    },
    []
  );

  const refreshModifiedOutputs = useCallback(
    (nextVfs: VfsNode, activeHome = DEFAULT_HOME) => {
      const afterMap = collectVfsFileMap(nextVfs, [activeHome, '/tmp']);
      setModifiedOutputs(diffModifiedOutputs(baselineVfsMapRef.current, afterMap, activeHome));
      scheduleBackgroundHostSync(nextVfs);
    },
    [scheduleBackgroundHostSync]
  );

  useEffect(() => {
    if (installedPackages.python3) {
      void preloadPyodide();
    }
  }, [installedPackages.python3]);

  useEffect(() => {
    try {
      const prev = loadPersistedMeta() as Record<string, unknown>;
      window.localStorage.setItem(
        NEXOS_VM_STORAGE_KEY,
        JSON.stringify({
          ...prev,
          cwd,
          env,
          installedPackages,
          aptUpdatedAt,
          history
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [cwd, env, installedPackages, aptUpdatedAt, history]);

  useEffect(() => {
    const client = new NativeUbuntuBridgeClient();
    client.onStatusChange = (status, detail) => {
      setBridgeStatus(status);
      setBridgeDetail(detail ?? '');
    };
    client.onHello = (info) => {
      setBridgeHello(info);
      setBridgeCwd(info.cwd);
    };
    bridgeClientRef.current = client;

    return () => {
      clearBootTimers();
      cancelledRef.current = true;
      cancelPythonExecution();
      client.disconnect();
      bridgeClientRef.current = null;
    };
  }, [clearBootTimers]);

  useEffect(() => {
    if (scrollBoxRef.current) {
      scrollBoxRef.current.scrollTop = scrollBoxRef.current.scrollHeight;
    }
  }, [lines, isExecutingChain, replMode]);

  useEffect(() => {
    if (focusTrigger !== prevFocusTriggerRef.current) {
      prevFocusTriggerRef.current = focusTrigger;
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [focusTrigger]);

  useEffect(() => {
    if (rebootTrigger !== prevRebootTriggerRef.current) {
      prevRebootTriggerRef.current = rebootTrigger;
      clearBootTimers();
      cancelledRef.current = true;
      cancelPythonExecution();
      clearPythonReplSession(REPL_SESSION_ID);
      setIsStreamingBoot(false);
      setIsExecutingChain(false);
      setReplMode(false);
      setReplBuffer('');
      setEditorConfig(null);
      setMountedVolumes([]);
      setModifiedOutputs([]);
      dirHandlesRef.current.clear();
      setCwd(DEFAULT_HOME);
      setEnv(INITIAL_ENV);
      setInstalledPackages(BASE_INSTALLED_PACKAGES);
      setAptUpdatedAt(null);
      setHistory([]);
      setInput('');
      setLines([
        ...INITIAL_LINES,
        {
          id: nextIdRef.current++,
          type: 'emerald',
          text: '[COLD REBOOT] Kernel panic recovered · Default Ubuntu/NexFS & packages restored.'
        }
      ]);
      setLastTrace({
        command: 'init',
        tier: 'Tier 1 · POSIX Built-in',
        subsystem: 'Kernel/HAL',
        stages: [1, 2, 3, 4, 5, 6, 7],
        summary: 'Hard Reboot -> Stages 1..7 Boot Recovery -> Stage 7 (NexOS>_)'
      });
    }
  }, [rebootTrigger, clearBootTimers]);

  const homeDir = env.HOME || DEFAULT_HOME;
  const userName = env.USER || 'nexos';
  const hostName =
    execMode === 'bridge' && bridgeStatus === 'connected' && bridgeHello
      ? bridgeHello.hostname
      : env.HOSTNAME || 'nexos-vbox';
  const activePromptCwd =
    execMode === 'bridge' && bridgeStatus === 'connected' && bridgeCwd ? bridgeCwd : cwd;
  const promptPath = formatPromptCwd(activePromptCwd, homeDir);
  const bashPrompt = `${userName}@${hostName}:${promptPath}${userName === 'root' ? '#' : '$'}`;
  const currentPrompt = replMode ? (replBuffer ? '...' : '>>>') : bashPrompt;

  const appendLines = useCallback((newItems: Omit<TerminalLine, 'id'>[]) => {
    if (newItems.length === 0) return;
    setLines((prev) => [
      ...prev,
      ...newItems.map((item) => ({ ...item, id: nextIdRef.current++ }))
    ]);
  }, []);

  const upsertLineById = useCallback(
    (id: number, type: TerminalLine['type'], text: string) => {
      setLines((prev) => {
        const exists = prev.some((l) => l.id === id);
        if (exists) {
          return prev.map((l) => (l.id === id ? { ...l, type, text } : l));
        }
        return [...prev, { id, type, text }];
      });
    },
    []
  );

  const runLiveBootTrace = useCallback(
    (highlightInDiagram: boolean) => {
      clearBootTimers();
      setIsStreamingBoot(true);

      const bootStages = WORKFLOW_STAGES.slice(0, 7);
      setLines((prev) => [
        ...prev,
        {
          id: nextIdRef.current++,
          type: 'accent',
          text: 'Streaming live kernel boot trace (Stages 01 -> 07)...'
        }
      ]);

      setLastTrace({
        command: 'boot --trace',
        tier: 'Tier 1 · POSIX Built-in',
        subsystem: 'Kernel/HAL',
        stages: [1, 2, 3, 4, 5, 6, 7],
        summary: 'Live Boot Trace: Stages 1 -> 2 -> 3 -> 4 <-> 5 -> 6 -> 7 (NexOS>_)'
      });

      bootStages.forEach((stage, idx) => {
        const timerId = window.setTimeout(() => {
          const stageTrail = bootStages.slice(0, idx + 1).map((s) => s.id);

          setLines((prev) => [
            ...prev,
            {
              id: nextIdRef.current++,
              type: stage.id === 7 ? 'emerald' : 'output',
              text: `[Stage ${String(stage.id).padStart(2, '0')} · ${stage.title}] ${stage.bootLog}`
            }
          ]);

          if (highlightInDiagram) {
            onHighlightPath(stageTrail, false);
          }

          if (idx === bootStages.length - 1) {
            setIsStreamingBoot(false);
            setLines((prev) => [
              ...prev,
              {
                id: nextIdRef.current++,
                type: 'accent',
                text: 'Boot sequence complete. Userland shell active at Stage 7 (NexOS>_).'
              }
            ]);
          }
        }, idx * 300);

        bootTimersRef.current.push(timerId);
      });
    },
    [clearBootTimers, onHighlightPath]
  );

  const runAptInteractive = useCallback(
    async (
      args: string[],
      state: {
        vfs: VfsNode;
        packages: Record<string, InstalledPackageState>;
        updatedAt: string | null;
      },
      captureOutput: boolean
    ): Promise<{
      exitCode: number;
      capturedLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[];
      nextVfs?: VfsNode;
      nextPackages?: Record<string, InstalledPackageState>;
      nextUpdatedAt?: string | null;
      summary: string;
    }> => {
      const sub = (args[0] ?? '').toLowerCase();
      const captured: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];

      const emit = (type: 'output' | 'accent' | 'emerald' | 'error', text: string) => {
        captured.push({ type, text });
        if (!captureOutput) {
          appendLines([{ type, text }]);
        }
      };

      if (!sub || sub === '--help' || sub === 'help') {
        emit('accent', 'apt 2.7.14 (amd64) — Ubuntu Noble / NexOS Package Manager');
        emit('output', 'Usage: sudo apt update | upgrade | install [-y] <pkgs...> | remove <pkg>');
        emit('output', '       apt search <query> | apt list --installed');
        return { exitCode: 0, capturedLines: captured, summary: 'Stage 8 -> apt help' };
      }

      if (sub === 'update') {
        const updateLines: { type: 'output' | 'accent' | 'emerald'; text: string; delay: number }[] = [
          { type: 'output', text: 'Hit:1 http://archive.nexos.dev/ubuntu noble InRelease', delay: 110 },
          { type: 'output', text: 'Get:2 http://archive.nexos.dev/ubuntu noble-updates InRelease [126 kB]', delay: 130 },
          { type: 'output', text: 'Get:3 http://security.nexos.dev/ubuntu noble-security InRelease [126 kB]', delay: 130 },
          { type: 'output', text: 'Get:4 http://archive.nexos.dev/ubuntu noble/universe amd64 Packages [4,568 kB]', delay: 160 },
          { type: 'output', text: 'Fetched 4,820 kB in 1s (4,820 kB/s)', delay: 90 },
          { type: 'output', text: 'Reading package lists... Done', delay: 120 },
          { type: 'output', text: 'Building dependency tree... Done', delay: 70 },
          { type: 'output', text: 'Reading state information... Done', delay: 70 },
          {
            type: 'emerald',
            text: `${Object.keys(APT_CATALOG).length} packages in repository index. Cache updated cleanly.`,
            delay: 0
          }
        ];

        for (const item of updateLines) {
          if (cancelledRef.current) break;
          emit(item.type, item.text);
          if (!captureOutput && item.delay > 0) await sleepMs(item.delay);
        }
        return {
          exitCode: 0,
          capturedLines: captured,
          nextUpdatedAt: new Date().toISOString(),
          summary: 'Stage 8 -> Stage 11 (apt update: refreshed Ubuntu Noble index) -> Stage 12'
        };
      }

      if (sub === 'upgrade') {
        const outdated = Object.values(state.packages)
          .map((cur) => {
            const cat = APT_CATALOG[cur.name];
            return cat && cat.version !== cur.version ? cat : null;
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        emit('output', 'Reading package lists... Done');
        emit('output', 'Building dependency tree... Done');
        emit('output', 'Reading state information... Done');
        emit('output', 'Calculating upgrade... Done');

        if (outdated.length === 0) {
          emit('emerald', '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.');
          return { exitCode: 0, capturedLines: captured, summary: 'Stage 8 -> apt upgrade (up to date)' };
        }

        const totalKb = outdated.reduce((s, p) => s + p.downloadKb, 0);
        emit('accent', 'The following packages will be upgraded:');
        emit('output', `  ${outdated.map((p) => p.name).join(' ')}`);
        emit(
          'output',
          `${outdated.length} upgraded, 0 newly installed, 0 to remove. Need to get ${totalKb.toLocaleString()} kB.`
        );

        const nextPackages = { ...state.packages };
        if (!captureOutput) {
          const progId = nextIdRef.current++;
          for (const pct of [15, 45, 75, 100]) {
            if (cancelledRef.current) break;
            upsertLineById(progId, 'accent', formatAptProgressBar(pct));
            await sleepMs(140);
          }
        }
        for (const entry of outdated) {
          emit('output', `Preparing to unpack .../${entry.name}_${entry.version}_${entry.arch}.deb ...`);
          emit('output', `Unpacking ${entry.name} (${entry.version}) over (${nextPackages[entry.name].version}) ...`);
          emit('emerald', `Setting up ${entry.name} (${entry.version}) ...`);
          nextPackages[entry.name] = {
            name: entry.name,
            version: entry.version,
            arch: entry.arch,
            summary: entry.summary,
            binaries: entry.binaries,
            installedAt: new Date().toISOString()
          };
        }

        const nextVfs = applyPackagesToVfs(
          cloneVfs(state.vfs),
          nextPackages,
          `${new Date().toISOString()} upgrade ${outdated.map((p) => p.name).join(',')}`
        );
        return {
          exitCode: 0,
          capturedLines: captured,
          nextVfs,
          nextPackages,
          summary: `Stage 8 -> Stage 11 (apt upgrade: ${outdated.map((p) => p.name).join(', ')})`
        };
      }

      if (sub === 'install') {
        const targets = args.slice(1).filter((a) => !a.startsWith('-'));
        if (targets.length === 0) {
          emit('error', 'E: No packages specified (usage: sudo apt install [-y] <pkg1> <pkg2>)');
          return { exitCode: 100, capturedLines: captured, summary: 'Stage 8 -> apt install (-EINVAL)' };
        }

        emit('output', 'Reading package lists... Done');
        emit('output', 'Building dependency tree... Done');
        emit('output', 'Reading state information... Done');

        const plan = resolveAptInstallPlan(targets, state.packages);
        if (plan.unknown.length > 0) {
          for (const u of plan.unknown) {
            emit('error', `E: Unable to locate package ${u}`);
          }
          return {
            exitCode: 100,
            capturedLines: captured,
            summary: `Stage 8 -> apt install (-ENOENT '${plan.unknown.join(', ')}')`
          };
        }

        for (const already of plan.alreadyNewest) {
          emit('output', `${already} is already the newest version (${state.packages[already].version}).`);
        }

        const changes = [...plan.toInstall, ...plan.toUpgrade];
        if (changes.length === 0) {
          emit('emerald', '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.');
          return {
            exitCode: 0,
            capturedLines: captured,
            summary: 'Stage 8 -> apt install (all requested packages already newest)'
          };
        }

        if (plan.toInstall.length > 0) {
          emit('accent', 'The following NEW packages will be installed:');
          emit('output', `  ${plan.toInstall.map((p) => p.name).join(' ')}`);
        }
        if (plan.toUpgrade.length > 0) {
          emit('accent', 'The following packages will be upgraded:');
          emit('output', `  ${plan.toUpgrade.map((p) => p.name).join(' ')}`);
        }
        emit(
          'output',
          `${plan.toUpgrade.length} upgraded, ${plan.toInstall.length} newly installed, 0 to remove.`
        );
        emit(
          'output',
          `Need to get ${plan.totalDownloadKb.toLocaleString()} kB of archives. After this operation, ${(
            plan.totalInstalledKb / 1024
          ).toFixed(1)} MB of additional disk space will be used.`
        );

        for (let idx = 0; idx < changes.length; idx++) {
          if (cancelledRef.current) break;
          const p = changes[idx];
          emit(
            'output',
            `Get:${idx + 1} http://archive.nexos.dev/ubuntu noble/main amd64 ${p.name} ${p.version} [${p.downloadKb} kB]`
          );
          if (!captureOutput) await sleepMs(90);
        }

        if (!captureOutput) {
          const progId = nextIdRef.current++;
          for (const pct of [15, 40, 70, 90, 100]) {
            if (cancelledRef.current) break;
            upsertLineById(progId, 'accent', formatAptProgressBar(pct));
            await sleepMs(130);
          }
        } else {
          emit('accent', formatAptProgressBar(100));
        }

        const nextPackages = { ...state.packages };
        for (const p of changes) {
          if (cancelledRef.current) break;
          emit('output', `Selecting previously unselected package ${p.name}.`);
          emit('output', `Unpacking ${p.name} (${p.version}) ...`);
          nextPackages[p.name] = {
            name: p.name,
            version: p.version,
            arch: p.arch,
            summary: p.summary,
            binaries: p.binaries,
            installedAt: new Date().toISOString()
          };
        }
        for (const p of changes) {
          if (cancelledRef.current) break;
          emit('emerald', `Setting up ${p.name} (${p.version}) ...`);
        }

        const nextVfs = applyPackagesToVfs(
          cloneVfs(state.vfs),
          nextPackages,
          `${new Date().toISOString()} install ${changes.map((p) => `${p.name}=${p.version}`).join(',')}`
        );

        if (nextPackages.python3 && !state.packages.python3) {
          void preloadPyodide();
        }

        return {
          exitCode: 0,
          capturedLines: captured,
          nextVfs,
          nextPackages,
          summary: `Stage 8 -> Stage 11 (apt install: ${changes.map((p) => p.name).join(', ')}) -> Stage 12`
        };
      }

      if (sub === 'remove' || sub === 'purge') {
        const targets = args.slice(1).filter((a) => !a.startsWith('-'));
        if (targets.length === 0) {
          emit('error', `E: No package specified for ${sub}`);
          return { exitCode: 100, capturedLines: captured, summary: `Stage 8 -> apt ${sub} (-EINVAL)` };
        }
        const nextPackages = { ...state.packages };
        const removed: string[] = [];
        for (const raw of targets) {
          const name = normalizePackageName(raw);
          if (!nextPackages[name]) {
            emit('output', `Package '${name}' is not installed, so not removed`);
          } else {
            delete nextPackages[name];
            removed.push(name);
            emit('output', `Removing ${name} ...`);
          }
        }
        const nextVfs = applyPackagesToVfs(
          cloneVfs(state.vfs),
          nextPackages,
          `${new Date().toISOString()} remove ${removed.join(',')}`
        );
        if (removed.length > 0) {
          emit('emerald', `Removed ${removed.join(', ')} and updated /var/lib/dpkg/status.`);
        }
        return {
          exitCode: 0,
          capturedLines: captured,
          nextVfs,
          nextPackages,
          summary: `Stage 8 -> Stage 11 (apt ${sub}: ${removed.join(', ') || 'none'})`
        };
      }

      if (sub === 'search') {
        const q = (args[1] ?? '').toLowerCase();
        emit('output', 'Sorting... Done');
        emit('output', 'Full Text Search... Done');
        const matches = Object.values(APT_CATALOG).filter(
          (p) =>
            !q ||
            p.name.toLowerCase().includes(q) ||
            p.summary.toLowerCase().includes(q) ||
            p.binaries.some((b) => b.includes(q))
        );
        if (matches.length === 0) {
          emit('output', `No packages matched '${q}'.`);
        } else {
          for (const m of matches) {
            const inst = state.packages[m.name] ? ' [installed]' : '';
            emit('emerald', `${m.name}/noble ${m.version} ${m.arch}${inst}`);
            emit('output', `  ${m.summary}`);
          }
        }
        return {
          exitCode: 0,
          capturedLines: captured,
          summary: `Stage 8 -> apt search '${q || '*'}'`
        };
      }

      if (sub === 'list') {
        const installedOnly = args.includes('--installed');
        const upgradableOnly = args.includes('--upgradable');
        emit('output', 'Listing... Done');
        for (const entry of Object.values(APT_CATALOG).sort((a, b) => a.name.localeCompare(b.name))) {
          const cur = state.packages[entry.name];
          if (installedOnly && !cur) continue;
          if (upgradableOnly && (!cur || cur.version === entry.version)) continue;
          const tag = cur
            ? cur.version !== entry.version
              ? ` [upgradable from: ${cur.version}]`
              : ' [installed]'
            : '';
          emit('output', `${entry.name}/noble ${entry.version} ${entry.arch}${tag}`);
        }
        return {
          exitCode: 0,
          capturedLines: captured,
          summary: 'Stage 8 -> apt list'
        };
      }

      emit('error', `E: Invalid operation ${sub}`);
      return { exitCode: 1, capturedLines: captured, summary: `Stage 8 -> apt error (${sub})` };
    },
    [appendLines, upsertLineById]
  );

  const executeSingleShellStep = useCallback(
    async (
      stepCommand: string,
      state: {
        vfs: VfsNode;
        cwd: string;
        processes: ProcessRow[];
        env: Record<string, string>;
        packages: Record<string, InstalledPackageState>;
        updatedAt: string | null;
        history: string[];
      },
      highlightInDiagram: boolean
    ): Promise<{
      exitCode: number;
      vfs: VfsNode;
      cwd: string;
      processes: ProcessRow[];
      env: Record<string, string>;
      packages: Record<string, InstalledPackageState>;
      updatedAt: string | null;
      tier: string;
      subsystem: SubsystemName;
      stages: number[];
      summary: string;
      stopChain?: boolean;
      enteredRepl?: boolean;
    }> => {
      const { segments, redirect } = splitPipelineAndRedirect(stepCommand);
      if (segments.length === 0) {
        return {
          ...state,
          exitCode: 0,
          tier: 'Tier 1 · POSIX Built-in',
          subsystem: 'Kernel/HAL',
          stages: [7],
          summary: 'Stage 7 (NexOS>_ idle)'
        };
      }

      const firstSegTokens = tokenizeArgs(segments[0], state.env);
      const isSudoFirst = (firstSegTokens[0] ?? '').toLowerCase() === 'sudo';
      const firstCmd = ((isSudoFirst ? firstSegTokens[1] : firstSegTokens[0]) ?? '').toLowerCase();
      const firstArgs = isSudoFirst ? firstSegTokens.slice(2) : firstSegTokens.slice(1);
      const hasPostProcess = segments.length > 1 || Boolean(redirect);
      const curHome = state.env.HOME || DEFAULT_HOME;

      const applyPostPipelineAndRedirect = (
        baseLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[],
        workingVfs: VfsNode
      ): { finalLines: typeof baseLines; nextVfs: VfsNode; exitCode: number } => {
        let curLines = baseLines;
        let nextVfs = workingVfs;
        let exitCode = 0;

        if (segments.length > 1) {
          const payload = curLines.map((l) => l.text).join('\n');
          const pipeCmd = segments.slice(1).join(' | ');
          const pipedRes = executeTier1Command(pipeCmd, {
            vfs: nextVfs,
            cwd: state.cwd,
            processes: state.processes,
            env: state.env,
            history: state.history,
            installedPackages: state.packages
          });
          // Re-run through cat <payload> | <pipeCmd> cleanly via temp evaluation if stdin wasn't passed
          const synthTemp = cloneVfs(nextVfs);
          const tmpNode = getNodeAt(synthTemp, '/tmp');
          const pipeKey = '__nexsh_pipe_stdin__';
          if (tmpNode?.type === 'dir' && tmpNode.children) {
            tmpNode.children[pipeKey] = {
              name: pipeKey,
              type: 'file',
              perms: '-rw-r--r--',
              owner: 'root',
              group: 'nexfs',
              size: payload.length,
              mtime: 'Dec 06 10:40',
              content: payload
            };
            const fullPipeRes = executeTier1Command(`cat /tmp/${pipeKey} | ${pipeCmd}`, {
              vfs: synthTemp,
              cwd: state.cwd,
              processes: state.processes,
              env: state.env,
              history: state.history,
              installedPackages: state.packages
            });
            if (fullPipeRes.nextVfs) {
              const cleaned = cloneVfs(fullPipeRes.nextVfs);
              const cleanedTmp = getNodeAt(cleaned, '/tmp');
              if (cleanedTmp?.children) delete cleanedTmp.children[pipeKey];
              nextVfs = cleaned;
            }
            curLines = fullPipeRes.lines;
            exitCode = fullPipeRes.exitCode;
          } else {
            curLines = pipedRes.lines;
            exitCode = pipedRes.exitCode;
          }
        }

        if (redirect) {
          const updated = cloneVfs(nextVfs);
          const absTarget = resolveAbsPath(state.cwd, redirect.target, curHome);
          const { parent, name } = getParentAndName(updated, absTarget);
          if (!parent || parent.type !== 'dir' || !parent.children) {
            return {
              finalLines: [{ type: 'error', text: `nexsh: ${redirect.target}: No such directory` }],
              nextVfs,
              exitCode: 1
            };
          }
          const existing = parent.children[name];
          const textBody = curLines.filter((l) => l.type !== 'error').map((l) => l.text).join('\n');
          const errLines = curLines.filter((l) => l.type === 'error');
          const nextContent =
            redirect.mode === 'append' && existing?.content
              ? `${existing.content}\n${textBody}`
              : textBody;
          parent.children[name] = {
            name,
            type: 'file',
            perms: existing?.perms ?? '-rw-r--r--',
            owner: existing?.owner ?? (state.env.USER || 'nexos'),
            group: existing?.group ?? 'nexfs',
            size: nextContent.length,
            mtime: 'Dec 06 10:40',
            content: nextContent
          };
          return { finalLines: errLines, nextVfs: updated, exitCode: errLines.length > 0 ? 1 : exitCode };
        }

        return { finalLines: curLines, nextVfs, exitCode };
      };

      // A. Interactive apt / apt-get handler
      if (firstCmd === 'apt' || firstCmd === 'apt-get') {
        const aptRes = await runAptInteractive(
          firstArgs,
          { vfs: state.vfs, packages: state.packages, updatedAt: state.updatedAt },
          hasPostProcess
        );
        let nextVfs = aptRes.nextVfs ?? state.vfs;
        const nextPackages = aptRes.nextPackages ?? state.packages;
        const nextUpdatedAt = aptRes.nextUpdatedAt !== undefined ? aptRes.nextUpdatedAt : state.updatedAt;
        if (aptRes.nextVfs) onUpdateVfs(aptRes.nextVfs);
        if (aptRes.nextPackages) setInstalledPackages(nextPackages);
        if (aptRes.nextUpdatedAt !== undefined) setAptUpdatedAt(nextUpdatedAt);

        if (hasPostProcess) {
          const post = applyPostPipelineAndRedirect(aptRes.capturedLines, nextVfs);
          nextVfs = post.nextVfs;
          onUpdateVfs(nextVfs);
          appendLines(post.finalLines);
        }

        return {
          ...state,
          vfs: nextVfs,
          packages: nextPackages,
          updatedAt: nextUpdatedAt,
          exitCode: aptRes.exitCode,
          tier: 'Tier 2 · APT Package Manager',
          subsystem: 'File System',
          stages: [7, 8, 11, 12, 13],
          summary: aptRes.summary
        };
      }

      // B. Real In-Browser Python 3 (Pyodide WASM + JS fallback + Interactive REPL)
      if (firstCmd === 'python3' || firstCmd === 'python') {
        if (!isBinaryInstalled('python3', state.packages)) {
          const msg = formatUbuntuNotFoundMessage(firstCmd, getPackageForCommand(firstCmd) ?? 'python3');
          appendLines(msg.map((text, idx) => ({ type: idx === 0 ? 'error' : 'accent', text })));
          return {
            ...state,
            exitCode: 127,
            tier: 'Tier 2 · PATH Lookup',
            subsystem: 'File System',
            stages: [7, 8, 11, 12],
            summary: "Stage 8 -> PATH Lookup (-ENOENT: install via 'sudo apt install python3')"
          };
        }

        if (firstArgs.includes('--version') || firstArgs.includes('-V')) {
          const out = [{ type: 'output' as const, text: 'Python 3.12.3' }];
          if (hasPostProcess) {
            const post = applyPostPipelineAndRedirect(out, state.vfs);
            onUpdateVfs(post.nextVfs);
            appendLines(post.finalLines);
            return {
              ...state,
              vfs: post.nextVfs,
              exitCode: post.exitCode,
              tier: 'Tier 2 · Python 3.12.3',
              subsystem: 'Process Manager',
              stages: [7, 8, 9, 12, 13],
              summary: 'Stage 8 -> Stage 9 (python3 --version) -> Stage 12'
            };
          }
          appendLines(out);
          return {
            ...state,
            exitCode: 0,
            tier: 'Tier 2 · Python 3.12.3',
            subsystem: 'Process Manager',
            stages: [7, 8, 9, 12, 13],
            summary: 'Stage 8 -> Stage 9 (python3 --version) -> Stage 12'
          };
        }

        const cFlagIdx = firstArgs.findIndex((a) => a === '-c');
        const scriptFile = cFlagIdx === -1 ? firstArgs.find((a) => !a.startsWith('-')) : undefined;

        if (cFlagIdx === -1 && !scriptFile) {
          clearPythonReplSession(REPL_SESSION_ID);
          setReplBuffer('');
          setReplMode(true);
          appendLines([
            {
              type: 'accent',
              text: 'Python 3.12.3 (main, Ubuntu Noble / NexOS WebAssembly) on linux'
            },
            {
              type: 'output',
              text: 'Type "exit()" or press Ctrl+C to return to /bin/nexsh.'
            }
          ]);
          void preloadPyodide();
          return {
            ...state,
            exitCode: 0,
            tier: 'Tier 2 · Python 3.12 REPL',
            subsystem: 'Process Manager',
            stages: [7, 8, 9, 10, 12],
            summary: 'Stage 8 -> Stage 9 (python3 interactive REPL) -> Stage 10 (WASM VM)',
            stopChain: true,
            enteredRepl: true
          };
        }

        let codeToRun = '';
        let argv = ['python3'];
        let resolvedScriptPath: string | undefined;

        if (cFlagIdx >= 0) {
          codeToRun = firstArgs[cFlagIdx + 1] ?? '';
          argv = ['-c', ...firstArgs.slice(cFlagIdx + 2)];
        } else if (scriptFile) {
          const abs = resolveAbsPath(state.cwd, scriptFile, curHome);
          const node = getNodeAt(state.vfs, abs);
          if (!node || node.type === 'dir') {
            appendLines([
              {
                type: 'error',
                text: `${firstCmd}: can't open file '${scriptFile}': [Errno 2] No such file or directory`
              }
            ]);
            return {
              ...state,
              exitCode: 2,
              tier: 'Tier 2 · Python 3.12.3',
              subsystem: 'File System',
              stages: [7, 8, 11, 12],
              summary: `Stage 8 -> Stage 11 (python3 '${scriptFile}' -> -ENOENT)`
            };
          }
          codeToRun = node.content ?? '';
          const scriptIdx = firstArgs.indexOf(scriptFile);
          argv = [abs, ...firstArgs.slice(scriptIdx + 1)];
          resolvedScriptPath = abs;
        }

        const pyNoticeId = !isPyodideLoaded() ? nextIdRef.current++ : null;
        if (pyNoticeId !== null) {
          upsertLineById(
            pyNoticeId,
            'accent',
            '[python3] Initializing CPython 3.12 WebAssembly runtime & mounting NexFS...'
          );
        }

        let streamedStdoutCount = 0;
        let streamedStderrCount = 0;

        const pyRes = await runPythonWithVfs({
          code: codeToRun,
          vfs: state.vfs,
          cwd: state.cwd,
          argv,
          scriptPath: resolvedScriptPath,
          env: state.env,
          processes: state.processes,
          installedPackages: state.packages,
          onStdout: !hasPostProcess
            ? (line) => {
                streamedStdoutCount += 1;
                appendLines([{ type: 'output', text: line }]);
              }
            : undefined,
          onStderr: !hasPostProcess
            ? (line) => {
                streamedStderrCount += 1;
                appendLines([{ type: 'error', text: line }]);
              }
            : undefined
        });

        if (pyNoticeId !== null) {
          upsertLineById(
            pyNoticeId,
            'emerald',
            `[python3] ${pyRes.engine === 'pyodide' ? 'Pyodide WASM 3.12' : 'NexOS Python 3.12'} ready · VFS synced.`
          );
        }

        let nextVfs = pyRes.nextVfs;
        onUpdateVfs(nextVfs);

        if (hasPostProcess) {
          const pyLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [
            ...pyRes.stdout.map((text) => ({ type: 'output' as const, text })),
            ...pyRes.stderr.map((text) => ({ type: 'error' as const, text }))
          ];
          const post = applyPostPipelineAndRedirect(pyLines, nextVfs);
          nextVfs = post.nextVfs;
          onUpdateVfs(nextVfs);
          appendLines(post.finalLines);
        } else {
          const remainingLines: { type: 'output' | 'error'; text: string }[] = [
            ...pyRes.stdout
              .slice(streamedStdoutCount)
              .map((text) => ({ type: 'output' as const, text })),
            ...pyRes.stderr
              .slice(streamedStderrCount)
              .map((text) => ({ type: 'error' as const, text }))
          ];
          if (remainingLines.length > 0) {
            appendLines(remainingLines);
          }
        }

        return {
          ...state,
          vfs: nextVfs,
          exitCode: pyRes.exitCode,
          tier: pyRes.engine === 'pyodide' ? 'Tier 2 · Pyodide WASM 3.12' : 'Tier 2 · Python 3.12',
          subsystem: 'Process Manager',
          stages: [7, 8, 9, 10, 11, 12, 13],
          summary: `Stage 8 -> Stage 9 (${firstCmd} ${pyRes.engine}) -> Stage 11 (VFS sync) -> Stage 13`
        };
      }

      // C. Full File-Driven fio Storage Benchmark Utility
      if (firstCmd === 'fio') {
        if (!isBinaryInstalled('fio', state.packages)) {
          const msg = formatUbuntuNotFoundMessage('fio', getPackageForCommand('fio') ?? 'fio');
          appendLines(msg.map((text, idx) => ({ type: idx === 0 ? 'error' : 'accent', text })));
          return {
            ...state,
            exitCode: 127,
            tier: 'Tier 2 · PATH Lookup',
            subsystem: 'File System',
            stages: [7, 8, 11, 12],
            summary: "Stage 8 -> PATH Lookup (-ENOENT: install via 'sudo apt install fio')"
          };
        }

        if (firstArgs.includes('--version') || firstArgs.includes('-v')) {
          const out = [{ type: 'output' as const, text: 'fio-3.36' }];
          appendLines(out);
          return {
            ...state,
            exitCode: 0,
            tier: 'Tier 2 · fio Storage Bench',
            subsystem: 'File System',
            stages: [7, 8, 11, 12],
            summary: 'Stage 8 -> fio --version (fio-3.36)'
          };
        }

        const resolved = resolveFioConfigsFromVfs(firstArgs, state.vfs, state.cwd, curHome);
        if (resolved.missingFile) {
          appendLines([
            {
              type: 'error',
              text: `fio: ${resolved.missingFile}: No such file or directory`
            }
          ]);
          return {
            ...state,
            exitCode: 2,
            tier: 'Tier 2 · fio Storage Bench',
            subsystem: 'File System',
            stages: [7, 8, 11, 12],
            summary: `Stage 8 -> Stage 11 (fio '${resolved.missingFile}' -> -ENOENT)`
          };
        }

        const reports: FioReportResult[] = [];
        for (let idx = 0; idx < resolved.configs.length; idx++) {
          const cfg = resolved.configs[idx];
          const progId = !hasPostProcess ? nextIdRef.current++ : null;
          const report = await runFioJobWithHardware(cfg, {
            onProgress:
              progId !== null
                ? (pct, liveBw, liveIops) => {
                    upsertLineById(
                      progId,
                      'accent',
                      formatFioProgressLine(cfg, pct, liveBw, liveIops)
                    );
                  }
                : undefined,
            isCancelled: () => cancelledRef.current
          });
          reports.push(report);
        }

        const primaryCfg = resolved.configs[0];
        const primaryReport = reports[0];

        const beforeFioMap = collectVfsFileMap(state.vfs, [curHome, '/tmp']);
        let nextVfs = state.vfs;
        resolved.configs.forEach((cfg, idx) => {
          nextVfs = applyFioArtifactsToVfs(
            nextVfs,
            cfg,
            reports[idx],
            state.cwd,
            curHome,
            userName
          );
        });
        const createdPaths = diffModifiedOutputs(
          beforeFioMap,
          collectVfsFileMap(nextVfs, [curHome, '/tmp']),
          curHome
        ).map((entry) => entry.absPath);

        const outLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
        if (primaryCfg.outputFormat === 'json' || primaryCfg.outputFormat === 'json+') {
          const combinedJson =
            reports.length === 1
              ? JSON.stringify(reports[0].jsonPayload, null, 2)
              : JSON.stringify(
                  {
                    'fio version': 'fio-3.36',
                    jobs: reports.flatMap(
                      (r) => (r.jsonPayload.jobs as unknown[]) ?? []
                    )
                  },
                  null,
                  2
                );
          outLines.push({ type: 'output', text: combinedJson });
        } else {
          reports.forEach((rep, idx) => {
            if (idx > 0) outLines.push({ type: 'output', text: '' });
            outLines.push(...rep.lines);
          });
        }

        if (createdPaths.length > 0) {
          outLines.push({
            type: 'emerald',
            text: `[fio] Persisted ${createdPaths.length} artifact(s): ${createdPaths.join(', ')}`
          });
        }

        if (!hasPostProcess) {
          onUpdateVfs(nextVfs);
          appendLines(outLines);
          return {
            ...state,
            vfs: nextVfs,
            exitCode: 0,
            tier: 'Tier 2 · fio-3.36 NVMe Bench',
            subsystem: 'File System',
            stages: [7, 8, 11, 12, 13],
            summary: `Stage 8 -> Stage 11 (fio ${primaryCfg.rw} bs=${primaryCfg.bs} ${primaryReport.bwMiBs}MiB/s) -> Stage 13`
          };
        }

        const post = applyPostPipelineAndRedirect(outLines, nextVfs);
        nextVfs = post.nextVfs;
        onUpdateVfs(nextVfs);
        appendLines(post.finalLines);
        return {
          ...state,
          vfs: nextVfs,
          exitCode: post.exitCode,
          tier: 'Tier 2 · fio-3.36 NVMe Bench',
          subsystem: 'File System',
          stages: [7, 8, 11, 12, 13],
          summary: `Stage 8 -> Stage 11 (fio ${primaryCfg.rw} bs=${primaryCfg.bs}) -> Stage 13`
        };
      }

      // D. Tier 1 POSIX built-ins
      const res = executeTier1Command(stepCommand, {
        vfs: state.vfs,
        cwd: state.cwd,
        processes: state.processes,
        env: state.env,
        history: state.history,
        installedPackages: state.packages
      });

      if (res.action === 'clear') {
        clearBootTimers();
        setIsStreamingBoot(false);
        setLines([]);
        return {
          ...state,
          exitCode: 0,
          tier: 'Tier 1 · POSIX Built-in',
          subsystem: 'Kernel/HAL',
          stages: res.routedStages,
          summary: res.routeSummary
        };
      }

      if (res.action === 'boot-trace') {
        runLiveBootTrace(highlightInDiagram);
        return {
          ...state,
          exitCode: 0,
          tier: 'Tier 1 · POSIX Built-in',
          subsystem: 'Kernel/HAL',
          stages: [1, 2, 3, 4, 5, 6, 7],
          summary: 'Live Boot Trace: Stages 1 -> 2 -> 3 -> 4 <-> 5 -> 6 -> 7 (NexOS>_)',
          stopChain: true
        };
      }

      if (res.action === 'kernel-panic' && res.panicTrigger) {
        appendLines(res.lines);
        onTriggerPanic({
          ...res.panicTrigger,
          triggerCommand: stepCommand
        });
        return {
          ...state,
          exitCode: res.exitCode,
          tier: 'Tier 1 · Ring 0 Fault',
          subsystem: res.subsystem,
          stages: res.routedStages,
          summary: res.routeSummary,
          stopChain: true
        };
      }

      if (res.action === 'open-editor' && res.editorTarget) {
        const target = res.editorTarget;
        const existing = getNodeAt(state.vfs, target.absPath);
        setEditorConfig({
          editor: target.editor,
          filename: target.filename,
          absPath: target.absPath,
          initialContent: existing
            ? existing.content ?? ''
            : target.filename.toLowerCase().endsWith('.c')
            ? C_STARTER_TEMPLATE
            : '',
          isNewFile: !existing
        });
        return {
          ...state,
          exitCode: 0,
          tier: 'Tier 1 · Virtual Editor',
          subsystem: res.subsystem,
          stages: res.routedStages,
          summary: res.routeSummary,
          stopChain: true
        };
      }

      if (!res.fallbackNeeded) {
        const nextVfs = res.nextVfs ?? state.vfs;
        const nextCwd = res.nextCwd ?? state.cwd;
        const nextProcesses = res.nextProcesses ?? state.processes;
        const nextEnv = res.nextEnv ?? state.env;

        if (res.nextVfs) onUpdateVfs(nextVfs);
        if (res.nextCwd) setCwd(nextCwd);
        if (res.nextProcesses) onUpdateProcesses(nextProcesses);
        if (res.nextEnv) setEnv(nextEnv);
        appendLines(res.lines);

        return {
          ...state,
          vfs: nextVfs,
          cwd: nextCwd,
          processes: nextProcesses,
          env: nextEnv,
          exitCode: res.exitCode,
          tier: 'Tier 1 · POSIX Built-in',
          subsystem: res.subsystem,
          stages: res.routedStages,
          summary: res.routeSummary
        };
      }

      // E. Tier 2 Emulator (gcc, g++, wget, git, pip, node, ./binary, ./script.sh)
      const tier2Res = await executeTier2ClientCommand({
        command: stepCommand,
        cwd: state.cwd,
        vfs: state.vfs,
        processes: state.processes,
        env: state.env,
        installedPackages: state.packages
      });

      if (cancelledRef.current) {
        return {
          ...state,
          exitCode: 130,
          tier: tier2Res.engineLabel,
          subsystem: tier2Res.subsystem,
          stages: [7, 8],
          summary: 'Interrupted (SIGINT)'
        };
      }

      let nextVfs = tier2Res.nextVfs ?? state.vfs;
      if (tier2Res.nextVfs) {
        onUpdateVfs(nextVfs);
      }

      // Executable bash script (.sh) line-by-line execution with variable & chain support
      if (tier2Res.scriptCommands && tier2Res.scriptCommands.length > 0) {
        let scriptState = { ...state, vfs: nextVfs };
        let lastScriptExit = 0;
        for (const rawScriptLine of tier2Res.scriptCommands) {
          if (cancelledRef.current) break;
          const trimmedLine = rawScriptLine.trim();
          if (!trimmedLine || trimmedLine.startsWith('#')) continue;

          // Handle simple bash variable assignments: KEY=VALUE
          const varAssignMatch = trimmedLine.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
          if (varAssignMatch && !trimmedLine.includes(' ')) {
            const varKey = varAssignMatch[1];
            const rawVal = varAssignMatch[2].trim();
            const unquoted =
              (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
              (rawVal.startsWith("'") && rawVal.endsWith("'"))
                ? rawVal.slice(1, -1)
                : rawVal;
            const nextEnv = { ...scriptState.env, [varKey]: unquoted };
            scriptState = { ...scriptState, env: nextEnv };
            setEnv(nextEnv);
            lastScriptExit = 0;
            continue;
          }

          const chained = splitChainedCommands(trimmedLine);
          for (let ci = 0; ci < chained.length; ci++) {
            if (cancelledRef.current) break;
            if (ci > 0) {
              const op = chained[ci - 1].operatorAfter;
              if (op === '&&' && lastScriptExit !== 0) continue;
              if (op === '||' && lastScriptExit === 0) continue;
            }
            const scriptStepRes = await executeSingleShellStep(
              chained[ci].command,
              scriptState,
              false
            );
            scriptState = {
              ...scriptState,
              vfs: scriptStepRes.vfs,
              cwd: scriptStepRes.cwd,
              processes: scriptStepRes.processes,
              env: scriptStepRes.env,
              packages: scriptStepRes.packages,
              updatedAt: scriptStepRes.updatedAt
            };
            lastScriptExit = scriptStepRes.exitCode;
            if (scriptStepRes.stopChain) break;
          }
        }
        const route = stagesForSubsystem('Process Manager');
        return {
          ...scriptState,
          exitCode: lastScriptExit,
          tier: 'Tier 2 · Bash Script Runner',
          subsystem: 'Process Manager',
          stages: route.stages,
          summary: tier2Res.pipelineNote || route.summary
        };
      }

      if (tier2Res.lines.length > 0) {
        appendLines(tier2Res.lines);
      }

      const route = stagesForSubsystem(tier2Res.subsystem);
      return {
        ...state,
        vfs: nextVfs,
        exitCode: tier2Res.exitCode,
        tier: tier2Res.engineLabel,
        subsystem: tier2Res.subsystem,
        stages: route.stages,
        summary: tier2Res.pipelineNote || route.summary
      };
    },
    [
      appendLines,
      clearBootTimers,
      onTriggerPanic,
      onUpdateProcesses,
      onUpdateVfs,
      runAptInteractive,
      runLiveBootTrace,
      upsertLineById,
      userName
    ]
  );

  const executeCommand = useCallback(
    async (rawCmd: string, highlightInDiagram = false) => {
      // Handle Python interactive REPL input mode
      if (replMode) {
        const rawLine = rawCmd;
        const trimmedRepl = rawLine.trim();

        appendLines([
          {
            type: 'command',
            prompt: currentPrompt,
            text: rawLine
          }
        ]);

        if (trimmedRepl === 'exit()' || trimmedRepl === 'quit()') {
          clearPythonReplSession(REPL_SESSION_ID);
          setReplBuffer('');
          setReplMode(false);
          appendLines([{ type: 'accent', text: 'Returned to /bin/nexsh.' }]);
          return;
        }

        // Handle multi-line block buffering in REPL
        if (replBuffer) {
          if (trimmedRepl === '') {
            const code = replBuffer;
            setReplBuffer('');
            setIsExecutingChain(true);
            try {
              const pyRes = await runPythonWithVfs({
                code,
                vfs,
                cwd,
                replSessionId: REPL_SESSION_ID,
                env,
                processes,
                installedPackages
              });
              onUpdateVfs(pyRes.nextVfs);
              refreshModifiedOutputs(pyRes.nextVfs);
              appendLines([
                ...pyRes.stdout.map((text) => ({ type: 'output' as const, text })),
                ...pyRes.stderr.map((text) => ({ type: 'error' as const, text }))
              ]);
            } finally {
              setIsExecutingChain(false);
            }
            return;
          }
          setReplBuffer(`${replBuffer}\n${rawLine}`);
          return;
        }

        if (trimmedRepl.endsWith(':')) {
          setReplBuffer(rawLine);
          return;
        }

        if (!trimmedRepl) return;

        setIsExecutingChain(true);
        try {
          const pyRes = await runPythonWithVfs({
            code: rawLine,
            vfs,
            cwd,
            replSessionId: REPL_SESSION_ID,
            env,
            processes,
            installedPackages
          });
          onUpdateVfs(pyRes.nextVfs);
          refreshModifiedOutputs(pyRes.nextVfs);
          appendLines([
            ...pyRes.stdout.map((text) => ({ type: 'output' as const, text })),
            ...pyRes.stderr.map((text) => ({ type: 'error' as const, text }))
          ]);
        } finally {
          setIsExecutingChain(false);
        }
        return;
      }

      const trimmed = rawCmd.trim();
      if (!trimmed) return;

      cancelledRef.current = false;

      const cmdLine: TerminalLine = {
        id: nextIdRef.current++,
        type: 'command',
        prompt: bashPrompt,
        text: trimmed
      };

      const nextHistory = [trimmed, ...history].slice(0, 60);
      setHistory(nextHistory);
      setHistoryIndex(-1);

      // Route to connected Native Ubuntu Bridge (local Linux/VirtualBox WebSocket daemon)
      if (execMode === 'bridge' && bridgeStatus === 'connected' && bridgeClientRef.current) {
        if (trimmed === 'clear') {
          setLines([]);
          return;
        }
        setLines((prev) => [...prev, cmdLine]);
        setIsExecutingChain(true);
        try {
          const bridgeRes = await bridgeClientRef.current.execCommand(
            trimmed,
            bridgeCwd || bridgeHello?.cwd
          );
          if (bridgeRes.cwd) setBridgeCwd(bridgeRes.cwd);

          const outLines: { type: 'output' | 'accent' | 'emerald' | 'error'; text: string }[] = [];
          if (bridgeRes.stdout) {
            bridgeRes.stdout
              .replace(/\r\n/g, '\n')
              .replace(/\n$/, '')
              .split('\n')
              .forEach((line) => outLines.push({ type: 'output', text: line }));
          }
          if (bridgeRes.stderr) {
            bridgeRes.stderr
              .replace(/\r\n/g, '\n')
              .replace(/\n$/, '')
              .split('\n')
              .forEach((line) => outLines.push({ type: 'error', text: line }));
          }

          if (bridgeRes.updatedFiles && Object.keys(bridgeRes.updatedFiles).length > 0) {
            const nextVfs = cloneVfs(vfs);
            const bridgeRoot = `${homeDir.replace(/\/$/, '')}/bridge-outputs`;
            ensureVfsDirectory(nextVfs, bridgeRoot, userName);
            let syncedCount = 0;
            for (const [relPath, fileContent] of Object.entries(bridgeRes.updatedFiles)) {
              const safeRel = relPath.replace(/^(\.\.\/)+/, '').replace(/^\/+/, '');
              if (!safeRel) continue;
              const absDest = `${bridgeRoot}/${safeRel}`;
              const parentPath = absDest.slice(0, absDest.lastIndexOf('/')) || bridgeRoot;
              const fileName = absDest.slice(absDest.lastIndexOf('/') + 1);
              const parentDir = ensureVfsDirectory(nextVfs, parentPath, userName);
              if (parentDir?.children && fileName) {
                parentDir.children[fileName] = {
                  name: fileName,
                  type: 'file',
                  perms: '-rw-r--r--',
                  owner: userName,
                  group: userName,
                  size: fileContent.length,
                  mtime: 'Dec 06 23:36',
                  content: fileContent
                };
                syncedCount++;
              }
            }
            if (syncedCount > 0) {
              onUpdateVfs(nextVfs);
              refreshModifiedOutputs(nextVfs, homeDir);
              outLines.push({
                type: 'emerald',
                text: `[NATIVE BRIDGE] Synced ${syncedCount} host artifact(s) into ~/bridge-outputs`
              });
            }
          }

          appendLines(outLines);
          setLastTrace({
            command: trimmed,
            tier: `Native Ubuntu Bridge · ${bridgeHello?.hostname ?? 'localhost'}`,
            subsystem: 'Kernel/HAL',
            stages: [7, 8, 12, 13],
            summary: `WS Bridge (${bridgeHello?.system ?? 'Linux'} ${bridgeHello?.release ?? ''}) -> Host Kernel -> Sync`
          });
        } catch (err) {
          appendLines([
            {
              type: 'error',
              text: `[NATIVE BRIDGE ERROR] ${err instanceof Error ? err.message : String(err)}`
            }
          ]);
        } finally {
          setIsExecutingChain(false);
          window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 10);
        }
        return;
      }

      const steps = splitChainedCommands(trimmed);
      if (steps.length === 0) return;

      // Fast-path for single clear / boot --trace / nano / vim / panic
      if (steps.length === 1) {
        const { segments } = splitPipelineAndRedirect(steps[0].command);
        const firstTokens = tokenizeArgs(segments[0] ?? '', env);
        const firstCmd = (firstTokens[0] ?? '').toLowerCase();
        if (
          segments.length === 1 &&
          (firstCmd === 'clear' ||
            firstCmd === 'boot' ||
            firstCmd === 'nano' ||
            firstCmd === 'vim' ||
            firstCmd === 'vi' ||
            firstCmd === 'panic')
        ) {
          const quickRes = executeTier1Command(steps[0].command, {
            vfs,
            cwd,
            processes,
            env,
            history: nextHistory,
            installedPackages
          });
          if (quickRes.action === 'clear') {
            clearBootTimers();
            setIsStreamingBoot(false);
            setIsExecutingChain(false);
            setLines([]);
            return;
          }
          if (quickRes.action === 'boot-trace') {
            setLines((prev) => [...prev, cmdLine]);
            runLiveBootTrace(highlightInDiagram);
            return;
          }
          if (quickRes.action === 'kernel-panic' && quickRes.panicTrigger) {
            setLines((prev) => [
              ...prev,
              cmdLine,
              ...quickRes.lines.map((l) => ({
                id: nextIdRef.current++,
                type: l.type,
                text: l.text
              }))
            ]);
            setLastTrace({
              command: trimmed,
              tier: 'Tier 1 · Ring 0 Fault',
              subsystem: quickRes.subsystem,
              stages: quickRes.routedStages,
              summary: quickRes.routeSummary
            });
            onTriggerPanic({
              ...quickRes.panicTrigger,
              triggerCommand: trimmed
            });
            return;
          }
          if (quickRes.action === 'open-editor' && quickRes.editorTarget) {
            setLines((prev) => [...prev, cmdLine]);
            const target = quickRes.editorTarget;
            const existing = getNodeAt(vfs, target.absPath);
            const isNewFile = !existing;
            const initialContent = existing
              ? existing.content ?? ''
              : target.filename.toLowerCase().endsWith('.c')
              ? C_STARTER_TEMPLATE
              : '';

            setEditorConfig({
              editor: target.editor,
              filename: target.filename,
              absPath: target.absPath,
              initialContent,
              isNewFile
            });
            setLastTrace({
              command: trimmed,
              tier: 'Tier 1 · Virtual Editor',
              subsystem: quickRes.subsystem,
              stages: quickRes.routedStages,
              summary: quickRes.routeSummary
            });
            if (highlightInDiagram) {
              onHighlightPath(quickRes.routedStages, false);
            }
            return;
          }
        }
      }

      setLines((prev) => [...prev, cmdLine]);
      setIsExecutingChain(true);

      let workingState = {
        vfs,
        cwd,
        processes,
        env,
        packages: installedPackages,
        updatedAt: aptUpdatedAt,
        history: nextHistory
      };

      let finalTier = 'Tier 1 · POSIX Built-in';
      let finalSubsystem: SubsystemName = 'Kernel/HAL';
      let finalStages: number[] = [7, 8, 12, 13];
      let finalSummary = 'Stage 7 -> Stage 8 -> Stage 12 (Kernel/HAL) -> Stage 13';
      let lastExitCode = 0;

      try {
        for (let i = 0; i < steps.length; i++) {
          if (cancelledRef.current) break;

          if (i > 0) {
            const prevOp = steps[i - 1].operatorAfter;
            if (prevOp === '&&' && lastExitCode !== 0) continue;
            if (prevOp === '||' && lastExitCode === 0) continue;
          }

          const stepRes = await executeSingleShellStep(
            steps[i].command,
            workingState,
            highlightInDiagram
          );

          workingState = {
            ...workingState,
            vfs: stepRes.vfs,
            cwd: stepRes.cwd,
            processes: stepRes.processes,
            env: stepRes.env,
            packages: stepRes.packages,
            updatedAt: stepRes.updatedAt
          };
          lastExitCode = stepRes.exitCode;
          finalTier = stepRes.tier;
          finalSubsystem = stepRes.subsystem;
          finalStages = stepRes.stages;
          finalSummary = stepRes.summary;

          if (stepRes.stopChain) break;
        }

        if (!cancelledRef.current) {
          refreshModifiedOutputs(workingState.vfs);
          setLastTrace({
            command: trimmed,
            tier: finalTier,
            subsystem: finalSubsystem,
            stages: finalStages,
            summary: finalSummary
          });

          if (highlightInDiagram) {
            onHighlightPath(finalStages, false);
          }
        }
      } finally {
        setIsExecutingChain(false);
        window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 10);
      }
    },
    [
      appendLines,
      aptUpdatedAt,
      bashPrompt,
      bridgeCwd,
      bridgeHello,
      bridgeStatus,
      clearBootTimers,
      currentPrompt,
      cwd,
      env,
      execMode,
      executeSingleShellStep,
      history,
      homeDir,
      installedPackages,
      onHighlightPath,
      onTriggerPanic,
      onUpdateVfs,
      processes,
      refreshModifiedOutputs,
      replBuffer,
      replMode,
      runLiveBootTrace,
      userName,
      vfs
    ]
  );

  useEffect(() => {
    if (externalCommand && externalCommand.seq !== prevExternalSeqRef.current) {
      prevExternalSeqRef.current = externalCommand.seq;
      void executeCommand(externalCommand.cmd, true);
    }
  }, [externalCommand, executeCommand]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isExecutingChain) return;
    if (!replMode && !input.trim()) return;
    const cmdToRun = input;
    setInput('');
    void executeCommand(cmdToRun, true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      clearBootTimers();
      cancelledRef.current = true;
      cancelPythonExecution();
      setIsStreamingBoot(false);
      setIsExecutingChain(false);
      setLines([]);
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      clearBootTimers();
      cancelledRef.current = true;
      cancelPythonExecution();
      setIsStreamingBoot(false);
      setIsExecutingChain(false);
      setLines((prev) => [
        ...prev,
        {
          id: nextIdRef.current++,
          type: 'command',
          prompt: currentPrompt,
          text: `${input}^C`
        }
      ]);
      if (replMode) {
        if (replBuffer) {
          setReplBuffer('');
          appendLines([{ type: 'error', text: 'KeyboardInterrupt' }]);
        } else {
          clearPythonReplSession(REPL_SESSION_ID);
          setReplMode(false);
          appendLines([{ type: 'accent', text: 'KeyboardInterrupt — exited Python REPL.' }]);
        }
      }
      setInput('');
      setHistoryIndex(-1);
      return;
    }

    if (replMode) return;

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const nextIdx = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(nextIdx);
      setInput(history[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setInput('');
      } else {
        const nextIdx = historyIndex - 1;
        setHistoryIndex(nextIdx);
        setInput(history[nextIdx]);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const matches = getAutocompleteSuggestions(input, cwd, vfs, installedPackages, homeDir);
      if (matches.length === 1) {
        setInput(matches[0]);
      } else if (matches.length > 1) {
        const lcp = longestCommonPrefix(matches);
        if (lcp.length > input.length) {
          setInput(lcp);
        } else {
          setLines((prev) => [
            ...prev,
            {
              id: nextIdRef.current++,
              type: 'command',
              prompt: currentPrompt,
              text: input
            },
            {
              id: nextIdRef.current++,
              type: 'accent',
              text: matches.map((m) => m.split(/\s+/).pop() ?? m).join('   ')
            }
          ]);
        }
      }
    }
  };

  const registerMountedVolume = useCallback(
    (volume: MountedVolumeMeta, nextVfs: VfsNode, handle?: HostDirectoryHandle) => {
      const mountedBaseline = collectVfsFileMap(nextVfs, [volume.mountPath]);
      for (const [absPath, meta] of mountedBaseline.entries()) {
        baselineVfsMapRef.current.set(absPath, meta);
        if (handle) {
          lastSyncedHostMapRef.current.set(absPath, meta);
        }
      }
      if (handle) {
        dirHandlesRef.current.set(volume.mountPath, handle);
      } else {
        dirHandlesRef.current.delete(volume.mountPath);
      }
      setMountedVolumes((prev) => [
        ...prev.filter((item) => item.mountPath !== volume.mountPath),
        volume
      ]);
      onUpdateVfs(nextVfs);
      refreshModifiedOutputs(nextVfs, homeDir);
      const safeName = volume.folderName.includes(' ')
        ? `"${volume.folderName}"`
        : volume.folderName;
      appendLines([
        {
          type: 'emerald',
          text: `[HOST MOUNT] Mounted '${volume.folderName}' -> ${volume.mountPath} (${volume.fileCount} file${volume.fileCount === 1 ? '' : 's'}, ${(volume.totalBytes / 1024).toFixed(1)} KB, ${volume.hasWriteHandle ? 'readwrite host bridge' : 'sandbox copy'})`
        },
        {
          type: 'accent',
          text: `Quick jump: cd ~/${safeName} && ls -la`
        }
      ]);
      setLastTrace({
        command: `mount ${volume.folderName} ~/${safeName}`,
        tier: 'Host-to-VM Mount Bridge',
        subsystem: 'File System',
        stages: [7, 8, 11, 12],
        summary: `Host FS -> Stage 11 (NexFS mount '${volume.mountPath}', ${volume.fileCount} files)`
      });
    },
    [appendLines, homeDir, onUpdateVfs, refreshModifiedOutputs]
  );

  const handleMountFolderClick = async () => {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<HostDirectoryHandle>;
      }
    ).showDirectoryPicker;

    if (picker) {
      try {
        const handle = await picker({ mode: 'readwrite' });
        const { nextVfs, volumeMeta } = await mountFromDirectoryHandle(
          handle,
          vfs,
          homeDir,
          userName
        );
        registerMountedVolume(volumeMeta, nextVfs, handle);
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          return;
        }
        // Fallback inside sandboxed iframes or unsupported contexts
      }
    }

    dirInputRef.current?.click();
  };

  const handleDirectoryInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const result = await mountFromWebkitDirectoryFiles(
        Array.from(files),
        vfs,
        homeDir,
        userName
      );
      if (result) {
        registerMountedVolume(result.volumeMeta, result.nextVfs);
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const { nextVfs, importedNames } = await importFilesIntoVfsDir(
        Array.from(files),
        cwd,
        vfs,
        userName
      );
      const importedPaths = importedNames.map((name) =>
        cwd === '/' ? `/${name}` : `${cwd}/${name}`
      );
      const importedBaseline = collectVfsFileMap(nextVfs, importedPaths);
      for (const [absPath, meta] of importedBaseline.entries()) {
        baselineVfsMapRef.current.set(absPath, meta);
      }
      onUpdateVfs(nextVfs);
      refreshModifiedOutputs(nextVfs, homeDir);
      appendLines([
        {
          type: 'emerald',
          text: `[HOST IMPORT] Copied ${importedNames.length} file${importedNames.length === 1 ? '' : 's'} into ${cwd}: ${importedNames.join(', ')}`
        }
      ]);
      setLastTrace({
        command: `import -> ${cwd}`,
        tier: 'Host-to-VM Import',
        subsystem: 'File System',
        stages: [7, 8, 11, 12],
        summary: `Host Files -> Stage 11 (NexFS write to '${cwd}', ${importedNames.length} files)`
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleTerminalDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (!e.dataTransfer) return;

    const { nextVfs, mountedVolumes: droppedVolumes, importedFiles } =
      await processDroppedDataTransfer(e.dataTransfer, cwd, vfs, homeDir, userName);

    if (droppedVolumes.length === 0 && importedFiles.length === 0) return;

    for (const vol of droppedVolumes) {
      const mountedBaseline = collectVfsFileMap(nextVfs, [vol.mountPath]);
      for (const [absPath, meta] of mountedBaseline.entries()) {
        baselineVfsMapRef.current.set(absPath, meta);
      }
      setMountedVolumes((prev) => [
        ...prev.filter((item) => item.mountPath !== vol.mountPath),
        vol
      ]);
      const safeName = vol.folderName.includes(' ') ? `"${vol.folderName}"` : vol.folderName;
      appendLines([
        {
          type: 'emerald',
          text: `[HOST DROP] Mounted dropped folder '${vol.folderName}' -> ${vol.mountPath} (${vol.fileCount} files). Run: cd ~/${safeName}`
        }
      ]);
    }

    if (importedFiles.length > 0) {
      const importedPaths = importedFiles.map((name) =>
        cwd === '/' ? `/${name}` : `${cwd}/${name}`
      );
      const fileBaseline = collectVfsFileMap(nextVfs, importedPaths);
      for (const [absPath, meta] of fileBaseline.entries()) {
        baselineVfsMapRef.current.set(absPath, meta);
      }
      appendLines([
        {
          type: 'emerald',
          text: `[HOST DROP] Imported ${importedFiles.length} file${importedFiles.length === 1 ? '' : 's'} into ${cwd}: ${importedFiles.join(', ')}`
        }
      ]);
    }

    onUpdateVfs(nextVfs);
    refreshModifiedOutputs(nextVfs, homeDir);
    inputRef.current?.focus({ preventScroll: true });
  };

  const handleUnmountVolume = (mountPath: string) => {
    const updated = cloneVfs(vfs);
    const { parent, name } = getParentAndName(updated, mountPath);
    if (parent?.type === 'dir' && parent.children) {
      delete parent.children[name];
    }
    for (const key of Array.from(baselineVfsMapRef.current.keys())) {
      if (key === mountPath || key.startsWith(`${mountPath}/`)) {
        baselineVfsMapRef.current.delete(key);
      }
    }
    for (const key of Array.from(lastSyncedHostMapRef.current.keys())) {
      if (key === mountPath || key.startsWith(`${mountPath}/`)) {
        lastSyncedHostMapRef.current.delete(key);
      }
    }
    dirHandlesRef.current.delete(mountPath);
    setMountedVolumes((prev) => prev.filter((v) => v.mountPath !== mountPath));
    if (cwd === mountPath || cwd.startsWith(`${mountPath}/`)) {
      setCwd(homeDir);
    }
    onUpdateVfs(updated);
    refreshModifiedOutputs(updated, homeDir);
    appendLines([
      {
        type: 'accent',
        text: `[HOST UNMOUNT] Unmounted ${mountPath} from NexFS.`
      }
    ]);
  };

  const handleExportOutputs = async () => {
    const latest = diffModifiedOutputs(
      baselineVfsMapRef.current,
      collectVfsFileMap(vfs, [homeDir, '/tmp']),
      homeDir
    );
    setModifiedOutputs(latest);
    if (latest.length === 0) {
      appendLines([
        {
          type: 'accent',
          text: '[EXPORT] No generated or modified files yet. Run python3, fio, bash, gcc, or edit a file in nano/vim first.'
        }
      ]);
      return;
    }

    let diskSyncCount = 0;
    for (const item of latest) {
      for (const [mountPath, dirHandle] of dirHandlesRef.current.entries()) {
        if (item.absPath.startsWith(`${mountPath}/`)) {
          const relInsideMount = item.absPath.slice(mountPath.length + 1);
          const wrote = await writeFileToDirectoryHandle(
            dirHandle,
            relInsideMount.split('/').filter(Boolean),
            item.content
          );
          if (wrote) diskSyncCount++;
          break;
        }
      }
    }

    if (latest.length === 1) {
      const single = latest[0];
      triggerBrowserDownload(
        new Blob([single.content], { type: 'text/plain;charset=utf-8' }),
        single.name
      );
      appendLines([
        {
          type: 'emerald',
          text: `[EXPORT] Downloaded '${single.name}' (${single.size} bytes)${
            diskSyncCount > 0 ? ' and synced back to host directory handle.' : '.'
          }`
        }
      ]);
      return;
    }

    const zipBlob = createZipBlob(
      latest.map((item) => ({
        path: item.relPath,
        content: item.content
      }))
    );
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    triggerBrowserDownload(zipBlob, `nexos-outputs-${stamp}.zip`);
    appendLines([
      {
        type: 'emerald',
        text: `[EXPORT] Bundled ${latest.length} generated/modified files into nexos-outputs-${stamp}.zip${
          diskSyncCount > 0 ? ` (${diskSyncCount} synced to host directory)` : ''
        }.`
      }
    ]);
  };

  const handleResetVmState = () => {
    clearBootTimers();
    cancelledRef.current = true;
    clearPythonReplSession(REPL_SESSION_ID);
    setIsStreamingBoot(false);
    setIsExecutingChain(false);
    setReplMode(false);
    setReplBuffer('');
    setMountedVolumes([]);
    setModifiedOutputs([]);
    dirHandlesRef.current.clear();
    lastSyncedHostMapRef.current.clear();
    setCwd(DEFAULT_HOME);
    setEnv(INITIAL_ENV);
    setInstalledPackages(BASE_INSTALLED_PACKAGES);
    setAptUpdatedAt(null);
    setHistory([]);
    setHistoryIndex(-1);
    onResetVmState?.();
    setLines([
      ...INITIAL_LINES,
      {
        id: nextIdRef.current++,
        type: 'emerald',
        text: '[VM RESET] Persistent localStorage cleared · Factory Ubuntu 24.04.1 / NexFS restored.'
      }
    ]);
    setLastTrace({
      command: 'init',
      tier: 'Tier 1 · POSIX Built-in',
      subsystem: 'Kernel/HAL',
      stages: [6, 7],
      summary: 'Stage 6 (Start Shell) -> Stage 7 (NexOS>_ active TTY)'
    });
  };

  return (
    <section
      id="live-terminal"
      className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8]"
    >
      {/* Hidden Folder & File Pickers for Host-to-VM Mount Bridge */}
      <input
        ref={dirInputRef}
        type="file"
        multiple
        onChange={handleDirectoryInputChange}
        className="hidden"
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Matrix Emerald to Deep Cyan-Slate Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-16 left-1/2 h-[520px] w-[960px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 40% 50%, rgba(16,185,129,0.10) 0%, rgba(6,182,212,0.08) 55%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        <ScrollReveal>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400 eink:text-[#4E4E4A]">
                Stage 7 &amp; Stage 8 Persistent Ubuntu Guest · /dev/tty0
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-3xl eink:text-[#141413]">
                NexOS&gt;_ Live Web Terminal
              </h2>
              <p className="mt-2.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                Mount local project folders or files directly into NexFS and run{' '}
                <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">apt</code>,{' '}
                <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">python3</code>,{' '}
                <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">fio</code> benchmarks,{' '}
                <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">bash</code> scripts, chains, and output export.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start lg:self-end">
              {/* Execution Mode Segmented Toggle */}
              <div
                className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0A0F1A] p-0.5 eink:border-[#141413] eink:bg-[#E1E1DC]"
                role="group"
                aria-label="Execution Mode"
              >
                <button
                  type="button"
                  onClick={() => {
                    setExecMode('sandbox');
                    setShowBridgeDrawer(false);
                  }}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    execMode === 'sandbox'
                      ? 'bg-cyan-500/20 text-cyan-200 eink:bg-[#141413] eink:text-[#F6F6F2]'
                      : 'text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  VirtualBox Sandbox (Browser)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExecMode('bridge');
                    setShowBridgeDrawer(true);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    execMode === 'bridge'
                      ? 'bg-emerald-500/20 text-emerald-200 eink:bg-[#141413] eink:text-[#F6F6F2]'
                      : 'text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  <Plug className="h-3 w-3" />
                  <span>Native Ubuntu Bridge</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleMountFolderClick()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-2 text-xs font-medium text-cyan-200 transition-colors hover:border-cyan-400/70 hover:bg-cyan-500/20 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Mount Folder</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/90 bg-[#111827] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>Import Files</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportOutputs()}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  modifiedOutputs.length > 0
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:border-emerald-400/70 hover:bg-emerald-500/25 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                    : 'border-slate-800 bg-[#111827] text-slate-400 hover:border-slate-700 hover:text-slate-200 eink:border-[rgba(20,20,19,0.25)] eink:bg-[#F6F6F2] eink:text-[#4E4E4A]'
                }`}
              >
                <Download className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  {modifiedOutputs.length > 0
                    ? `Export Outputs (${modifiedOutputs.length})`
                    : 'Export Outputs'}
                </span>
              </button>
              <button
                type="button"
                onClick={handleResetVmState}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111827] px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset VM</span>
              </button>
            </div>
          </div>

          {/* Native Ubuntu Hardware Bridge Connection Drawer */}
          {(execMode === 'bridge' || showBridgeDrawer) && (
            <div className="mt-5 rounded-xl border border-emerald-500/30 bg-[#08101C]/90 p-4 backdrop-blur-md eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:backdrop-blur-none">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-xs font-semibold text-emerald-300 eink:text-[#141413]">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        bridgeStatus === 'connected'
                          ? 'bg-emerald-400 eink:bg-[#141413]'
                          : bridgeStatus === 'connecting'
                            ? 'bg-amber-400 eink:bg-[#4E4E4A]'
                            : bridgeStatus === 'error'
                              ? 'bg-rose-400 eink:bg-[#141413]'
                              : 'bg-slate-500 eink:bg-[#8C8C87]'
                      }`}
                    />
                    <span>Optional Native Ubuntu / VirtualBox Hardware Bridge</span>
                    <span className="text-slate-500 eink:text-[#4E4E4A]">·</span>
                    <span className="text-slate-300 eink:text-[#4E4E4A]">
                      {bridgeStatus === 'connected'
                        ? `Connected (${bridgeDetail})`
                        : bridgeStatus === 'connecting'
                          ? 'Connecting to local daemon...'
                          : bridgeDetail || 'Disconnected'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 eink:text-[#4E4E4A]">
                    Run this zero-dependency Python 3 server inside Ubuntu, WSL2, or your local VirtualBox guest to route shell commands to your native kernel and sync output files back to the Submission Panel.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={bridgeUrl}
                    onChange={(e) => setBridgeUrl(e.target.value)}
                    aria-label="WebSocket bridge URL"
                    className="w-48 rounded-lg border border-slate-700 bg-[#050811] px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-emerald-400 focus:outline-none eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413]"
                  />
                  {bridgeStatus === 'connected' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const vfsMap = collectVfsFileMap(vfs, [homeDir]);
                          const filesPayload: Record<string, string> = {};
                          for (const [absPath, meta] of vfsMap.entries()) {
                            const rel = absPath.startsWith(`${homeDir}/`)
                              ? absPath.slice(homeDir.length + 1)
                              : meta.name;
                            filesPayload[rel] = meta.content;
                          }
                          bridgeClientRef.current?.syncFiles(filesPayload);
                          appendLines([
                            {
                              type: 'emerald',
                              text: `[NATIVE BRIDGE] Pushed ${Object.keys(filesPayload).length} workspace file(s) to host directory ${bridgeCwd || bridgeHello?.cwd || '.'}.`
                            }
                          ]);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413]"
                      >
                        <FileUp className="h-3.5 w-3.5" />
                        <span>Push VFS to Host</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => bridgeClientRef.current?.disconnect()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/25 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        <span>Disconnect</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={bridgeStatus === 'connecting'}
                      onClick={() => {
                        void bridgeClientRef.current
                          ?.connect(bridgeUrl.trim() || 'ws://localhost:8765')
                          .then((hello) => {
                            appendLines([
                              {
                                type: 'emerald',
                                text: `[NATIVE BRIDGE] Connected to ${hello.hostname} (${hello.system} ${hello.release}) · cwd=${hello.cwd}`
                              }
                            ]);
                          })
                          .catch(() => {
                            // Error state already surfaced cleanly in drawer status line
                          });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]"
                    >
                      <Plug className="h-3.5 w-3.5" />
                      <span>{bridgeStatus === 'connecting' ? 'Connecting...' : 'Connect ws://localhost:8765'}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-3 flex flex-col gap-2 rounded-lg border border-slate-800 bg-[#050811] p-3 sm:flex-row sm:items-center sm:justify-between eink:border-[rgba(20,20,19,0.28)] eink:bg-[#ECECE8]">
                <code className="truncate font-mono text-[11px] text-cyan-300 eink:text-[#141413]">
                  python3 - &lt;&lt;&apos;PY&apos; ... # RFC 6455 Ubuntu WebSocket Bridge (port 8765)
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(PYTHON_WS_BRIDGE_COMMAND);
                    setCopiedBridgeCmd(true);
                    window.setTimeout(() => setCopiedBridgeCmd(false), 1800);
                  }}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#111827] px-2.5 py-1 font-mono text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413]"
                >
                  {copiedBridgeCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedBridgeCmd ? 'Copied Python Bridge' : 'Copy Python Bridge Command'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Clickable Quick-Command Chips / Buttons */}
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-medium text-slate-400 eink:text-[#4E4E4A]">Quick commands:</span>
            {QUICK_COMMANDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => void executeCommand(cmd, true)}
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 ${
                  cmd === 'panic --test'
                    ? 'border-red-500/35 bg-red-950/35 text-red-300 hover:border-red-400/70 hover:bg-red-950/60 hover:text-red-200 focus-visible:outline-red-400 eink:border-[#141413] eink:bg-[#141413] eink:font-semibold eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28] eink:hover:text-[#F6F6F2] eink:focus-visible:outline-[#141413]'
                    : 'border-slate-800 bg-[#111827] text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300 focus-visible:outline-cyan-400 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC] eink:hover:text-[#141413] eink:focus-visible:outline-[#141413]'
                }`}
              >
                {cmd}
              </button>
            ))}
          </div>
        </ScrollReveal>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
          {/* Realistic Linux/NexOS Terminal Window with Drag-and-Drop Host Bridge */}
          <ScrollReveal delay={75} className="lg:col-span-8 flex flex-col">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isDragOver) setIsDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setIsDragOver(false);
              }}
              onDrop={(e) => void handleTerminalDrop(e)}
              className={`relative flex flex-1 flex-col overflow-hidden rounded-xl border bg-[#070B13]/95 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_24px_60px_rgba(0,0,0,0.45)] backdrop-blur-md transition-colors eink:border-[1.5px] eink:bg-[#181817] eink:shadow-[3px_3px_0px_#141413] eink:backdrop-blur-none ${
                isDragOver
                  ? 'border-cyan-400 ring-2 ring-cyan-400/35 eink:border-[#141413]'
                  : 'border-white/[0.08] eink:border-[#141413]'
              }`}
              onClick={() => inputRef.current?.focus()}
            >
              {/* Drag-and-Drop Overlay */}
              {isDragOver && (
                <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-cyan-400/80 bg-[#05070E]/90 backdrop-blur-sm eink:border-[#ECECE8] eink:bg-[#181817]/95">
                  <FolderPlus className="w-8 h-8 text-cyan-300 eink:text-[#ECECE8]" />
                  <p className="font-mono text-sm font-semibold text-cyan-200 eink:text-[#ECECE8]">
                    Drop folder or files to mount into NexFS
                  </p>
                  <p className="font-mono text-xs text-slate-400 eink:text-[#D4D4CE]">
                    Folders mount at ~/FolderName · Files copy into {cwd}
                  </p>
                </div>
              )}

              {/* Window Titlebar with Window Controls */}
              <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0D1321] px-4 py-2.5 eink:border-[rgba(20,20,19,0.25)] eink:bg-[#E1E1DC]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
                    <span className="h-3 w-3 rounded-full bg-rose-500/80 eink:bg-[#141413]" />
                    <span className="h-3 w-3 rounded-full bg-amber-400/80 eink:bg-[#4E4E4A]" />
                    <span className="h-3 w-3 rounded-full bg-emerald-500/80 eink:bg-[#8C8C87]" />
                  </div>
                  <div className="flex items-center gap-2 font-mono text-xs text-slate-300 truncate eink:font-semibold eink:text-[#141413]">
                    <TerminalIcon className="w-3.5 h-3.5 text-cyan-400 shrink-0 eink:text-[#141413]" />
                    <span className="truncate">
                      {userName}@{hostName}: {promptPath} — {replMode ? 'python3 REPL' : '/bin/nexsh'}
                    </span>
                  </div>
                </div>
                <span className="font-mono text-[11px] text-slate-400 shrink-0 eink:text-[#4E4E4A]">
                  {isStreamingBoot
                    ? 'Streaming Boot...'
                    : isExecutingChain
                      ? 'Executing...'
                      : replMode
                        ? 'Python REPL · exit()'
                        : 'Ctrl+L Clear · Tab Complete'}
                </span>
              </div>

              {/* Compact Mounted Volumes Header Bar */}
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-[#090F1B] px-4 py-2 text-[11px] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#D8D8D2]"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1.5 font-mono font-semibold uppercase tracking-[0.12em] text-slate-400 shrink-0 eink:text-[#141413]">
                    <HardDrive className="w-3 h-3 text-cyan-400 eink:text-[#141413]" />
                    <span>Mounted Volumes</span>
                  </span>

                  {mountedVolumes.length === 0 ? (
                    <span className="font-mono text-slate-500 truncate eink:text-[#4E4E4A]">
                      Drop folders or click Mount Folder to mount local files into ~/&lt;folder&gt;
                    </span>
                  ) : (
                    mountedVolumes.map((vol) => {
                      const jumpTarget = vol.folderName.includes(' ')
                        ? `~/"${vol.folderName}"`
                        : `~/${vol.folderName}`;
                      const isActiveMount =
                        cwd === vol.mountPath || cwd.startsWith(`${vol.mountPath}/`);
                      return (
                        <div
                          key={vol.mountPath}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono transition-colors ${
                            isActiveMount
                              ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                              : 'border-slate-700/80 bg-[#111827] text-slate-300 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => void executeCommand(`cd ${jumpTarget}`, false)}
                            title={`Jump to ${vol.mountPath}`}
                            className="inline-flex items-center gap-1.5 cursor-pointer hover:underline"
                          >
                            <span>~/{vol.folderName}</span>
                            <span className="text-[10px] opacity-80 tabular-nums">
                              ({vol.fileCount}f · {vol.hasWriteHandle ? 'RW' : 'RO'})
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUnmountVolume(vol.mountPath)}
                            aria-label={`Unmount ${vol.folderName}`}
                            className="ml-0.5 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {modifiedOutputs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleExportOutputs()}
                    className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-emerald-300 hover:text-emerald-200 whitespace-nowrap shrink-0 cursor-pointer tabular-nums eink:font-semibold eink:text-[#141413] eink:underline"
                  >
                    <Download className="w-3 h-3" />
                    <span>{modifiedOutputs.length} output{modifiedOutputs.length === 1 ? '' : 's'} ready</span>
                  </button>
                )}
              </div>

              {/* Auto-scrolling Terminal Viewport */}
              <div
                ref={scrollBoxRef}
                className="h-[400px] overflow-y-auto p-4 font-mono text-xs leading-6 sm:p-5 sm:text-[13px]"
              >
                {lines.map((line) => {
                  if (line.type === 'command') {
                    return (
                      <div key={line.id} className="mt-1.5 flex items-start gap-2">
                        <span className="select-none font-semibold text-emerald-400 shrink-0 eink:text-[#ECECE8]">
                          {line.prompt ?? bashPrompt}
                        </span>
                        <span className="text-slate-100 break-all eink:text-[#ECECE8]">{line.text}</span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={line.id}
                      className={`whitespace-pre-wrap break-words ${
                        line.type === 'accent'
                          ? 'text-cyan-300 eink:font-semibold eink:text-[#ECECE8]'
                          : line.type === 'emerald'
                            ? 'text-emerald-300 eink:text-[#ECECE8]'
                            : line.type === 'error'
                              ? 'text-rose-400 eink:font-semibold eink:underline eink:text-[#ECECE8]'
                              : 'text-slate-300 eink:text-[#D4D4CE]'
                      }`}
                    >
                      {line.text}
                    </div>
                  );
                })}

                {/* Interactive Input Prompt */}
                <form onSubmit={handleSubmit} className="mt-2 flex items-center gap-2">
                  <label
                    htmlFor="nexos-shell-input"
                    className="select-none font-semibold text-emerald-400 shrink-0 eink:text-[#ECECE8]"
                  >
                    {currentPrompt}
                  </label>
                  <input
                    id="nexos-shell-input"
                    ref={inputRef}
                    type="text"
                    value={input}
                    onChange={(e) => {
                      if (!isExecutingChain) setInput(e.target.value);
                    }}
                    onKeyDown={handleKeyDown}
                    readOnly={isExecutingChain}
                    aria-busy={isExecutingChain}
                    placeholder={
                      isExecutingChain
                        ? 'Running process (press Ctrl+C to interrupt)...'
                        : replMode
                          ? 'Python 3.12.3 REPL (type exit() to return to bash)...'
                          : 'type bash command, sudo apt install ..., python3, fio, ||, &&, |, >...'
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className={`w-full bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none sm:text-[13px] eink:text-[#ECECE8] eink:placeholder:text-[#8C8C87] ${
                      isExecutingChain ? 'opacity-60' : ''
                    }`}
                  />
                </form>
              </div>
            </div>
          </ScrollReveal>

          {/* Syscall Routing Trace Panel */}
          <ScrollReveal delay={150} className="lg:col-span-4 flex flex-col">
            <aside className="flex flex-1 flex-col justify-between rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
              <div className="space-y-4">
                <div>
                  <div className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-cyan-400 eink:text-[#4E4E4A]">Live Kernel Routing</div>
                  <h3 className="mt-1 font-display text-lg font-semibold text-slate-50 eink:text-[#141413]">
                    Command-to-Subsystem Trace
                  </h3>
                  <p className="mt-1 text-xs leading-[1.65] text-slate-400 eink:text-[#4E4E4A]">
                    Every Tier 1 built-in, apt binary, Python script, and fio benchmark routes through NexOS subsystems and illuminates active stages above.
                  </p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-[#090D16] p-3.5 space-y-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  <div>
                    <div className="text-[11px] text-slate-400 eink:text-[#4E4E4A]">Last Executed Input</div>
                    <div className="mt-1 font-mono text-xs font-semibold text-emerald-300 break-all eink:text-[#141413]">
                      {bashPrompt} {lastTrace.command}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-[11px] eink:border-[rgba(20,20,19,0.18)]">
                    <span className="text-slate-400 eink:text-[#4E4E4A]">Engine · Subsystem</span>
                    <span className="font-mono text-cyan-300 text-right eink:font-semibold eink:text-[#141413]">
                      {lastTrace.tier} · {lastTrace.subsystem}
                    </span>
                  </div>

                  <div className="border-t border-slate-800/80 pt-2 eink:border-[rgba(20,20,19,0.18)]">
                    <div className="text-[11px] text-slate-400 eink:text-[#4E4E4A]">Traversed Pipeline</div>
                    <div className="mt-1 font-mono text-xs leading-relaxed text-slate-200 eink:text-[#141413]">
                      {lastTrace.summary}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-300 eink:text-[#141413]">Highlighted Workflow Stages</div>
                  <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800/90 bg-[#090D16]/70 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                    {lastTrace.stages.slice(0, 6).map((stageId) => {
                      const stage = WORKFLOW_STAGES.find((s) => s.id === stageId);
                      if (!stage) return null;
                      return (
                        <div
                          key={stage.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <span className="font-mono text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                            Stage {String(stage.id).padStart(2, '0')}
                          </span>
                          <span className="truncate text-slate-200 eink:text-[#4E4E4A]">{stage.title}</span>
                        </div>
                      );
                    })}
                    {lastTrace.stages.length > 6 && (
                      <div className="px-3 py-1.5 font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                        + {lastTrace.stages.length - 6} additional stages in trace
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onHighlightPath(lastTrace.stages, true)}
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
              >
                <span>Inspect Route in Workflow Diagram</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </aside>
          </ScrollReveal>
        </div>

        {/* Dedicated Hardware Disk I/O Benchmark & Submission Interface */}
        <DiskIoSubmissionPanel
          vfs={vfs}
          homeDir={homeDir}
          onRunQuickBenchmark={(cmd) => void executeCommand(cmd, true)}
        />
      </div>

      <TerminalCodeEditorModal
        config={editorConfig}
        onSave={(absPath, nextContent) => {
          const updated = cloneVfs(vfs);
          const { parent, name } = getParentAndName(updated, absPath);
          if (parent && parent.type === 'dir' && parent.children) {
            const existing = parent.children[name];
            parent.children[name] = {
              name,
              type: 'file',
              perms: existing?.perms ?? '-rw-r--r--',
              owner: existing?.owner ?? (env.USER || 'nexos'),
              group: existing?.group ?? 'nexfs',
              size: nextContent.length,
              mtime: 'Dec 06 10:40',
              content: nextContent
            };
            onUpdateVfs(updated);
            refreshModifiedOutputs(updated);
          }
        }}
        onSaveAndExit={(absPath, filename, nextContent) => {
          const updated = cloneVfs(vfs);
          const { parent, name } = getParentAndName(updated, absPath);
          if (parent && parent.type === 'dir' && parent.children) {
            const existing = parent.children[name];
            parent.children[name] = {
              name,
              type: 'file',
              perms: existing?.perms ?? '-rw-r--r--',
              owner: existing?.owner ?? (env.USER || 'nexos'),
              group: existing?.group ?? 'nexfs',
              size: nextContent.length,
              mtime: 'Dec 06 10:40',
              content: nextContent
            };
            onUpdateVfs(updated);
            refreshModifiedOutputs(updated);
          }
          const editorName = editorConfig?.editor ?? 'nano';
          setLines((prev) => [
            ...prev,
            {
              id: nextIdRef.current++,
              type: 'emerald',
              text: `[${editorName}] Saved '${filename}' (${nextContent.length} bytes) to NexFS (${absPath})`
            }
          ]);
          setLastTrace({
            command: `${editorName} ${filename}`,
            tier: 'Tier 1 · Virtual Editor',
            subsystem: 'File System',
            stages: [7, 8, 11, 12, 13],
            summary: `Stage 8 -> Stage 11 (VFS write '${filename}', ${nextContent.length} B) -> Stage 12`
          });
          setEditorConfig(null);
          window.setTimeout(() => inputRef.current?.focus(), 40);
        }}
        onCancel={() => {
          setEditorConfig(null);
          window.setTimeout(() => inputRef.current?.focus(), 40);
        }}
      />
    </section>
  );
}
