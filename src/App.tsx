/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { DocsModal } from './components/DocsModal';
import { HeroSection } from './components/HeroSection';
import { KernelLabs } from './components/KernelLabs';
import { KernelPanicInfo, KernelPanicOverlay } from './components/KernelPanicOverlay';
import { LiveTerminal } from './components/LiveTerminal';
import { LiveX86Vm } from './components/LiveX86Vm';
import { Navbar } from './components/Navbar';
import { SubsystemMonitor } from './components/SubsystemMonitor';
import { SystemModules } from './components/SystemModules';
import { WorkflowDiagram } from './components/WorkflowDiagram';
import { ThemeProvider } from './context/ThemeContext';
import {
  createInitialVfs,
  INITIAL_PROCESSES,
  NEXOS_VM_STORAGE_KEY,
  ProcessRow,
  sanitizeVfsForLocalStorage,
  VfsNode
} from './types/osState';

const SPAWNABLE_TEMPLATES = [
  { cmd: '/usr/bin/nex_worker', memMiB: 420, baseCpu: 11.4 },
  { cmd: '/usr/bin/wasm_vm', memMiB: 640, baseCpu: 16.2 },
  { cmd: '/usr/bin/comp_render', memMiB: 512, baseCpu: 14.0 },
  { cmd: '/usr/bin/pkg_indexer', memMiB: 320, baseCpu: 8.6 },
  { cmd: '/usr/bin/vmm_bench', memMiB: 768, baseCpu: 19.5 }
];

