import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Folder,
  FolderOpen,
  HardDrive,
  MemoryStick,
  Plus,
  Trash2
} from 'lucide-react';
import { ProcessRow, VfsNode } from '../types/osState';
import { ScrollReveal } from './ScrollReveal';

interface SubsystemMonitorProps {
  vfs: VfsNode;
  processes: ProcessRow[];
  onSpawnProcess: () => void;
  onKillProcess: (pid: number) => void;
  onInspectStage: (stageId: number) => void;
}

const MONITORED_DIRS: { path: string; summary: string }[] = [
  { path: '/boot', summary: 'UEFI stage-2 loader & ELF64 image' },
  { path: '/bin', summary: 'Core Ring 3 userland utilities' },
  { path: '/dev', summary: 'Device nodes & character streams' },
  { path: '/etc', summary: 'Kernel & init runtime config' },
  { path: '/home', summary: 'User workspace & documentation' },
  { path: '/root', summary: 'Root home (~) working directory' }
];

const HAL_DEVICES = [
  { name: 'APIC & SMP', spec: '8 Cores / 16 Threads', status: 'NOMINAL' },
  { name: 'NVMe Gen4 HAL', spec: '16 MSI-X Queues', status: 'NOMINAL' },
  { name: 'MMU / PML4', spec: 'NX · SMEP · SMAP', status: 'NOMINAL' },
  { name: 'HID / TTY0', spec: 'IRQ1 + Framebuffer', status: 'NOMINAL' }
];

