import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  Cpu,
  MemoryStick,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  Trash2
} from 'lucide-react';
import { MemoryTranslatorLab } from './MemoryTranslatorLab';
import { RevealDelay, ScrollReveal } from './ScrollReveal';
import { SyscallTracerLab } from './SyscallTracerLab';
import { useTheme } from '../context/ThemeContext';

type SchedulerAlgorithm = 'eevdf' | 'rr';
type KernelLabTab = 'scheduler' | 'mmu' | 'syscall';

interface LabProcessConfig {
  id: string;
  pid: number;
  name: string;
  burstMs: number;
  nice: number;
  weight: number;
  color: string;
  isDefault?: boolean;
}

interface GanttBlock {
  tick: number;
  processId: string;
  processName: string;
  pid: number;
  color: string;
  contextSwitchBefore: boolean;
  switchLabel?: string;
}

interface ProcessRuntimeSnapshot {
  id: string;
  pid: number;
  name: string;
  color: string;
  burstMs: number;
  nice: number;
  weight: number;
  remainingMs: number;
  executedMs: number;
  vruntime: number;
  virtualDeadline: number;
  eligible: boolean;
  sliceRemaining: number;
  finishTick: number | null;
  state: 'READY' | 'RUNNING' | 'INELIGIBLE' | 'COMPLETED';
}

interface SimulationState {
  tick: number;
  totalBurstMs: number;
  completed: boolean;
  activeProcessId: string | null;
  contextSwitches: number;
  preemptions: number;
  timeline: GanttBlock[];
  processes: ProcessRuntimeSnapshot[];
  rrQueue: string[];
  rrQuantumRemaining: number;
  lastDecisionNote: string;
}

const NICE_PRESETS: { nice: number; weight: number; label: string }[] = [
  { nice: -5, weight: 3121, label: 'Nice -5 · High (Weight 3121)' },
  { nice: -2, weight: 1586, label: 'Nice -2 · Elevated (Weight 1586)' },
  { nice: 0, weight: 1024, label: 'Nice 0 · Normal (Weight 1024)' },
  { nice: 3, weight: 526, label: 'Nice +3 · Low (Weight 526)' },
  { nice: 5, weight: 335, label: 'Nice +5 · Background (Weight 335)' }
];

const EXTRA_COLORS = ['#38BDF8', '#F43F5E', '#14B8A6', '#EC4899', '#84CC16', '#FB923C'];

const EINK_PALETTE = [
  { bg: '#141413', text: '#F6F6F2', subText: '#D4D4CE', border: '#141413' },
  { bg: '#4A4A46', text: '#F6F6F2', subText: '#E1E1DC', border: '#141413' },
  { bg: '#8C8C87', text: '#141413', subText: '#141413', border: '#141413' },
  { bg: '#D4D4CE', text: '#141413', subText: '#4E4E4A', border: '#141413' },
  { bg: '#2E2E2B', text: '#F6F6F2', subText: '#D4D4CE', border: '#141413' },
  { bg: '#6E6E68', text: '#F6F6F2', subText: '#E1E1DC', border: '#141413' }
];

const DEFAULT_PROCESSES: LabProcessConfig[] = [
  {
    id: 'proc-init_d',
    pid: 1,
    name: 'init_d',
    burstMs: 4,
    nice: -5,
    weight: 3121,
    color: '#06B6D4',
    isDefault: true
  },
  {
    id: 'proc-nexsh',
    pid: 14,
    name: 'nexsh',
    burstMs: 5,
    nice: 0,
    weight: 1024,
    color: '#10B981',
    isDefault: true
  },
  {
    id: 'proc-vfs_sync',
    pid: 22,
    name: 'vfs_sync',
    burstMs: 3,
    nice: -2,
    weight: 1586,
    color: '#F59E0B',
    isDefault: true
  },
  {
    id: 'proc-gpu_comp',
    pid: 38,
    name: 'gpu_comp',
    burstMs: 6,
    nice: 3,
    weight: 526,
    color: '#8B5CF6',
    isDefault: true
  }
];

const EEVDF_SLICE_MS = 2;
const RR_QUANTUM_MS = 2;
const EEVDF_SWITCH_NS = 380;
const RR_SWITCH_NS = 1200;

function computeWeightedAvgVruntime(procs: ProcessRuntimeSnapshot[]): number {
  const runnable = procs.filter((p) => p.remainingMs > 0);
  if (runnable.length === 0) return 0;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const p of runnable) {
    weightedSum += p.vruntime * p.weight;
    totalWeight += p.weight;
  }
  return totalWeight > 0 ? weightedSum / totalWeight : 0;
}

function updateEligibilityFlags(procs: ProcessRuntimeSnapshot[]): ProcessRuntimeSnapshot[] {
  const avgVruntime = computeWeightedAvgVruntime(procs);
  return procs.map((p) => {
    if (p.remainingMs <= 0) {
      return { ...p, eligible: false, state: 'COMPLETED' };
    }
    const eligible = p.vruntime <= avgVruntime + 1e-6;
    return {
      ...p,
      eligible,
      state: eligible ? 'READY' : 'INELIGIBLE'
    };
  });
}

