import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  StepForward,
  Terminal,
  X
} from 'lucide-react';
import { WORKFLOW_STAGES, WorkflowStage } from '../data/nexosData';
import { KernelCodeBlock } from './KernelCodeBlock';
import { RevealDelay, ScrollReveal } from './ScrollReveal';
import { StageIcon } from './StageIcon';
import { useTheme } from '../context/ThemeContext';

interface WorkflowDiagramProps {
  selectedStageId: number;
  onSelectStage: (id: number) => void;
  simulationTrigger: number;
  highlightedPathStages: number[] | null;
  onRunCommandInShell: (cmd: string) => void;
}

interface NodePosition {
  id: number;
  cx: number;
  cy: number;
}

const CANVAS_W = 960;
const CANVAS_H = 786;
const NODE_W = 240;
const NODE_H = 68;

const NODE_POSITIONS: Record<number, NodePosition> = {
  1: { id: 1, cx: 150, cy: 52 },
  2: { id: 2, cx: 480, cy: 52 },
  3: { id: 3, cx: 810, cy: 52 },
  4: { id: 4, cx: 480, cy: 148 },
  5: { id: 5, cx: 810, cy: 148 },
  6: { id: 6, cx: 480, cy: 244 },
  7: { id: 7, cx: 480, cy: 338 },
  8: { id: 8, cx: 480, cy: 432 },
  9: { id: 9, cx: 150, cy: 542 },
  10: { id: 10, cx: 480, cy: 542 },
  11: { id: 11, cx: 810, cy: 542 },
  12: { id: 12, cx: 480, cy: 644 },
  13: { id: 13, cx: 480, cy: 738 }
};

interface ConnectorDef {
  id: string;
  from: number;
  to: number;
  d: string;
  reverseFlow?: boolean;
  label?: string;
}

const CONNECTORS: ConnectorDef[] = [
  { id: '1-2', from: 1, to: 2, d: 'M 270 52 L 354 52' },
  { id: '2-3', from: 2, to: 3, d: 'M 600 52 L 684 52' },
  { id: '2-4', from: 2, to: 4, d: 'M 480 86 L 480 108' },
  { id: '3-5', from: 3, to: 5, d: 'M 810 86 L 810 108' },
  // Bidirectional loop between Stage 4 and Stage 5
  { id: '4-5', from: 4, to: 5, d: 'M 600 139 L 684 139' },
  { id: '5-4', from: 5, to: 4, d: 'M 690 157 L 606 157', reverseFlow: true },
  { id: '4-6', from: 4, to: 6, d: 'M 480 182 L 480 204' },
  { id: '5-6', from: 5, to: 6, d: 'M 810 182 L 810 236 Q 810 244 802 244 L 606 244' },
  { id: '6-7', from: 6, to: 7, d: 'M 480 278 L 480 298' },
  { id: '7-8', from: 7, to: 8, d: 'M 480 372 L 480 392' },
  // Stage 8 branching to 9, 10, 11
  { id: '8-9', from: 8, to: 9, d: 'M 360 432 L 158 432 Q 150 432 150 440 L 150 502' },
  { id: '8-10', from: 8, to: 10, d: 'M 480 466 L 480 502' },
  { id: '8-11', from: 8, to: 11, d: 'M 600 432 L 802 432 Q 810 432 810 440 L 810 502' },
  // Stages 9, 10, 11 converging to 12
  { id: '9-12', from: 9, to: 12, d: 'M 150 576 L 150 636 Q 150 644 158 644 L 354 644' },
  { id: '10-12', from: 10, to: 12, d: 'M 480 576 L 480 604' },
  { id: '11-12', from: 11, to: 12, d: 'M 810 576 L 810 636 Q 810 644 802 644 L 606 644' },
  // Stage 12 to 13
  { id: '12-13', from: 12, to: 13, d: 'M 480 678 L 480 698' }
];

interface SimulationStep {
  activeStages: number[];
  activeConnectors: string[];
  caption: string;
}