const TOTAL_RAM_MIB = 16384;
const KERNEL_SPACE_MIB = 1536;
const PAGE_CACHE_MIB = 1792;

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MiB`;
}

function collectFilesRecursive(
  node: VfsNode,
  prefix = ''
): { relPath: string; size: number }[] {
  if (!node.children) return [];
  const items: { relPath: string; size: number }[] = [];
  for (const child of Object.values(node.children).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.type === 'file') {
      items.push({ relPath: rel, size: child.size });
    } else {
      items.push(...collectFilesRecursive(child, rel));
    }
  }
  return items;
}

export function SubsystemMonitor({
  vfs,
  processes,
  onSpawnProcess,
  onKillProcess,
  onInspectStage
}: SubsystemMonitorProps) {
  const [cpuTick, setCpuTick] = useState<number>(0);
  const [expandedDirs, setExpandedDirs] = useState<string[]>(['/boot', '/home', '/root']);
  const [selectedFile, setSelectedFile] = useState<string>('/root/readme.txt');

  useEffect(() => {
    const interval = window.setInterval(() => {
      setCpuTick((t) => (t + 1) % 1000);
    }, 1500);
    return () => window.clearInterval(interval);
  }, []);

  const totalCpuFromProcs = useMemo(
    () => processes.reduce((sum, p) => sum + p.cpuPct, 0),
    [processes]
  );

  const cpuThreads = useMemo(() => {
    const baseLoad = Math.min(92, Math.max(8, totalCpuFromProcs * 0.9));
    return [0, 1, 2, 3].map((coreIdx) => {
      const wave = Math.sin((cpuTick + coreIdx * 2) * 0.85) * 4.5;
      const offset = (coreIdx % 2 === 0 ? 3 : -2) + (processes.length - 6) * 1.4;
      const pct = Math.min(98, Math.max(4, Math.round(baseLoad * 0.65 + wave + offset)));
      return {
        label: `CPU${coreIdx}`,
        pct
      };
    });
  }, [cpuTick, processes.length, totalCpuFromProcs]);

  const memoryStats = useMemo(() => {
    const userProcMem = processes
      .filter((p) => p.ring === 3)
      .reduce((sum, p) => sum + p.memMiB, 0);
    const kernelProcMem = processes
      .filter((p) => p.ring === 0)
      .reduce((sum, p) => sum + p.memMiB, 0);

    const kernelMiB = KERNEL_SPACE_MIB + kernelProcMem;
    const userMiB = Math.min(TOTAL_RAM_MIB - kernelMiB - PAGE_CACHE_MIB - 512, 1024 + userProcMem);
    const cacheMiB = PAGE_CACHE_MIB;
    const freeMiB = Math.max(0, TOTAL_RAM_MIB - kernelMiB - userMiB - cacheMiB);

    return {
      kernelMiB,
      userMiB,
      cacheMiB,
      freeMiB,
      kernelPct: (kernelMiB / TOTAL_RAM_MIB) * 100,
      userPct: (userMiB / TOTAL_RAM_MIB) * 100,
      cachePct: (cacheMiB / TOTAL_RAM_MIB) * 100,
      freePct: (freeMiB / TOTAL_RAM_MIB) * 100
    };
  }, [processes]);

  const ramBlocks = useMemo(() => {
    const totalBlocks = 32;
    const kBlocks = Math.max(2, Math.round((memoryStats.kernelPct / 100) * totalBlocks));
    const uBlocks = Math.max(2, Math.round((memoryStats.userPct / 100) * totalBlocks));
    const cBlocks = Math.max(2, Math.round((memoryStats.cachePct / 100) * totalBlocks));

    return Array.from({ length: totalBlocks }, (_, idx) => {
      if (idx < kBlocks) return 'kernel';
      if (idx < kBlocks + uBlocks) return 'user';
      if (idx < kBlocks + uBlocks + cBlocks) return 'cache';
      return 'free';
    });
  }, [memoryStats]);

  const toggleDirectory = (path: string) => {
    setExpandedDirs((prev) =>
      prev.includes(path) ? prev.filter((d) => d !== path) : [...prev, path]
    );
  };

  return (
    <section
      id="subsystem-monitor"
      className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8]"
    >
      {/* Matrix Emerald to Deep Cyan-Slate Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-20 left-1/2 h-[540px] w-[980px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 55% 48%, rgba(16,185,129,0.10) 0%, rgba(6,182,212,0.08) 54%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        <ScrollReveal>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">
                Live Telemetry · Synchronized with Terminal &amp; Stages 9–13
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-3xl eink:text-[#141413]">
                Real-Time Kernel &amp; Subsystem Monitor
              </h2>
              <p className="mt-2 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                Observe live scheduler thread loads, spawn or terminate userland tasks, track Kernel
                vs. User Space RAM pages, and inspect live NexFS files created from the terminal.
              </p>
            </div>
          </div>
        </ScrollReveal>

        <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* 1. Process Manager Panel (Stage 9) */}
          <ScrollReveal delay={75} className="flex flex-col">
          <article className="flex flex-1 flex-col justify-between rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md transition-all duration-200 hover:border-cyan-500/40 sm:p-6 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none eink:hover:border-[#141413]">
            <div>
              <div className="flex items-start justify-between gap-3 border-b border-slate-800/80 pb-4 eink:border-[rgba(20,20,19,0.18)]">
                <div>
                  <div className="font-mono text-[11px] text-cyan-400 eink:text-[#4E4E4A]">Stage 09 · Scheduler</div>
                  <h3 className="mt-1 font-display text-lg font-semibold text-slate-50 eink:text-[#141413]">
                    Process Manager
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={onSpawnProcess}
                  disabled={processes.length >= 11}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/40 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Spawn Task</span>
                </button>
              </div>

              {/* Live CPU Thread Bars */}
              <div className="mt-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300 eink:text-[#141413]">SMP CPU Thread Load</span>
                  <span className="font-mono text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                    {processes.length} tasks
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {cpuThreads.map((thread) => (
                    <div
                      key={thread.label}
                      className="rounded-lg border border-slate-800/90 bg-[#090D16] px-3 py-2 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-slate-300 eink:text-[#141413]">{thread.label}</span>
                        <span className="text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">{thread.pct}%</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800 eink:bg-[#D4D4CE]">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            thread.pct > 75
                              ? 'bg-amber-400 eink:bg-[#141413]'
                              : thread.pct > 45
                                ? 'bg-cyan-400 eink:bg-[#4A4A46]'
                                : 'bg-emerald-400 eink:bg-[#6E6E68]'
                          }`}
                          style={{ width: `${thread.pct}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Active PID Table */}
              <div className="mt-5 overflow-hidden rounded-lg border border-slate-800/90 bg-[#090D16] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                <div className="grid grid-cols-12 border-b border-slate-800/80 px-3 py-2 font-mono text-[10px] font-semibold text-slate-400 eink:border-[rgba(20,20,19,0.18)] eink:text-[#4E4E4A]">
                  <span className="col-span-2">PID</span>
                  <span className="col-span-5">COMMAND</span>
                  <span className="col-span-3 text-right">MEM</span>
                  <span className="col-span-2 text-right">ACT</span>
                </div>
                <div className="max-h-[210px] divide-y divide-slate-800/60 overflow-y-auto eink:divide-[rgba(20,20,19,0.16)]">
                  {processes.map((proc) => (
                    <div
                      key={proc.pid}
                      className="grid grid-cols-12 items-center px-3 py-2 font-mono text-xs transition-colors hover:bg-slate-900/60 eink:hover:bg-[#D4D4CE]"
                    >
                      <span className="col-span-2 text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">{proc.pid}</span>
                      <span className="col-span-5 truncate text-slate-200 eink:text-[#141413]" title={proc.cmd}>
                        {proc.cmd}
                      </span>
                      <span className="col-span-3 text-right text-slate-300 tabular-nums eink:text-[#4E4E4A]">
                        {proc.memMiB}M
                      </span>
                      <div className="col-span-2 flex justify-end">
                        {proc.protected ? (
                          <span className="text-[10px] text-slate-500 eink:text-[#4E4E4A]">sys</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onKillProcess(proc.pid)}
                            className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer eink:text-[#4E4E4A] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
                            aria-label={`Kill process ${proc.pid} (${proc.cmd})`}
                            title={`Kill PID ${proc.pid}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-slate-800/80 pt-3.5 eink:border-[rgba(20,20,19,0.18)]">
              <span className="font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                EEVDF Quantum: 4.0 ms
              </span>
              <button
                type="button"
                onClick={() => onInspectStage(9)}
                className="inline-flex items-center gap-1 text-xs font-medium text-cyan-300 hover:text-cyan-200 cursor-pointer eink:font-semibold eink:text-[#141413] eink:hover:underline"
              >
                <span>Stage 9</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </article>
          </ScrollReveal>

          {/* 2. Memory Manager Panel (Stage 10) */}
          <ScrollReveal delay={150} className="flex flex-col">
          <article className="flex flex-1 flex-col justify-between rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md transition-all duration-200 hover:border-emerald-500/40 sm:p-6 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none eink:hover:border-[#141413]">
            <div>
              <div className="flex items-start justify-between gap-3 border-b border-slate-800/80 pb-4 eink:border-[rgba(20,20,19,0.18)]">
                <div>
                  <div className="font-mono text-[11px] text-emerald-400 eink:text-[#4E4E4A]">Stage 10 · VMM &amp; PML4</div>
                  <h3 className="mt-1 font-display text-lg font-semibold text-slate-50 eink:text-[#141413]">
                    Memory Manager
                  </h3>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]">
                  <MemoryStick className="w-4 h-4" />
                </div>
              </div>

              {/* Visual RAM Allocation Bar */}
              <div className="mt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300 eink:text-[#141413]">Physical RAM Allocation</span>
                  <span className="font-mono text-slate-200 tabular-nums eink:font-semibold eink:text-[#141413]">
                    {(memoryStats.kernelMiB + memoryStats.userMiB).toLocaleString()} / {TOTAL_RAM_MIB.toLocaleString()} MiB
                  </span>
                </div>

                <div
                  className="mt-2.5 flex h-4 w-full overflow-hidden rounded-md border border-slate-800 bg-[#090D16] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E1E1DC]"
                  role="img"
                  aria-label="Kernel Space vs User Space RAM usage bar"
                >
                  <div
                    className="h-full bg-cyan-500 transition-all duration-300 eink:bg-[#141413]"
                    style={{ width: `${memoryStats.kernelPct}%` }}
                    title={`Kernel Space: ${memoryStats.kernelMiB} MiB`}
                  />
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300 eink:bg-[#4A4A46]"
                    style={{ width: `${memoryStats.userPct}%` }}
                    title={`User Space: ${memoryStats.userMiB} MiB`}
                  />
                  <div
                    className="h-full bg-sky-700/75 transition-all duration-300 eink:bg-[#8C8C87]"
                    style={{ width: `${memoryStats.cachePct}%` }}
                    title={`Page Cache: ${memoryStats.cacheMiB} MiB`}
                  />
                </div>

                {/* Breakdown Table */}
                <div className="mt-4 divide-y divide-slate-800/70 rounded-lg border border-slate-800/90 bg-[#090D16] eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  <div className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 text-slate-200 eink:text-[#141413]">
                      <span className="h-2.5 w-2.5 rounded-xs bg-cyan-500 eink:bg-[#141413]" aria-hidden="true" />
                      <span>Kernel Space (Ring 0)</span>
                    </span>
                    <span className="font-mono text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                      {memoryStats.kernelMiB} MiB
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 text-slate-200 eink:text-[#141413]">
                      <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500 eink:bg-[#4A4A46]" aria-hidden="true" />
                      <span>User Space (Ring 3)</span>
                    </span>
                    <span className="font-mono text-emerald-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                      {memoryStats.userMiB} MiB
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 text-slate-300 eink:text-[#4E4E4A]">
                      <span className="h-2.5 w-2.5 rounded-xs bg-sky-700/80 eink:bg-[#8C8C87]" aria-hidden="true" />
                      <span>VFS Page Cache</span>
                    </span>
                    <span className="font-mono text-slate-300 tabular-nums eink:text-[#141413]">
                      {memoryStats.cacheMiB} MiB
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="flex items-center gap-2 text-slate-400 eink:text-[#4E4E4A]">
                      <span className="h-2.5 w-2.5 rounded-xs bg-slate-800 border border-slate-700 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#D4D4CE]" aria-hidden="true" />
                      <span>Free Buddy Frames</span>
                    </span>
                    <span className="font-mono text-slate-300 tabular-nums eink:text-[#141413]">
                      {memoryStats.freeMiB} MiB
                    </span>
                  </div>
                </div>
              </div>

              {/* 32-Block Visual Page Map */}
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                  <span>512 MiB Page Block Map</span>
                  <span className="font-mono">4 KiB / 2 MiB pages</span>
                </div>
                <div className="grid grid-cols-8 gap-1.5 rounded-lg border border-slate-800/90 bg-[#090D16] p-3 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  {ramBlocks.map((kind, idx) => (
                    <div
                      key={idx}
                      title={`Block ${idx + 1}: ${kind.toUpperCase()}`}
                      className={`h-4 rounded-xs transition-colors duration-300 ${
                        kind === 'kernel'
                          ? 'bg-cyan-500/85 eink:bg-[#141413]'
                          : kind === 'user'
                            ? 'bg-emerald-500/85 eink:bg-[#4A4A46]'
                            : kind === 'cache'
                              ? 'bg-sky-700/70 eink:bg-[#8C8C87]'
                              : 'bg-slate-800/80 eink:bg-[#D4D4CE]'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-slate-800/80 pt-3.5 eink:border-[rgba(20,20,19,0.18)]">
              <span className="font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                Syncs with Process Manager &amp; free -m
              </span>
              <button
                type="button"
                onClick={() => onInspectStage(10)}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:text-emerald-200 shrink-0 cursor-pointer eink:font-semibold eink:text-[#141413] eink:hover:underline"
              >
                <span>Stage 10</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </article>
          </ScrollReveal>

          {/* 3. File System & HAL Panel (Stages 11-13) */}
          <ScrollReveal delay={225} className="flex flex-col">
          <article className="flex flex-1 flex-col justify-between rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md transition-all duration-200 hover:border-cyan-500/40 sm:p-6 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none eink:hover:border-[#141413]">
            <div>
              <div className="flex items-start justify-between gap-3 border-b border-slate-800/80 pb-4 eink:border-[rgba(20,20,19,0.18)]">
                <div>
                  <div className="font-mono text-[11px] text-cyan-400 eink:text-[#4E4E4A]">Stages 11–13 · VFS &amp; HAL</div>
                  <h3 className="mt-1 font-display text-lg font-semibold text-slate-50 eink:text-[#141413]">
                    File System &amp; HAL
                  </h3>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]">
                  <HardDrive className="w-4 h-4" />
                </div>
              </div>

              {/* Interactive Directory Tree synced with live VFS */}
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300 eink:text-[#141413]">NexFS Root Tree</span>
                  <span className="font-mono text-[11px] text-cyan-300 truncate max-w-[170px] eink:font-semibold eink:text-[#141413]">
                    {selectedFile}
                  </span>
                </div>
                <div className="max-h-[215px] divide-y divide-slate-800/70 overflow-y-auto rounded-lg border border-slate-800/90 bg-[#090D16] eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  {MONITORED_DIRS.map((dirMeta) => {
                    const dirKey = dirMeta.path.slice(1);
                    const dirNode = vfs.children?.[dirKey];
                    if (!dirNode) return null;
                    const isOpen = expandedDirs.includes(dirMeta.path);
                    const files = collectFilesRecursive(dirNode);

                    return (
                      <div key={dirMeta.path}>
                        <button
                          type="button"
                          onClick={() => toggleDirectory(dirMeta.path)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-slate-900/80 cursor-pointer eink:hover:bg-[#D4D4CE]"
                          aria-expanded={isOpen}
                        >
                          <span className="flex items-center gap-2 font-mono font-semibold text-slate-100 eink:text-[#141413]">
                            {isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 eink:text-[#4E4E4A]" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 eink:text-[#4E4E4A]" />
                            )}
                            {isOpen ? (
                              <FolderOpen className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" />
                            ) : (
                              <Folder className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" />
                            )}
                            <span>{dirMeta.path}</span>
                          </span>
                          <span className="truncate text-[11px] text-slate-400 eink:text-[#4E4E4A]">{dirMeta.summary}</span>
                        </button>

                        {isOpen && (
                          <div className="space-y-0.5 bg-[#070A11] py-1.5 pr-3 pl-9 eink:bg-[#ECECE8]">
                            {files.length === 0 ? (
                              <div className="px-2 py-1 font-mono text-[11px] text-slate-500 eink:text-[#4E4E4A]">
                                (empty)
                              </div>
                            ) : (
                              files.map((file) => {
                                const fullPath = `${dirMeta.path}/${file.relPath}`;
                                const isPicked = selectedFile === fullPath;
                                return (
                                  <button
                                    key={fullPath}
                                    type="button"
                                    onClick={() => setSelectedFile(fullPath)}
                                    className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left font-mono text-[11px] transition-colors cursor-pointer ${
                                      isPicked
                                        ? 'bg-cyan-500/15 text-cyan-200 eink:bg-[#141413] eink:text-[#F6F6F2]'
                                        : 'text-slate-300 hover:bg-slate-800/60 eink:text-[#141413] eink:hover:bg-[#D4D4CE]'
                                    }`}
                                  >
                                    <span className="truncate">{file.relPath}</span>
                                    <span
                                      className={`shrink-0 text-[10px] tabular-nums ${
                                        isPicked
                                          ? 'text-slate-400 eink:text-[#D4D4CE]'
                                          : 'text-slate-400 eink:text-[#4E4E4A]'
                                      }`}
                                    >
                                      {formatBytesCompact(file.size)}
                                    </span>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* HAL Device Status Indicators */}
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300 eink:text-[#141413]">Hardware Abstraction Layer (HAL)</span>
                  <Cpu className="w-3.5 h-3.5 text-slate-400 eink:text-[#4E4E4A]" />
                </div>
                <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800/90 bg-[#090D16] eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  {HAL_DEVICES.map((dev) => (
                    <div
                      key={dev.name}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-200 eink:text-[#141413]">{dev.name}</div>
                        <div className="font-mono text-[10px] text-slate-400 eink:text-[#4E4E4A]">{dev.spec}</div>
                      </div>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-emerald-400 shrink-0 eink:text-[#141413]">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{dev.status}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-slate-800/80 pt-3.5 eink:border-[rgba(20,20,19,0.18)]">
              <span className="font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                NexFS v2 · Live VFS Sync
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onInspectStage(11)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-cyan-300 hover:text-cyan-200 cursor-pointer eink:font-semibold eink:text-[#141413] eink:hover:underline"
                >
                  <span>Stage 11</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onInspectStage(12)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:text-emerald-200 cursor-pointer eink:font-semibold eink:text-[#141413] eink:hover:underline"
                >
                  <span>Stages 12–13</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </article>
          </ScrollReveal>
        </div>
      </div>
    </section>
  );
}