function createInitialSimulation(
  configs: LabProcessConfig[],
  algorithm: SchedulerAlgorithm
): SimulationState {
  const totalBurstMs = configs.reduce((acc, p) => acc + p.burstMs, 0);
  const baseProcs: ProcessRuntimeSnapshot[] = configs.map((c) => {
    const initialSlice = Math.min(EEVDF_SLICE_MS, c.burstMs);
    const initialDeadline = (initialSlice * 1024) / c.weight;
    return {
      id: c.id,
      pid: c.pid,
      name: c.name,
      color: c.color,
      burstMs: c.burstMs,
      nice: c.nice,
      weight: c.weight,
      remainingMs: c.burstMs,
      executedMs: 0,
      vruntime: 0,
      virtualDeadline: initialDeadline,
      eligible: true,
      sliceRemaining: initialSlice,
      finishTick: null,
      state: 'READY'
    };
  });

  const initializedProcs = updateEligibilityFlags(baseProcs);

  return {
    tick: 0,
    totalBurstMs,
    completed: configs.length === 0,
    activeProcessId: null,
    contextSwitches: 0,
    preemptions: 0,
    timeline: [],
    processes: initializedProcs,
    rrQueue: configs.map((c) => c.id),
    rrQuantumRemaining: RR_QUANTUM_MS,
    lastDecisionNote:
      algorithm === 'eevdf'
        ? 'EEVDF runqueue initialized · All tasks eligible at vruntime = 0.00 ms.'
        : 'Round Robin FIFO runqueue initialized · Time quantum = 2 ms.'
  };
}

function advanceSimulationTick(
  prev: SimulationState,
  algorithm: SchedulerAlgorithm
): SimulationState {
  if (prev.completed) return prev;

  const runnable = prev.processes.filter((p) => p.remainingMs > 0);
  if (runnable.length === 0) {
    return { ...prev, completed: true, activeProcessId: null };
  }

  let selectedId: string | null = null;
  let nextQueue = [...prev.rrQueue];
  let nextRrQuantum = prev.rrQuantumRemaining;
  let decisionNote = '';

  if (algorithm === 'eevdf') {
    const avgVruntime = computeWeightedAvgVruntime(prev.processes);
    const eligibleTasks = prev.processes.filter(
      (p) => p.remainingMs > 0 && p.vruntime <= avgVruntime + 1e-6
    );
    const pool = eligibleTasks.length > 0 ? eligibleTasks : runnable;

    pool.sort((a, b) => {
      if (Math.abs(a.virtualDeadline - b.virtualDeadline) > 1e-6) {
        return a.virtualDeadline - b.virtualDeadline;
      }
      if (Math.abs(a.vruntime - b.vruntime) > 1e-6) {
        return a.vruntime - b.vruntime;
      }
      return a.pid - b.pid;
    });

    const chosen = pool[0];
    selectedId = chosen.id;
    decisionNote = `Selected ${chosen.name} (eligible v_d=${chosen.virtualDeadline.toFixed(2)} ms, v_avg=${avgVruntime.toFixed(2)} ms)`;
  } else {
    // Round Robin (Quantum: 2ms)
    nextQueue = nextQueue.filter((id) =>
      runnable.some((p) => p.id === id)
    );
    if (nextQueue.length === 0) {
      return { ...prev, completed: true, activeProcessId: null };
    }
    selectedId = nextQueue[0];
    const chosen = runnable.find((p) => p.id === selectedId)!;
    decisionNote = `Dispatched ${chosen.name} from FIFO head (quantum remaining: ${nextRrQuantum} ms)`;
  }

  const chosenProc = prev.processes.find((p) => p.id === selectedId)!;
  const hadPreviousTask = prev.activeProcessId !== null;
  const switchedProcess = hadPreviousTask && prev.activeProcessId !== selectedId;
  const prevTaskWasPreempted =
    switchedProcess &&
    prev.processes.some(
      (p) => p.id === prev.activeProcessId && p.remainingMs > 0
    );

  const nextTick = prev.tick + 1;
  const nextContextSwitches = prev.contextSwitches + (switchedProcess ? 1 : 0);
  const nextPreemptions = prev.preemptions + (prevTaskWasPreempted ? 1 : 0);

  const switchLabel = switchedProcess
    ? algorithm === 'eevdf'
      ? `${EEVDF_SWITCH_NS} ns`
      : 'RR switch'
    : undefined;

  const newBlock: GanttBlock = {
    tick: prev.tick,
    processId: chosenProc.id,
    processName: chosenProc.name,
    pid: chosenProc.pid,
    color: chosenProc.color,
    contextSwitchBefore: switchedProcess,
    switchLabel
  };

  // Advance chosen process by 1ms
  let updatedProcs: ProcessRuntimeSnapshot[] = prev.processes.map((p) => {
    if (p.id !== selectedId) return p;

    const nextRemaining = p.remainingMs - 1;
    const nextExecuted = p.executedMs + 1;
    const deltaVruntime = 1024 / p.weight;
    const nextVruntime = p.vruntime + deltaVruntime;
    const nextSliceRemaining = p.sliceRemaining - 1;

    let nextDeadline = p.virtualDeadline;
    let renewedSlice = nextSliceRemaining;
    if (nextRemaining > 0 && nextSliceRemaining <= 0) {
      renewedSlice = Math.min(EEVDF_SLICE_MS, nextRemaining);
      nextDeadline = nextVruntime + (renewedSlice * 1024) / p.weight;
    }

    return {
      ...p,
      remainingMs: nextRemaining,
      executedMs: nextExecuted,
      vruntime: nextVruntime,
      virtualDeadline: nextDeadline,
      sliceRemaining: renewedSlice,
      finishTick: nextRemaining === 0 ? nextTick : null
    };
  });

  // Update Round Robin queue for the *next* tick
  if (algorithm === 'rr') {
    const updatedChosen = updatedProcs.find((p) => p.id === selectedId)!;
    if (updatedChosen.remainingMs <= 0) {
      nextQueue = nextQueue.slice(1);
      nextRrQuantum = RR_QUANTUM_MS;
    } else if (nextRrQuantum - 1 <= 0) {
      nextQueue = [...nextQueue.slice(1), selectedId];
      nextRrQuantum = RR_QUANTUM_MS;
    } else {
      nextRrQuantum = nextRrQuantum - 1;
    }
  }

  // Refresh eligibility and active state
  updatedProcs = updateEligibilityFlags(updatedProcs).map((p) => {
    if (p.remainingMs <= 0) return { ...p, state: 'COMPLETED' };
    if (p.id === selectedId) return { ...p, state: 'RUNNING' };
    return p;
  });

  const allCompleted = updatedProcs.every((p) => p.remainingMs <= 0);

  if (allCompleted) {
    decisionNote = `All ${updatedProcs.length} processes completed at t=${nextTick} ms.`;
  } else if (switchedProcess && prevTaskWasPreempted) {
    const prevProc = prev.processes.find((p) => p.id === prev.activeProcessId);
    decisionNote =
      algorithm === 'eevdf'
        ? `Preempted ${prevProc?.name} (${EEVDF_SWITCH_NS} ns) → running ${chosenProc.name} (earliest deadline)`
        : `Quantum expired on ${prevProc?.name} → switched to ${chosenProc.name}`;
  }

  return {
    tick: nextTick,
    totalBurstMs: prev.totalBurstMs,
    completed: allCompleted,
    activeProcessId: allCompleted ? null : selectedId,
    contextSwitches: nextContextSwitches,
    preemptions: nextPreemptions,
    timeline: [...prev.timeline, newBlock],
    processes: updatedProcs,
    rrQueue: nextQueue,
    rrQuantumRemaining: nextRrQuantum,
    lastDecisionNote: decisionNote
  };
}