const SIMULATION_STEPS: SimulationStep[] = [
  {
    activeStages: [1],
    activeConnectors: [],
    caption: 'Stage 1: Power rails stabilized; BSP #0 jumps to 0xFFFFFFF0.'
  },
  {
    activeStages: [2],
    activeConnectors: ['1-2'],
    caption: 'Stage 2: Firmware POST complete; NexBoot enables 64-bit Long Mode.'
  },
  {
    activeStages: [3],
    activeConnectors: ['2-3'],
    caption: 'Stage 3: ELF64 kernel and initrd streamed into higher-half RAM.'
  },
  {
    activeStages: [4],
    activeConnectors: ['2-4'],
    caption: 'Stage 4: kmain() initializes GDT, IDT, and buddy/slab allocators.'
  },
  {
    activeStages: [5],
    activeConnectors: ['3-5', '4-5'],
    caption: 'Stage 5: HAL probes PCIe, calibrates APIC/HPET, and wakes SMP cores.'
  },
  {
    activeStages: [4, 5],
    activeConnectors: ['4-5', '5-4'],
    caption: 'Stages 4 <-> 5: Bidirectional driver capability & IRQ handshake complete.'
  },
  {
    activeStages: [6],
    activeConnectors: ['4-6', '5-6'],
    caption: 'Stage 6: PID 1 nexinit drops to Ring 3 via iretq and spawns /bin/nexsh.'
  },
  {
    activeStages: [7],
    activeConnectors: ['6-7'],
    caption: 'Stage 7: Active NexOS>_ shell prompt mounted on /dev/tty0.'
  },
  {
    activeStages: [8],
    activeConnectors: ['7-8'],
    caption: 'Stage 8: Keyboard HID scan codes tokenized into user command syscall.'
  },
  {
    activeStages: [9, 10, 11],
    activeConnectors: ['8-9', '8-10', '8-11'],
    caption: 'Stages 9–11: Parallel dispatch across Process, Memory, and File System.'
  },
  {
    activeStages: [12],
    activeConnectors: ['9-12', '10-12', '11-12'],
    caption: 'Stage 12: Kernel Core & HAL arbitrate Ring 0 execution frame.'
  },
  {
    activeStages: [13],
    activeConnectors: ['12-13'],
    caption: 'Stage 13: Native silicon executes instructions and flushes output to TTY.'
  }
];