function AppContent() {
  const [selectedStageId, setSelectedStageId] = useState<number>(1);
  const [simulationTrigger, setSimulationTrigger] = useState<number>(0);
  const [docsOpen, setDocsOpen] = useState<boolean>(false);
  const [highlightedPathStages, setHighlightedPathStages] = useState<number[] | null>(null);
  const [externalCommand, setExternalCommand] = useState<{ cmd: string; seq: number } | null>(null);
  const [terminalFocusTrigger, setTerminalFocusTrigger] = useState<number>(0);
  const [rebootTrigger, setRebootTrigger] = useState<number>(0);
  const [kernelPanic, setKernelPanic] = useState<KernelPanicInfo | null>(null);

  // Shared live OS states across LiveTerminal and SubsystemMonitor (persisted in localStorage)
  const [vfs, setVfs] = useState<VfsNode>(() => {
    try {
      const raw = window.localStorage.getItem(NEXOS_VM_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { vfs?: VfsNode };
        if (parsed?.vfs && parsed.vfs.type === 'dir' && parsed.vfs.children?.home?.children?.nexos) {
          return parsed.vfs;
        }
      }
    } catch {
      // Ignore malformed localStorage state
    }
    return createInitialVfs();
  });
  const [processes, setProcesses] = useState<ProcessRow[]>(INITIAL_PROCESSES);
  const [nextPid, setNextPid] = useState<number>(52);
  const [spawnCounter, setSpawnCounter] = useState<number>(0);
  const highlightClearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(NEXOS_VM_STORAGE_KEY);
      const prev = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const safeVfs = sanitizeVfsForLocalStorage(vfs);
      window.localStorage.setItem(NEXOS_VM_STORAGE_KEY, JSON.stringify({ ...prev, vfs: safeVfs }));
    } catch {
      // Ignore storage quota or serialization errors
    }
  }, [vfs]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleLaunchBoot = useCallback(() => {
    setHighlightedPathStages(null);
    setSimulationTrigger((n) => n + 1);
    scrollToSection('architecture');
  }, []);

  const handleOpenShell = useCallback(() => {
    setTerminalFocusTrigger((n) => n + 1);
    scrollToSection('live-terminal');
  }, []);

  const handleSelectStage = useCallback((id: number) => {
    setSelectedStageId(id);
  }, []);

  const handleHighlightPath = useCallback((stages: number[], shouldScroll = false) => {
    if (highlightClearTimerRef.current) {
      window.clearTimeout(highlightClearTimerRef.current);
    }
    setHighlightedPathStages(stages);
    if (stages.length > 0) {
      setSelectedStageId(stages[stages.length - 1]);
    }
    if (shouldScroll) {
      scrollToSection('architecture');
    } else {
      // Briefly illuminate executed pipeline nodes when running terminal commands
      highlightClearTimerRef.current = window.setTimeout(() => {
        setHighlightedPathStages(null);
      }, 3600);
    }
  }, []);

  const handleRunCommandInShell = useCallback((cmd: string) => {
    setExternalCommand((prev) => ({ cmd, seq: (prev?.seq ?? 0) + 1 }));
    setTerminalFocusTrigger((n) => n + 1);
    scrollToSection('live-terminal');
  }, []);

  const handleInspectStageFromModule = useCallback((stageId: number) => {
    if (highlightClearTimerRef.current) {
      window.clearTimeout(highlightClearTimerRef.current);
    }
    setHighlightedPathStages([8, stageId, 12, 13]);
    setSelectedStageId(stageId);
    scrollToSection('architecture');
  }, []);

  const handleSpawnProcess = useCallback(() => {
    setProcesses((prev) => {
      if (prev.length >= 11) return prev;
      const template = SPAWNABLE_TEMPLATES[spawnCounter % SPAWNABLE_TEMPLATES.length];
      return [
        ...prev,
        {
          pid: nextPid,
          ppid: 1,
          cmd: template.cmd,
          ring: 3,
          state: 'RUNNING',
          cpuPct: template.baseCpu,
          memMiB: template.memMiB
        }
      ];
    });
    setNextPid((p) => p + Math.floor(Math.random() * 5) + 2);
    setSpawnCounter((c) => c + 1);
  }, [nextPid, spawnCounter]);

  const handleKillProcess = useCallback((pid: number) => {
    setProcesses((prev) => prev.filter((p) => p.pid !== pid || p.protected));
  }, []);

  const handleTriggerPanic = useCallback((panic: KernelPanicInfo) => {
    setKernelPanic(panic);
  }, []);

  const handleResetVmState = useCallback(() => {
    try {
      window.localStorage.removeItem(NEXOS_VM_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setVfs(createInitialVfs());
    setProcesses(INITIAL_PROCESSES);
    setNextPid(52);
    setSpawnCounter(0);
  }, []);

  const handleHardReboot = useCallback(() => {
    setKernelPanic(null);
    try {
      window.localStorage.removeItem(NEXOS_VM_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setVfs(createInitialVfs());
    setProcesses(INITIAL_PROCESSES);
    setNextPid(52);
    setSpawnCounter(0);
    setRebootTrigger((n) => n + 1);
    setHighlightedPathStages(null);
    setSelectedStageId(1);

    window.requestAnimationFrame(() => {
      scrollToSection('architecture');
      setSimulationTrigger((n) => n + 1);
    });
  }, []);

  const handleScrollTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-[#05070E] text-slate-100 transition-colors duration-200 eink:bg-[#ECECE8] eink:text-[#141413]">
      <Navbar onOpenDocs={() => setDocsOpen(true)} />

      <main>
        <HeroSection
          onLaunchBoot={handleLaunchBoot}
          onOpenShell={handleOpenShell}
        />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <WorkflowDiagram
          selectedStageId={selectedStageId}
          onSelectStage={handleSelectStage}
          simulationTrigger={simulationTrigger}
          highlightedPathStages={highlightedPathStages}
          onRunCommandInShell={handleRunCommandInShell}
        />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <KernelLabs />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <LiveX86Vm />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <LiveTerminal
          vfs={vfs}
          onUpdateVfs={setVfs}
          processes={processes}
          onUpdateProcesses={setProcesses}
          externalCommand={externalCommand}
          focusTrigger={terminalFocusTrigger}
          rebootTrigger={rebootTrigger}
          onHighlightPath={handleHighlightPath}
          onTriggerPanic={handleTriggerPanic}
          onResetVmState={handleResetVmState}
        />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <SubsystemMonitor
          vfs={vfs}
          processes={processes}
          onSpawnProcess={handleSpawnProcess}
          onKillProcess={handleKillProcess}
          onInspectStage={handleInspectStageFromModule}
        />

        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
        />

        <SystemModules onInspectStage={handleInspectStageFromModule} />
      </main>

      <div
        aria-hidden="true"
        className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent eink:bg-none eink:bg-[rgba(20,20,19,0.22)]"
      />

      <footer className="bg-[#05070E] py-10 transition-colors duration-200 eink:bg-[#ECECE8]">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-6 px-5 sm:px-8 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-500/40 bg-gradient-to-b from-cyan-500/20 to-white/[0.02] font-mono text-xs font-bold text-cyan-300 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)] eink:border-[#141413] eink:bg-none eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[2px_2px_0px_#141413]">
                N
              </span>
              <span className="font-display text-base font-bold tracking-tight text-slate-100 eink:text-[#141413]">
                Nex<span className="text-cyan-400 eink:text-[#141413]">OS</span>
              </span>
            </div>
            <span className="hidden h-3.5 w-px bg-white/[0.12] sm:inline-block eink:bg-[rgba(20,20,19,0.25)]" aria-hidden="true" />
            <span className="font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
              x86_64 • RISC-V • ELF64 • POSIX
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400 eink:text-[#4E4E4A]">
            <a href="#architecture" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              Architecture
            </a>
            <a href="#kernel-labs" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              Kernel Labs
            </a>
            <a href="#live-x86-vm" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              Live x86 VM
            </a>
            <a href="#live-terminal" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              Live Terminal
            </a>
            <a href="#subsystem-monitor" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              Monitor
            </a>
            <a href="#system-modules" className="hover:text-cyan-300 transition-colors whitespace-nowrap eink:hover:text-[#141413]">
              System Modules
            </a>
            <button
              type="button"
              onClick={() => setDocsOpen(true)}
              className="hover:text-cyan-300 transition-colors whitespace-nowrap cursor-pointer eink:hover:text-[#141413]"
            >
              Documentation
            </button>
            <button
              type="button"
              onClick={handleScrollTop}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-gradient-to-b from-white/[0.05] to-white/[0.01] px-3 py-1.5 font-mono text-xs font-medium text-cyan-300 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] transition-all duration-150 hover:border-cyan-400/50 hover:text-cyan-200 whitespace-nowrap cursor-pointer eink:border-[1.5px] eink:border-[#141413] eink:bg-none eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[2px_2px_0px_#141413] eink:hover:bg-[#E1E1DC] eink:hover:text-[#141413]"
            >
              Back to Top ↑
            </button>
          </div>
        </div>
      </footer>

      <DocsModal
        open={docsOpen}
        onClose={() => setDocsOpen(false)}
        onTestInTerminal={handleRunCommandInShell}
        onInspectStage={handleInspectStageFromModule}
      />

      <KernelPanicOverlay
        panic={kernelPanic}
        onHardReboot={handleHardReboot}
      />
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}