export function KernelLabs() {
  const { isEink } = useTheme();
  const [activeLab, setActiveLab] = useState<KernelLabTab>('scheduler');
  const [algorithm, setAlgorithm] = useState<SchedulerAlgorithm>('eevdf');
  const [processConfigs, setProcessConfigs] = useState<LabProcessConfig[]>(DEFAULT_PROCESSES);
  const [sim, setSim] = useState<SimulationState>(() =>
    createInitialSimulation(DEFAULT_PROCESSES, 'eevdf')
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  // Add Process inline form state
  const [newName, setNewName] = useState<string>('');
  const [newBurst, setNewBurst] = useState<number>(4);
  const [newNice, setNewNice] = useState<number>(0);
  const [formError, setFormError] = useState<string | null>(null);

  const nextPidRef = useRef<number>(45);
  const playTimerRef = useRef<number | null>(null);

  const getEinkSwatch = useCallback(
    (processId: string) => {
      const idx = Math.max(
        0,
        processConfigs.findIndex((p) => p.id === processId)
      );
      return EINK_PALETTE[idx % EINK_PALETTE.length];
    },
    [processConfigs]
  );

  const resetWith = useCallback(
    (configs: LabProcessConfig[], nextAlg: SchedulerAlgorithm) => {
      setIsPlaying(false);
      if (playTimerRef.current !== null) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
      setSim(createInitialSimulation(configs, nextAlg));
    },
    []
  );

  const handleAlgorithmSwitch = (nextAlg: SchedulerAlgorithm) => {
    if (nextAlg === algorithm) return;
    setAlgorithm(nextAlg);
    resetWith(processConfigs, nextAlg);
  };

  const handleRunSimulation = () => {
    if (processConfigs.length === 0) return;
    if (sim.completed) {
      setSim(createInitialSimulation(processConfigs, algorithm));
    }
    setIsPlaying(true);
  };

  const handlePause = () => {
    setIsPlaying(false);
  };

  const handleStepForward = () => {
    setIsPlaying(false);
    setSim((prev) => advanceSimulationTick(prev, algorithm));
  };

  const handleReset = () => {
    resetWith(processConfigs, algorithm);
  };

  const handleRestoreDefaults = () => {
    setProcessConfigs(DEFAULT_PROCESSES);
    resetWith(DEFAULT_PROCESSES, algorithm);
    setFormError(null);
  };

  useEffect(() => {
    if (!isPlaying) {
      if (playTimerRef.current !== null) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
      return;
    }

    playTimerRef.current = window.setInterval(() => {
      setSim((prev) => {
        const next = advanceSimulationTick(prev, algorithm);
        if (next.completed) {
          setIsPlaying(false);
        }
        return next;
      });
    }, 340);

    return () => {
      if (playTimerRef.current !== null) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
    };
  }, [isPlaying, algorithm]);

  const handleAddProcess = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim().replace(/\s+/g, '_');
    if (!trimmed) {
      setFormError('Enter a process name.');
      return;
    }
    if (processConfigs.length >= 8) {
      setFormError('Maximum 8 concurrent lab processes allowed.');
      return;
    }
    if (processConfigs.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      setFormError(`Process "${trimmed}" already exists in the runqueue.`);
      return;
    }

    const clampedBurst = Math.max(1, Math.min(12, Math.round(Number(newBurst) || 4)));
    const preset = NICE_PRESETS.find((n) => n.nice === newNice) ?? NICE_PRESETS[2];
    const color = EXTRA_COLORS[(processConfigs.length - DEFAULT_PROCESSES.length + EXTRA_COLORS.length) % EXTRA_COLORS.length];
    const pid = nextPidRef.current;
    nextPidRef.current += Math.floor(Math.random() * 5) + 3;

    const added: LabProcessConfig = {
      id: `proc-${pid}-${Date.now()}`,
      pid,
      name: trimmed.slice(0, 14),
      burstMs: clampedBurst,
      nice: preset.nice,
      weight: preset.weight,
      color
    };

    const nextConfigs = [...processConfigs, added];
    setProcessConfigs(nextConfigs);
    setNewName('');
    setFormError(null);
    resetWith(nextConfigs, algorithm);
  };

  const handleRemoveProcess = (id: string) => {
    if (processConfigs.length <= 2) {
      setFormError('Keep at least 2 processes to compare scheduling behavior.');
      return;
    }
    const nextConfigs = processConfigs.filter((p) => p.id !== id);
    setProcessConfigs(nextConfigs);
    setFormError(null);
    resetWith(nextConfigs, algorithm);
  };

  // Live metrics calculations
  const metrics = useMemo(() => {
    const count = sim.processes.length;
    if (count === 0 || sim.tick === 0) {
      return {
        avgWait: 0,
        avgTurnaround: 0,
        cpuUtil: 0,
        hasCompletedAny: false
      };
    }

    let waitSum = 0;
    let tatSum = 0;
    let finishedCount = 0;

    for (const p of sim.processes) {
      const effectiveClock = p.finishTick !== null ? p.finishTick : sim.tick;
      const waiting = Math.max(0, effectiveClock - p.executedMs);
      waitSum += waiting;
      if (p.finishTick !== null) {
        tatSum += p.finishTick;
        finishedCount += 1;
      } else {
        tatSum += sim.tick;
      }
    }

    const switchNs = algorithm === 'eevdf' ? EEVDF_SWITCH_NS : RR_SWITCH_NS;
    const totalNs = sim.tick * 1_000_000;
    const overheadNs = sim.contextSwitches * switchNs;
    const cpuUtil = totalNs > 0 ? Math.max(0, ((totalNs - overheadNs) / totalNs) * 100) : 0;

    return {
      avgWait: waitSum / count,
      avgTurnaround: finishedCount > 0 ? tatSum / count : sim.tick,
      cpuUtil,
      hasCompletedAny: finishedCount > 0
    };
  }, [sim, algorithm]);

  const totalSlots = Math.max(sim.totalBurstMs, 1);

  return (
    <section
      id="kernel-labs"
      aria-labelledby="kernel-labs-heading"
      className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8] eink:transition-colors eink:duration-200"
    >
      {/* Royal Violet to Sapphire Blue Silicon Lab Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-16 left-1/2 h-[540px] w-[960px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 38% 45%, rgba(139,92,246,0.12) 0%, rgba(59,130,246,0.10) 52%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        {/* Section Header */}
        <ScrollReveal>
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="inline-block bg-gradient-to-r from-violet-400 to-blue-400 bg-clip-text font-mono text-xs font-semibold uppercase tracking-[0.18em] text-transparent eink:bg-none eink:text-[#4E4E4A]">
                Interactive Kernel Experimentation ·{' '}
                {activeLab === 'scheduler'
                  ? 'Stage 9 Process Manager'
                  : activeLab === 'mmu'
                  ? 'Stage 10 Memory Manager'
                  : 'Stage 12 Kernel SYSCALL / SYSRET'}
              </p>
              <h2
                id="kernel-labs-heading"
                className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-4xl eink:text-[#141413]"
              >
                NexOS Kernel Labs
              </h2>
              <p className="mt-2.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 sm:text-base eink:text-[#4E4E4A]">
                Experiment directly with core Ring 0 kernel mechanics: compare EEVDF vs. Round Robin scheduling, walk 4-level PML4 page tables, or trace live Ring 3 ↔ Ring 0 system calls.
              </p>
            </div>

            {activeLab === 'scheduler' && (
              /* Algorithm Segmented Toggle */
              <div
                role="group"
                aria-label="CPU Scheduling Algorithm"
                className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-1.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md self-start lg:self-auto eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:bg-none eink:shadow-none eink:backdrop-blur-none"
              >
                <button
                  type="button"
                  onClick={() => handleAlgorithmSwitch('eevdf')}
                  className={`rounded-lg px-3.5 py-2 font-mono text-xs font-medium transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    algorithm === 'eevdf'
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/45 shadow-[0_0_18px_rgba(6,182,212,0.25)] eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none'
                      : 'border border-transparent text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  Preemptive EEVDF (380 ns switch)
                </button>
                <button
                  type="button"
                  onClick={() => handleAlgorithmSwitch('rr')}
                  className={`rounded-lg px-3.5 py-2 font-mono text-xs font-medium transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    algorithm === 'rr'
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/45 shadow-[0_0_18px_rgba(16,185,129,0.2)] eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none'
                      : 'border border-transparent text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  Round Robin (Quantum: 2ms)
                </button>
              </div>
            )}
          </div>

          {/* Lab Selector Tabs with Violet-to-Cyan Gradient Border & Inner Glow */}
          <div
            role="tablist"
            aria-label="NexOS Kernel Labs Modules"
            className="mt-6 inline-flex w-full flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-1.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:w-auto eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:bg-none eink:shadow-none eink:backdrop-blur-none"
          >
          <button
            type="button"
            role="tab"
            aria-selected={activeLab === 'scheduler'}
            onClick={() => setActiveLab('scheduler')}
            className={`relative inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
              activeLab === 'scheduler'
                ? 'border border-transparent bg-gradient-to-r from-violet-500/20 via-indigo-500/15 to-cyan-500/20 text-white shadow-[inset_0_0_18px_rgba(139,92,246,0.24),inset_0_1px_0_0_rgba(255,255,255,0.14),0_0_22px_rgba(139,92,246,0.22)] eink:border-[#141413] eink:bg-[#141413] eink:bg-none eink:text-[#F6F6F2] eink:shadow-none'
                : 'border border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.03] eink:text-[#4E4E4A] eink:hover:bg-[#F6F6F2] eink:hover:text-[#141413]'
            }`}
          >
            {activeLab === 'scheduler' && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-lg p-px bg-gradient-to-r from-violet-400/80 via-blue-400/70 to-cyan-400/80 [-webkit-mask:linear-gradient(#fff_0_0)_content-box,linear-gradient(#fff_0_0)] [-webkit-mask-composite:xor] [mask-composite:exclude] eink:hidden"
              />
            )}
            <Cpu className={`h-3.5 w-3.5 ${activeLab === 'scheduler' ? 'text-violet-300 eink:text-[#F6F6F2]' : ''}`} aria-hidden="true" />
            <span>Lab 1: CPU Scheduler Visualizer</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeLab === 'mmu'}
            onClick={() => {
              setIsPlaying(false);
              setActiveLab('mmu');
            }}
            className={`relative inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
              activeLab === 'mmu'
                ? 'border border-transparent bg-gradient-to-r from-violet-500/20 via-indigo-500/15 to-cyan-500/20 text-white shadow-[inset_0_0_18px_rgba(139,92,246,0.24),inset_0_1px_0_0_rgba(255,255,255,0.14),0_0_22px_rgba(139,92,246,0.22)] eink:border-[#141413] eink:bg-[#141413] eink:bg-none eink:text-[#F6F6F2] eink:shadow-none'
                : 'border border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.03] eink:text-[#4E4E4A] eink:hover:bg-[#F6F6F2] eink:hover:text-[#141413]'
            }`}
          >
            {activeLab === 'mmu' && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-lg p-px bg-gradient-to-r from-violet-400/80 via-blue-400/70 to-cyan-400/80 [-webkit-mask:linear-gradient(#fff_0_0)_content-box,linear-gradient(#fff_0_0)] [-webkit-mask-composite:xor] [mask-composite:exclude] eink:hidden"
              />
            )}
            <MemoryStick className={`h-3.5 w-3.5 ${activeLab === 'mmu' ? 'text-cyan-300 eink:text-[#F6F6F2]' : ''}`} aria-hidden="true" />
            <span>Lab 2: 4-Level PML4 &amp; TLB Translator</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeLab === 'syscall'}
            onClick={() => {
              setIsPlaying(false);
              setActiveLab('syscall');
            }}
            className={`relative inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
              activeLab === 'syscall'
                ? 'border border-transparent bg-gradient-to-r from-violet-500/20 via-indigo-500/15 to-cyan-500/20 text-white shadow-[inset_0_0_18px_rgba(139,92,246,0.24),inset_0_1px_0_0_rgba(255,255,255,0.14),0_0_22px_rgba(139,92,246,0.22)] eink:border-[#141413] eink:bg-[#141413] eink:bg-none eink:text-[#F6F6F2] eink:shadow-none'
                : 'border border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.03] eink:text-[#4E4E4A] eink:hover:bg-[#F6F6F2] eink:hover:text-[#141413]'
            }`}
          >
            {activeLab === 'syscall' && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-lg p-px bg-gradient-to-r from-violet-400/80 via-blue-400/70 to-cyan-400/80 [-webkit-mask:linear-gradient(#fff_0_0)_content-box,linear-gradient(#fff_0_0)] [-webkit-mask-composite:xor] [mask-composite:exclude] eink:hidden"
              />
            )}
            <ShieldAlert className={`h-3.5 w-3.5 ${activeLab === 'syscall' ? 'text-violet-300 eink:text-[#F6F6F2]' : ''}`} aria-hidden="true" />
            <span>Lab 3: Ring 3 ↔ Ring 0 Syscall Tracer</span>
          </button>
          </div>
        </ScrollReveal>

        {activeLab === 'mmu' ? (
          <MemoryTranslatorLab />
        ) : activeLab === 'syscall' ? (
          <SyscallTracerLab />
        ) : (
        /* Lab 1 Container Card */
        <ScrollReveal delay={75}>
        <div className="mt-8 rounded-2xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:p-7 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
          {/* Lab Title & Playback Bar */}
          <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 lg:flex-row lg:items-center lg:justify-between eink:border-[rgba(20,20,19,0.22)]">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Cpu className="h-4 w-4 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                <h3 className="font-display text-lg font-semibold text-slate-50 sm:text-xl eink:text-[#141413]">
                  Lab 1: CPU Scheduler Visualizer
                </h3>
                <span className="font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
                  · {algorithm === 'eevdf' ? 'EEVDF Preemptive' : 'Round Robin (q=2ms)'}
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
                {sim.lastDecisionNote}
              </p>
            </div>

            {/* Playback Controls */}
            <div className="flex flex-wrap items-center gap-2">
              {!isPlaying ? (
                <button
                  type="button"
                  onClick={handleRunSimulation}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-all duration-200 hover:bg-cyan-400 hover:shadow-[0_0_20px_rgba(6,182,212,0.45)] whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B] eink:hover:shadow-none"
                >
                  <Play className="h-3.5 w-3.5 fill-slate-950 eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
                  <span>{sim.completed ? 'Replay Simulation' : 'Run Simulation'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handlePause}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413] eink:hover:bg-[#D4D4CE]"
                >
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Pause</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleStepForward}
                disabled={sim.completed}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#090D16]/90 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
              >
                <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Step Forward</span>
              </button>

              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#090D16]/90 px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          {/* Add Process Inline Form */}
          <form
            onSubmit={handleAddProcess}
            className="mt-5 rounded-xl border border-slate-800/80 bg-[#090D16]/75 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]"
          >
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
              <div className="flex-1 min-w-[160px]">
                <label
                  htmlFor="lab-proc-name"
                  className="block font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
                >
                  Process Name
                </label>
                <input
                  id="lab-proc-name"
                  type="text"
                  maxLength={14}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. net_worker"
                  className="mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:placeholder:text-[#7A7A74] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
                />
              </div>

              <div className="w-full sm:w-44">
                <label
                  htmlFor="lab-proc-burst"
                  className="flex items-center justify-between font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
                >
                  <span>Burst Time</span>
                  <span className="text-cyan-300 tabular-nums eink:text-[#141413] eink:font-semibold">{newBurst} ms</span>
                </label>
                <input
                  id="lab-proc-burst"
                  type="range"
                  min={1}
                  max={12}
                  step={1}
                  value={newBurst}
                  onChange={(e) => setNewBurst(Number(e.target.value))}
                  style={{
                    background: isEink
                      ? `linear-gradient(to right, #141413 0%, #141413 ${((newBurst - 1) / 11) * 100}%, rgba(20,20,19,0.22) ${((newBurst - 1) / 11) * 100}%, rgba(20,20,19,0.22) 100%)`
                      : `linear-gradient(to right, #06b6d4 0%, #06b6d4 ${((newBurst - 1) / 11) * 100}%, rgba(255,255,255,0.12) ${((newBurst - 1) / 11) * 100}%, rgba(255,255,255,0.12) 100%)`
                  }}
                  className="nexos-slider mt-3 w-full cursor-pointer"
                />
              </div>

              <div className="w-full lg:w-64">
                <label
                  htmlFor="lab-proc-nice"
                  className="block font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
                >
                  Priority / Weight (Nice)
                </label>
                <select
                  id="lab-proc-nice"
                  value={newNice}
                  onChange={(e) => setNewNice(Number(e.target.value))}
                  className="mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3 py-2 font-mono text-xs text-slate-100 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
                >
                  {NICE_PRESETS.map((preset) => (
                    <option key={preset.nice} value={preset.nice}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B]"
                >
                  <Plus className="h-3.5 w-3.5 eink:text-[#F6F6F2]" aria-hidden="true" />
                  <span>Add Process</span>
                </button>

                {processConfigs !== DEFAULT_PROCESSES && (
                  <button
                    type="button"
                    onClick={handleRestoreDefaults}
                    className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 font-mono text-xs text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#D4D4CE]"
                  >
                    Default 4
                  </button>
                )}
              </div>
            </div>

            {formError && (
              <p className="mt-2 font-mono text-xs text-rose-400 eink:text-[#141413] eink:font-semibold" role="alert">
                {formError}
              </p>
            )}
          </form>

          {/* Animated Gantt Chart Timeline */}
          <div className="mt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-400 eink:text-[#141413]" aria-hidden="true" />
                <span className="font-mono text-xs font-semibold text-slate-200 eink:text-[#141413]">
                  Live CPU Execution Timeline (Gantt Chart)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                <span>
                  Elapsed: <strong className="text-cyan-300 eink:text-[#141413]">{sim.tick} ms</strong> / {totalSlots} ms
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-amber-300 eink:text-[#141413]">
                  <ArrowRightLeft className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {algorithm === 'eevdf' ? '380 ns switch marker' : 'Context switch marker'}
                  </span>
                </span>
              </div>
            </div>

            {/* Horizontal Gantt Track */}
            <div className="mt-3 overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090D16] p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
              <div className="min-w-[600px]">
                {/* Process Color Legend */}
                <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1.5">
                  {processConfigs.map((proc) => {
                    const swatch = getEinkSwatch(proc.id);
                    return (
                      <div
                        key={proc.id}
                        className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 eink:text-[#141413]"
                      >
                        <span
                          className="inline-block h-2.5 w-2.5 rounded-sm eink:border eink:border-[#141413]"
                          style={{ backgroundColor: isEink ? swatch.bg : proc.color }}
                          aria-hidden="true"
                        />
                        <span className="font-medium text-slate-100 eink:text-[#141413]">{proc.name}</span>
                        <span className="text-slate-500 tabular-nums eink:text-[#4E4E4A]">({proc.burstMs}ms)</span>
                      </div>
                    );
                  })}
                </div>

                {/* Slot Grid */}
                <div
                  className="grid gap-1"
                  style={{
                    gridTemplateColumns: `repeat(${totalSlots}, minmax(28px, 1fr))`
                  }}
                >
                  {Array.from({ length: totalSlots }, (_, slotIdx) => {
                    const block = sim.timeline[slotIdx];
                    if (!block) {
                      const isNextTick = slotIdx === sim.tick && !sim.completed;
                      return (
                        <div
                          key={`empty-${slotIdx}`}
                          className={`relative flex h-14 flex-col items-center justify-center rounded-md border font-mono text-[10px] tabular-nums transition-colors ${
                            isNextTick
                              ? 'border-cyan-500/45 bg-cyan-500/5 text-cyan-400 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:font-bold'
                              : 'border-slate-800/70 bg-slate-900/40 text-slate-600 eink:border-[rgba(20,20,19,0.2)] eink:bg-[#EAEAE4] eink:text-[#4E4E4A]'
                          }`}
                        >
                          <span>{slotIdx}</span>
                        </div>
                      );
                    }

                    const swatch = getEinkSwatch(block.processId);

                    return (
                      <div
                        key={`tick-${block.tick}`}
                        title={`t=${block.tick}..${block.tick + 1}ms · ${block.processName} (PID ${block.pid})${block.contextSwitchBefore ? ` · Context Switch (${block.switchLabel})` : ''}`}
                        className="relative flex h-14 flex-col items-center justify-center rounded-md border px-0.5 text-center transition-all duration-200 animate-word-reveal"
                        style={
                          isEink
                            ? {
                                backgroundColor: swatch.bg,
                                borderColor: swatch.border
                              }
                            : {
                                backgroundColor: `${block.color}24`,
                                borderColor: `${block.color}85`
                              }
                        }
                      >
                        {block.contextSwitchBefore && (
                          <div
                            className="absolute -left-1.5 -top-3.5 z-10 flex flex-col items-center pointer-events-none"
                            aria-label={`Context switch ${block.switchLabel}`}
                          >
                            <span className="rounded bg-[#090D16] px-1 font-mono text-[9px] font-semibold text-amber-300 whitespace-nowrap border border-amber-400/50 eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413]">
                              {algorithm === 'eevdf' ? '380ns' : 'CS'}
                            </span>
                            <span className="h-14 w-[2px] bg-amber-400/80 eink:bg-[#141413]" />
                          </div>
                        )}

                        <span
                          className="w-full truncate font-mono text-[11px] font-semibold leading-tight"
                          style={{ color: isEink ? swatch.text : block.color }}
                        >
                          {block.processName}
                        </span>
                        <span
                          className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums"
                          style={isEink ? { color: swatch.subText } : undefined}
                        >
                          {block.tick}–{block.tick + 1}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Tick Axis Ruler */}
                <div
                  className="mt-2 grid gap-1 font-mono text-[10px] text-slate-500 tabular-nums eink:text-[#4E4E4A]"
                  style={{
                    gridTemplateColumns: `repeat(${totalSlots}, minmax(28px, 1fr))`
                  }}
                >
                  {Array.from({ length: totalSlots }, (_, idx) => (
                    <div key={`axis-${idx}`} className="text-left pl-0.5">
                      {idx}ms
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Live Process Queue & EEVDF Metrics Table */}
          <div className="mt-6 overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090D16]/85 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]">
            <table className="w-full min-w-[740px] border-collapse text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-slate-800/90 text-[11px] text-slate-400 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:text-[#4E4E4A]">
                  <th className="px-4 py-3 font-medium">Process</th>
                  <th className="px-3 py-3 font-medium">Nice / Weight</th>
                  <th className="px-3 py-3 font-medium">Burst / Rem</th>
                  {algorithm === 'eevdf' ? (
                    <>
                      <th className="px-3 py-3 font-medium text-cyan-300 eink:text-[#141413]">vruntime</th>
                      <th className="px-3 py-3 font-medium text-emerald-300 eink:text-[#141413]">Eligible Deadline</th>
                    </>
                  ) : (
                    <th className="px-3 py-3 font-medium text-emerald-300 eink:text-[#141413]">RR Queue Pos</th>
                  )}
                  <th className="px-3 py-3 font-medium">Wait / TAT</th>
                  <th className="px-3 py-3 font-medium">State</th>
                  <th className="px-4 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 eink:divide-[rgba(20,20,19,0.16)]">
                {sim.processes.map((proc) => {
                  const effectiveClock = proc.finishTick !== null ? proc.finishTick : sim.tick;
                  const waitMs = Math.max(0, effectiveClock - proc.executedMs);
                  const queuePos = sim.rrQueue.indexOf(proc.id);
                  const swatch = getEinkSwatch(proc.id);

                  return (
                    <tr
                      key={proc.id}
                      className={`transition-colors ${
                        proc.state === 'RUNNING'
                          ? 'bg-cyan-500/10 eink:bg-[#D4D4CE]'
                          : proc.state === 'COMPLETED'
                          ? 'bg-slate-900/35 text-slate-400 eink:bg-[#EAEAE4] eink:text-[#4E4E4A]'
                          : 'hover:bg-slate-900/40 eink:hover:bg-[#EAEAE4]'
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="inline-block h-3 w-1.5 rounded-sm shrink-0 eink:border eink:border-[#141413]"
                            style={{ backgroundColor: isEink ? swatch.bg : proc.color }}
                            aria-hidden="true"
                          />
                          <div>
                            <div className="font-semibold text-slate-100 eink:text-[#141413]">{proc.name}</div>
                            <div className="text-[10px] text-slate-500 tabular-nums eink:text-[#4E4E4A]">PID {proc.pid}</div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 text-slate-300 tabular-nums eink:text-[#4E4E4A]">
                        nice {proc.nice >= 0 ? `+${proc.nice}` : proc.nice} · w={proc.weight}
                      </td>

                      <td className="px-3 py-3 tabular-nums">
                        <div className="text-slate-200 eink:text-[#141413]">
                          {proc.executedMs}/{proc.burstMs} ms
                        </div>
                        <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-800 eink:border eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E1E1DC]">
                          <div
                            className="h-full transition-all duration-200"
                            style={{
                              width: `${Math.round((proc.executedMs / proc.burstMs) * 100)}%`,
                              backgroundColor: isEink ? swatch.bg : proc.color
                            }}
                          />
                        </div>
                      </td>

                      {algorithm === 'eevdf' ? (
                        <>
                          <td className="px-3 py-3 font-semibold text-cyan-300 tabular-nums eink:text-[#141413]">
                            {proc.vruntime.toFixed(2)} ms
                          </td>
                          <td className="px-3 py-3 tabular-nums">
                            <span className={proc.eligible ? 'font-semibold text-emerald-300 eink:text-[#141413]' : 'text-slate-400 eink:text-[#4E4E4A]'}>
                              {proc.remainingMs === 0 ? 'done' : `${proc.virtualDeadline.toFixed(2)} ms`}
                            </span>
                            {proc.remainingMs > 0 && (
                              <span className="ml-2 text-[10px] text-slate-500 eink:text-[#4E4E4A]">
                                ({proc.eligible ? 'eligible' : 'lag < 0'})
                              </span>
                            )}
                          </td>
                        </>
                      ) : (
                        <td className="px-3 py-3 text-emerald-300 tabular-nums eink:text-[#141413]">
                          {proc.remainingMs === 0
                            ? 'exited'
                            : queuePos === 0
                            ? `Head (q=${sim.rrQuantumRemaining}ms)`
                            : `#${queuePos + 1} in FIFO`}
                        </td>
                      )}

                      <td className="px-3 py-3 text-slate-300 tabular-nums eink:text-[#141413]">
                        {waitMs}ms / {proc.finishTick !== null ? `${proc.finishTick}ms` : '—'}
                      </td>

                      <td className="px-3 py-3">
                        <span
                          className={`text-[11px] font-semibold ${
                            proc.state === 'RUNNING'
                              ? 'text-cyan-300 eink:rounded eink:bg-[#141413] eink:px-1.5 eink:py-0.5 eink:text-[#F6F6F2]'
                              : proc.state === 'COMPLETED'
                              ? 'text-emerald-400 eink:text-[#4E4E4A]'
                              : proc.state === 'INELIGIBLE'
                              ? 'text-amber-300 eink:text-[#4E4E4A] eink:underline'
                              : 'text-slate-300 eink:text-[#141413]'
                          }`}
                        >
                          {proc.state}
                        </span>
                      </td>

                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveProcess(proc.id)}
                          disabled={processConfigs.length <= 2}
                          aria-label={`Remove ${proc.name}`}
                          className="inline-flex items-center justify-center rounded-md border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Live Summary Bar */}
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              {
                title: 'Total Context Switches',
                value: String(sim.contextSwitches),
                valueClass: 'text-cyan-300 eink:text-[#141413]',
                sub: `${sim.preemptions} preemptions · ${algorithm === 'eevdf' ? '380 ns each' : '1.2 µs each'}`,
                delay: 75 as RevealDelay
              },
              {
                title: 'Avg Waiting Time',
                value: `${metrics.avgWait.toFixed(2)} ms`,
                valueClass: 'text-slate-100 eink:text-[#141413]',
                sub: sim.completed ? 'Final queue wait' : 'Live runqueue wait',
                delay: 150 as RevealDelay
              },
              {
                title: 'Avg Turnaround Time',
                value: sim.tick === 0 ? '0.00 ms' : `${metrics.avgTurnaround.toFixed(2)} ms`,
                valueClass: 'text-slate-100 eink:text-[#141413]',
                sub: sim.completed ? 'Final completion' : 'Elapsed average',
                delay: 225 as RevealDelay
              },
              {
                title: 'CPU Utilization',
                value: `${metrics.cpuUtil.toFixed(2)}%`,
                valueClass: 'text-emerald-400 eink:text-[#141413]',
                sub: 'Net useful cycles after switch cost',
                delay: 300 as RevealDelay
              }
            ].map((card) => (
              <ScrollReveal key={card.title} delay={card.delay} className="h-full">
                <div className="h-full rounded-xl border border-slate-800/90 bg-[#090D16]/85 px-4 py-3 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  <div className="font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">{card.title}</div>
                  <div className={`mt-1 font-mono text-xl font-bold tabular-nums ${card.valueClass}`}>
                    {card.value}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums eink:text-[#4E4E4A]">
                    {card.sub}
                  </div>
                </div>
              </ScrollReveal>
            ))}
          </div>
        </div>
        </ScrollReveal>
        )}
      </div>
    </section>
  );
}