export function WorkflowDiagram({
  selectedStageId,
  onSelectStage,
  simulationTrigger,
  highlightedPathStages,
  onRunCommandInShell
}: WorkflowDiagramProps) {
  const [simStepIndex, setSimStepIndex] = useState<number>(-1);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simSpeedMs, setSimSpeedMs] = useState<number>(1150);
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<'overview' | 'source'>('overview');
  const prevTriggerRef = useRef(simulationTrigger);
  const { isEink } = useTheme();

  const selectedStage: WorkflowStage = useMemo(
    () => WORKFLOW_STAGES.find((s) => s.id === selectedStageId) ?? WORKFLOW_STAGES[0],
    [selectedStageId]
  );

  // Start simulation when Hero "Launch Interactive Boot" triggers
  useEffect(() => {
    if (simulationTrigger !== prevTriggerRef.current) {
      prevTriggerRef.current = simulationTrigger;
      setSimStepIndex(0);
      setIsSimulating(true);
      onSelectStage(SIMULATION_STEPS[0].activeStages[0]);
    }
  }, [simulationTrigger, onSelectStage]);

  // Step timer loop
  useEffect(() => {
    if (!isSimulating) return;
    const timer = window.setInterval(() => {
      setSimStepIndex((prev) => {
        const next = prev + 1;
        if (next >= SIMULATION_STEPS.length) {
          setIsSimulating(false);
          return prev;
        }
        onSelectStage(SIMULATION_STEPS[next].activeStages[0]);
        return next;
      });
    }, simSpeedMs);
    return () => window.clearInterval(timer);
  }, [isSimulating, simSpeedMs, onSelectStage]);

  const currentSimStep = simStepIndex >= 0 ? SIMULATION_STEPS[simStepIndex] : null;

  const visitedStages = useMemo(() => {
    const visited = new Set<number>();
    if (simStepIndex < 0) return visited;
    for (let i = 0; i <= simStepIndex; i++) {
      SIMULATION_STEPS[i].activeStages.forEach((id) => visited.add(id));
    }
    return visited;
  }, [simStepIndex]);

  const visitedConnectors = useMemo(() => {
    const visited = new Set<string>();
    if (simStepIndex < 0) return visited;
    for (let i = 0; i <= simStepIndex; i++) {
      SIMULATION_STEPS[i].activeConnectors.forEach((id) => visited.add(id));
    }
    return visited;
  }, [simStepIndex]);

  const handleToggleSimulation = () => {
    if (isSimulating) {
      setIsSimulating(false);
      return;
    }
    if (simStepIndex < 0 || simStepIndex >= SIMULATION_STEPS.length - 1) {
      setSimStepIndex(0);
      onSelectStage(SIMULATION_STEPS[0].activeStages[0]);
    }
    setIsSimulating(true);
  };

  const handleStepForward = () => {
    setIsSimulating(false);
    setSimStepIndex((prev) => {
      const next = prev < SIMULATION_STEPS.length - 1 ? prev + 1 : 0;
      onSelectStage(SIMULATION_STEPS[next].activeStages[0]);
      return next;
    });
  };

  const handleResetSimulation = () => {
    setIsSimulating(false);
    setSimStepIndex(-1);
    onSelectStage(1);
  };

  const handleNodeClick = (id: number) => {
    onSelectStage(id);
    setMobileDetailOpen(true);
  };

  const isStageActive = (id: number) => {
    if (currentSimStep?.activeStages.includes(id)) return true;
    if (highlightedPathStages?.includes(id)) return true;
    return false;
  };

  const isConnectorActive = (conn: ConnectorDef) => {
    if (currentSimStep?.activeConnectors.includes(conn.id)) return true;
    if (
      highlightedPathStages &&
      highlightedPathStages.includes(conn.from) &&
      highlightedPathStages.includes(conn.to)
    ) {
      return true;
    }
    return false;
  };

  const isConnectorVisited = (conn: ConnectorDef) => visitedConnectors.has(conn.id);

  const stageDetailContent = (
    <div className="flex h-full flex-col justify-between">
      <div className="space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800/80 pb-4 eink:border-[rgba(20,20,19,0.22)]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-cyan-400 eink:text-[#141413] eink:font-semibold">
              <span>Stage {String(selectedStage.id).padStart(2, '0')}</span>
              <span aria-hidden="true" className="text-slate-600 eink:text-[#4E4E4A]">·</span>
              <span className="text-slate-400 eink:text-[#4E4E4A]">{selectedStage.phase}</span>
            </div>
            <h3 className="mt-1.5 font-display text-xl font-semibold text-slate-50 eink:text-[#141413]">
              {selectedStage.title}
            </h3>
            <p className="mt-0.5 font-mono text-xs text-emerald-400 eink:text-[#4E4E4A]">
              {selectedStage.subtitle}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]">
            <StageIcon iconKey={selectedStage.iconKey} className="w-5 h-5" />
          </div>
        </div>

        {/* Inspector View Tabs */}
        <div
          role="tablist"
          aria-label="Stage detail tabs"
          className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800/90 bg-[#090D16] p-1 eink:border-[rgba(20,20,19,0.25)] eink:bg-[#E1E1DC]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'overview'}
            onClick={() => setInspectorTab('overview')}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              inspectorTab === 'overview'
                ? 'bg-slate-800 text-cyan-300 shadow-sm eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none'
                : 'text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
            }`}
          >
            Overview &amp; Metrics
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === 'source'}
            onClick={() => setInspectorTab('source')}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              inspectorTab === 'source'
                ? 'bg-slate-800 text-cyan-300 shadow-sm eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none'
                : 'text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
            }`}
          >
            Kernel Source (C / ASM)
          </button>
        </div>

        {inspectorTab === 'overview' ? (
          <>
            {/* Key technical telemetry row */}
            <div className="grid grid-cols-3 gap-3 border-b border-slate-800/80 pb-4 eink:border-[rgba(20,20,19,0.22)]">
              <div>
                <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Privilege</div>
                <div className="mt-1 font-mono text-xs font-medium text-slate-100 tabular-nums eink:text-[#141413] eink:font-semibold">
                  {selectedStage.ring}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Base / Vector</div>
                <div className="mt-1 font-mono text-xs font-medium text-cyan-300 truncate tabular-nums eink:text-[#141413] eink:font-semibold">
                  {selectedStage.memoryAddress}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Stage Latency</div>
                <div className="mt-1 font-mono text-xs font-medium text-emerald-300 tabular-nums eink:text-[#141413] eink:font-semibold">
                  {selectedStage.avgLatency}
                </div>
              </div>
            </div>

            <p className="text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
              {selectedStage.summary}
            </p>

            {/* Operations list */}
            <div>
              <h4 className="text-xs font-semibold tracking-wide text-slate-200 eink:text-[#141413]">
                Execution Operations
              </h4>
              <ul className="mt-2.5 space-y-2">
                {selectedStage.operations.map((op, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-xs leading-relaxed text-slate-300 eink:text-[#141413]">
                    <span className="mt-0.5 font-mono text-[11px] text-cyan-400 tabular-nums eink:text-[#141413] eink:font-bold">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span>{op}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Kernel structures */}
            <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800/90 bg-[#090D16]/75 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
              {selectedStage.structures.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-4 px-3.5 py-2 text-xs"
                >
                  <span className="text-slate-400 eink:text-[#4E4E4A]">{item.label}</span>
                  <span className="font-mono text-slate-100 eink:text-[#141413] eink:font-semibold">{item.value}</span>
                </div>
              ))}
            </div>

            {/* Boot Log line */}
            <div className="rounded-lg border border-slate-800 bg-[#070A11] p-3 eink:border-[rgba(20,20,19,0.25)] eink:bg-[#E5E5DF]">
              <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Kernel Trace Output</div>
              <code className="mt-1 block font-mono text-xs leading-relaxed text-emerald-300 eink:text-[#141413] eink:font-semibold">
                {selectedStage.bootLog}
              </code>
            </div>
          </>
        ) : (
          <KernelCodeBlock preview={selectedStage.codePreview} />
        )}
      </div>

      {/* Stage Navigation & Quick Action */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4 eink:border-[rgba(20,20,19,0.22)]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={selectedStage.id <= 1}
            onClick={() => onSelectStage(Math.max(1, selectedStage.id - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#E1E1DC]"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            disabled={selectedStage.id >= 13}
            onClick={() => onSelectStage(Math.min(13, selectedStage.id + 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#E1E1DC]"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {selectedStage.suggestedCommand && (
          <button
            type="button"
            onClick={() => onRunCommandInShell(selectedStage.suggestedCommand!)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 font-mono text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B]"
          >
            <Terminal className="w-3.5 h-3.5 eink:text-[#F6F6F2]" />
            <span>Run {selectedStage.suggestedCommand}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <section id="architecture" className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8] eink:transition-colors eink:duration-200">
      {/* Centered Cyan to Emerald Circuit Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 h-[620px] w-[980px] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 42% 48%, rgba(6,182,212,0.09) 0%, rgba(16,185,129,0.09) 55%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        {/* Section header + Simulation toolbar */}
        <ScrollReveal>
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">
                13-Stage Execution Topology · Interactive Node Graph
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-3xl eink:text-[#141413]">
                NexOS Operating System Workflow
              </h2>
              <p className="mt-2.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                Select any node to inspect registers, memory segments, and kernel operations—or run the
                step-by-step boot sequence to watch control flow across all 13 stages.
              </p>
            </div>

          {/* Simulation controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleToggleSimulation}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] ${
                isSimulating
                  ? 'border border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413] eink:hover:bg-[#D4D4CE]'
                  : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400 eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B]'
              }`}
            >
              {isSimulating ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pause Boot Sequence</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
                  <span>Simulate Boot Sequence</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleStepForward}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] px-3.5 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
            >
              <StepForward className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
              <span>Step</span>
            </button>

            <button
              type="button"
              onClick={handleResetSimulation}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111827] px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset</span>
            </button>

            <div className="flex items-center rounded-lg border border-slate-800 bg-[#0D1321] p-1 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E1E1DC]">
              {[
                { label: '1x', ms: 1150 },
                { label: '2x', ms: 600 }
              ].map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setSimSpeedMs(opt.ms)}
                  className={`rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors cursor-pointer ${
                    simSpeedMs === opt.ms
                      ? 'bg-slate-800 text-cyan-300 eink:bg-[#141413] eink:text-[#F6F6F2]'
                      : 'text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            </div>
          </div>
        </ScrollReveal>

        {/* Live simulation status strip (only shows contextual trace when running or stepped) */}
        <div className="mt-6 flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] px-4 py-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:flex-row sm:items-center sm:justify-between eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-xs font-semibold text-cyan-400 shrink-0 eink:text-[#141413]">
              {currentSimStep
                ? `Step ${String(simStepIndex + 1).padStart(2, '0')}/${SIMULATION_STEPS.length}`
                : 'Ready'}
            </span>
            <span className="truncate font-mono text-xs text-slate-200 eink:text-[#141413]">
              {currentSimStep
                ? currentSimStep.caption
                : 'Click any node in the graph or press Simulate Boot Sequence to trace the 13-stage OS flow.'}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0 font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
            <span className="inline-flex items-center gap-1.5">
              <ArrowLeftRight className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" />
              <span>Stages 4 &lt;-&gt; 5 Loop</span>
            </span>
            <span aria-hidden="true" className="text-slate-700 eink:text-[#4E4E4A]">·</span>
            <span>3-Way Syscall Fan-Out</span>
          </div>
        </div>

        {/* Main 2-column workspace: Graph Left + Inspector Right */}
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Interactive Graph Viewport */}
          <div className="lg:col-span-8 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:p-5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
            {/* Desktop & Tablet Exact Topology Canvas */}
            <div className="hidden md:block relative mx-auto w-full max-w-[960px] aspect-[960/786]">
              {/* SVG Data-Flow Connector Layer */}
              <svg
                viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id="arrow-idle"
                    viewBox="0 0 10 10"
                    refX="7"
                    refY="5"
                    markerWidth="5.5"
                    markerHeight="5.5"
                    orient="auto"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={isEink ? '#8C8C87' : '#475569'} />
                  </marker>
                  <marker
                    id="arrow-active"
                    viewBox="0 0 10 10"
                    refX="7"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={isEink ? '#141413' : '#06B6D4'} />
                  </marker>
                  <marker
                    id="arrow-visited"
                    viewBox="0 0 10 10"
                    refX="7"
                    refY="5"
                    markerWidth="5.5"
                    markerHeight="5.5"
                    orient="auto"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={isEink ? '#4E4E4A' : '#10B981'} />
                  </marker>
                </defs>

                {CONNECTORS.map((conn) => {
                  const active = isConnectorActive(conn);
                  const visited = isConnectorVisited(conn);

                  return (
                    <g key={conn.id}>
                      {/* Base static conduit */}
                      <path
                        d={conn.d}
                        fill="none"
                        stroke={
                          isEink
                            ? active
                              ? '#141413'
                              : visited
                                ? '#8C8C87'
                                : '#D4D4CE'
                            : active
                              ? '#0891B2'
                              : visited
                                ? '#059669'
                                : '#1E293B'
                        }
                        strokeWidth={active ? 2.6 : 2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />

                      {/* Animated data packet flow */}
                      <path
                        d={conn.d}
                        fill="none"
                        stroke={
                          isEink
                            ? active
                              ? '#141413'
                              : visited
                                ? '#4E4E4A'
                                : '#8C8C87'
                            : active
                              ? '#22D3EE'
                              : visited
                                ? '#10B981'
                                : '#475569'
                        }
                        strokeWidth={active ? 2.6 : 1.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        markerEnd={
                          active
                            ? 'url(#arrow-active)'
                            : visited
                              ? 'url(#arrow-visited)'
                              : 'url(#arrow-idle)'
                        }
                        className={
                          active
                            ? conn.reverseFlow
                              ? 'animate-flow-dash'
                              : 'animate-flow-dash'
                            : 'animate-flow-dash-slow opacity-55'
                        }
                      />
                    </g>
                  );
                })}
              </svg>

              {/* Interactive Node Cards */}
              {WORKFLOW_STAGES.map((stage, idx) => {
                const pos = NODE_POSITIONS[stage.id];
                const leftPct = ((pos.cx - NODE_W / 2) / CANVAS_W) * 100;
                const topPct = ((pos.cy - NODE_H / 2) / CANVAS_H) * 100;
                const widthPct = (NODE_W / CANVAS_W) * 100;
                const heightPct = (NODE_H / CANVAS_H) * 100;

                const selected = stage.id === selectedStageId;
                const active = isStageActive(stage.id);
                const visited = visitedStages.has(stage.id);
                const isPromptNode = stage.id === 7;
                const staggerDelays: RevealDelay[] = [75, 150, 225, 300];

                return (
                  <ScrollReveal
                    key={stage.id}
                    delay={staggerDelays[idx % 4]}
                    className="absolute"
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleNodeClick(stage.id)}
                      aria-pressed={selected}
                      className={`group relative flex h-full w-full items-center gap-3 rounded-xl border px-3.5 text-left transition-all duration-150 cursor-pointer shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] ${
                        active
                          ? 'border-transparent bg-[#102033]/95 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16),0_0_26px_rgba(6,182,212,0.22),0_0_18px_rgba(16,185,129,0.14)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                          : selected
                            ? 'border-transparent bg-[#111C2D]/95 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_0_20px_rgba(6,182,212,0.16)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:shadow-[2px_2px_0px_#141413]'
                            : isPromptNode
                              ? 'border-emerald-500/50 bg-[#0B1C1E] hover:border-transparent eink:border-[rgba(20,20,19,0.45)] eink:bg-[#EAEAE4] eink:shadow-none eink:hover:border-[#141413]'
                              : visited
                                ? 'border-emerald-500/45 bg-[#101A29] hover:border-transparent eink:border-[rgba(20,20,19,0.45)] eink:bg-[#EAEAE4] eink:shadow-none eink:hover:border-[#141413]'
                                : 'border-white/[0.08] bg-[#0D1322]/95 hover:border-transparent hover:bg-[#131E31] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:shadow-none eink:hover:border-[#141413] eink:hover:bg-[#EAEAE4]'
                      }`}
                    >
                      {/* Cyan-to-Emerald Gradient Border Highlight (Active / Selected / Hover) */}
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute -inset-px rounded-xl p-px bg-gradient-to-r from-cyan-400/85 via-teal-400/75 to-emerald-400/85 [-webkit-mask:linear-gradient(#fff_0_0)_content-box,linear-gradient(#fff_0_0)] [-webkit-mask-composite:xor] [mask-composite:exclude] transition-opacity duration-200 eink:hidden ${
                          active || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                      />
                      {/* Soft Top-Edge Specular Shine */}
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-cyan-200/80 to-emerald-300/75 transition-opacity duration-200 eink:hidden ${
                          active || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                      />

                      {/* Stage Index Marker */}
                      <span
                        className={`absolute -top-2 -left-2 flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[10px] font-bold tabular-nums ${
                          active
                            ? 'border-cyan-300 bg-cyan-400 text-slate-950 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                            : visited
                              ? 'border-emerald-400 bg-emerald-500 text-slate-950 eink:border-[#141413] eink:bg-[#4E4E4A] eink:text-[#F6F6F2]'
                              : selected
                                ? 'border-cyan-400 bg-[#090D16] text-cyan-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                                : 'border-slate-600 bg-[#090D16] text-slate-300 eink:border-[rgba(20,20,19,0.45)] eink:bg-[#F6F6F2] eink:text-[#141413]'
                        }`}
                      >
                        {stage.id}
                      </span>

                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                          active
                            ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                            : isPromptNode
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#D4D4CE] eink:text-[#141413]'
                              : visited
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#D4D4CE] eink:text-[#141413]'
                                : 'border-slate-700/70 bg-slate-900/90 text-cyan-400 group-hover:text-cyan-300 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:text-[#141413] eink:group-hover:text-[#141413]'
                        }`}
                      >
                        <StageIcon iconKey={stage.iconKey} className="w-4 h-4" />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div
                          className={`truncate text-[13px] font-semibold leading-tight ${
                            isPromptNode
                              ? 'font-mono text-base text-emerald-300 eink:text-[#141413]'
                              : 'text-slate-100 eink:text-[#141413]'
                          }`}
                        >
                          {stage.title}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                          {stage.subtitle}
                        </div>
                      </div>
                    </button>
                  </ScrollReveal>
                );
              })}
            </div>

            {/* Mobile Responsive Vertical Flow with Connecting Lines (< md) */}
            <div className="md:hidden">
              {WORKFLOW_STAGES.map((stage, idx) => {
                const selected = stage.id === selectedStageId;
                const active = isStageActive(stage.id);
                const visited = visitedStages.has(stage.id);
                const isParallelBranch = stage.id >= 9 && stage.id <= 11;
                const showConnectorAfter = idx < WORKFLOW_STAGES.length - 1;
                const nextStage = WORKFLOW_STAGES[idx + 1];
                const connectorActive =
                  active ||
                  visited ||
                  (nextStage && (isStageActive(nextStage.id) || visitedStages.has(nextStage.id)));
                const staggerDelays: RevealDelay[] = [75, 150, 225, 300];

                return (
                  <div key={stage.id}>
                    {stage.id === 9 && (
                      <div className="mb-2 flex items-center justify-center gap-2 font-mono text-[11px] text-cyan-400 eink:text-[#141413] eink:font-semibold">
                        <span>3-Way Syscall Dispatch (Stages 9–11)</span>
                      </div>
                    )}

                    <ScrollReveal delay={staggerDelays[idx % 4]} className={isParallelBranch ? 'mx-2' : ''}>
                      <button
                        type="button"
                        onClick={() => handleNodeClick(stage.id)}
                        className={`group relative flex w-full items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition-all duration-150 cursor-pointer ${
                          active
                            ? 'border-transparent bg-[#102033] shadow-[0_0_20px_rgba(6,182,212,0.18)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                            : selected
                              ? 'border-transparent bg-[#111C2D] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:shadow-[2px_2px_0px_#141413]'
                              : visited
                                ? 'border-emerald-500/45 bg-[#101A29] hover:border-transparent eink:border-[rgba(20,20,19,0.4)] eink:bg-[#EAEAE4] eink:hover:border-[#141413]'
                                : 'border-slate-800 bg-[#111827] hover:border-transparent eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:hover:border-[#141413]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute -inset-px rounded-xl p-px bg-gradient-to-r from-cyan-400/80 via-teal-400/70 to-emerald-400/80 [-webkit-mask:linear-gradient(#fff_0_0)_content-box,linear-gradient(#fff_0_0)] [-webkit-mask-composite:xor] [mask-composite:exclude] transition-opacity duration-200 eink:hidden ${
                            active || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        />
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-cyan-200/75 to-emerald-300/70 transition-opacity duration-200 eink:hidden ${
                            active || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        />
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold tabular-nums ${
                              active
                                ? 'bg-cyan-400 text-slate-950 eink:bg-[#141413] eink:text-[#F6F6F2]'
                                : visited
                                  ? 'bg-emerald-500 text-slate-950 eink:bg-[#4E4E4A] eink:text-[#F6F6F2]'
                                  : 'bg-slate-800 text-slate-200 eink:border eink:border-[rgba(20,20,19,0.3)] eink:bg-[#E1E1DC] eink:text-[#141413]'
                            }`}
                          >
                            {stage.id}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-100 eink:text-[#141413]">
                              {stage.title}
                            </div>
                            <div className="truncate font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
                              {stage.subtitle}
                            </div>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 shrink-0 text-slate-400 eink:text-[#141413]" />
                      </button>
                    </ScrollReveal>

                    {showConnectorAfter && (
                      <div className="flex flex-col items-center py-1" aria-hidden="true">
                        <div
                          className={`h-3.5 w-[2px] ${
                            connectorActive ? 'bg-cyan-400/70 eink:bg-[#141413]' : 'bg-slate-700 eink:bg-[rgba(20,20,19,0.28)]'
                          }`}
                        />
                        {stage.id === 4 ? (
                          <div className="my-0.5 flex items-center gap-1.5 font-mono text-[10px] text-cyan-400 eink:text-[#141413]">
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                            <span>Bidirectional Loop</span>
                          </div>
                        ) : (
                          <ArrowDown
                            className={`w-3.5 h-3.5 -mt-1 ${
                              connectorActive ? 'text-cyan-400 eink:text-[#141413]' : 'text-slate-600 eink:text-[#8C8C87]'
                            }`}
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Desktop Side Detail Inspector */}
          <ScrollReveal delay={150} className="hidden lg:block lg:col-span-4 min-w-0">
            <aside
              aria-label="Selected Stage Inspector"
              className="min-w-0 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-6 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none"
            >
              {stageDetailContent}
            </aside>
          </ScrollReveal>
        </div>

        {/* Tablet/Mobile Detail Drawer when a node is clicked */}
        {mobileDetailOpen && (
          <div
            className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs lg:hidden eink:bg-[#141413]/40 eink:backdrop-blur-none"
            role="dialog"
            aria-modal="true"
            aria-label={`Stage ${selectedStage.id} Details`}
            onClick={() => setMobileDetailOpen(false)}
          >
            <div
              className="relative h-full w-full max-w-md overflow-y-auto border border-slate-800 bg-[#111827] p-6 shadow-2xl eink:border-l-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:shadow-none"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-4 flex items-center justify-between border-b border-slate-800 pb-3 eink:border-[rgba(20,20,19,0.22)]">
                <span className="font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">Stage Inspector</span>
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:text-white cursor-pointer eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
                  aria-label="Close stage inspector"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {stageDetailContent}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
