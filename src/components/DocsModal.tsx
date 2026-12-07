import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Cpu,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Layers,
  Play,
  Star,
  Terminal,
  X
} from 'lucide-react';
import { WORKFLOW_STAGES } from '../data/nexosData';

interface DocsModalProps {
  open: boolean;
  onClose: () => void;
  onTestInTerminal: (cmd: string) => void;
  onInspectStage?: (stageId: number) => void;
}

type DocTabId = 'architecture' | 'lifecycle' | 'shell' | 'source';

const TABS: { id: DocTabId; label: string; subtitle: string; icon: 'layers' | 'cpu' | 'terminal' | 'git' }[] = [
  { id: 'architecture', label: 'Kernel Architecture', subtitle: 'Rings, PML4 & EEVDF', icon: 'layers' },
  { id: 'lifecycle', label: '13-Stage Boot Lifecycle', subtitle: 'Reset to Silicon', icon: 'cpu' },
  { id: 'shell', label: 'nexsh Shell Guide', subtitle: 'Pipes, Chains & Cmds', icon: 'terminal' },
  { id: 'source', label: 'Source Tree & Build Guide', subtitle: 'Repo & QEMU ISO', icon: 'git' }
];

const SHELL_CHEATSHEET = [
  {
    id: 'boot-trace',
    category: 'Boot Diagnostics',
    command: 'boot --trace',
    description: 'Streams live Stages 1–7 kernel logs and highlights nodes in the diagram.'
  },
  {
    id: 'ps-aux',
    category: 'Process Manager',
    command: 'ps aux',
    description: 'Lists active Ring 0 and Ring 3 tasks on the EEVDF scheduler runqueue.'
  },
  {
    id: 'free-m',
    category: 'Memory Manager',
    command: 'free -m',
    description: 'Reports Kernel Space, User Space, Slab, and Buddy frame memory in MiB.'
  },
  {
    id: 'ls-la',
    category: 'NexFS File System',
    command: 'ls -la',
    description: 'Displays long permissions, owners, byte sizes, and hidden dotfiles.'
  },
  {
    id: 'pipe',
    category: 'Pipes (|)',
    command: 'cat readme.txt | grep Stage | wc -l',
    description: 'Chains stdout between POSIX commands to filter and count matching lines.'
  },
  {
    id: 'redirect',
    category: 'Redirection (>)',
    command: 'echo "sched.policy=eevdf" > sys.conf && cat sys.conf',
    description: 'Writes command stdout directly into a persistent VFS file (> or >>).'
  },
  {
    id: 'chaining',
    category: 'Chaining (&&)',
    command: 'mkdir projects && cd projects && touch kernel.c && gcc kernel.c -o kernel',
    description: 'Executes sequential steps in order, propagating cwd and VFS state.'
  }
];

const REPO_TREE = [
  { path: '/boot', role: 'NexBoot stage-2 UEFI loader, Multiboot2 header & Long Mode trampoline' },
  { path: '/kernel', role: 'Core kmain(), GDT/IDT setup, EEVDF preemptive scheduler & syscall ABI' },
  { path: '/mm', role: '4-level PML4 virtual memory manager, CoW handler, buddy & slab allocators' },
  { path: '/fs', role: 'Unified VFS layer, NexFS v2 B+Tree extents, WAL journal, procfs & devfs' },
  { path: '/drivers', role: 'Hardware Abstraction Layer (HAL): APIC/SMP, PCIe, NVMe, HID & framebuffer' },
  { path: '/nexsh', role: 'Ring 3 POSIX-compatible interactive shell (/bin/nexsh) & coreutils' },
  { path: 'Makefile', role: 'Freestanding clang-19 / lld cross-build pipeline generating nexos.iso' }
];

const BUILD_SCRIPT = `git clone https://github.com/nexos-kernel/nexos-core.git
cd nexos-core
make all && qemu-system-x86_64 -cdrom nexos.iso`;

function TabIcon({ kind, className }: { kind: 'layers' | 'cpu' | 'terminal' | 'git'; className?: string }) {
  switch (kind) {
    case 'layers':
      return <Layers className={className} />;
    case 'cpu':
      return <Cpu className={className} />;
    case 'terminal':
      return <Terminal className={className} />;
    case 'git':
      return <FolderGit2 className={className} />;
  }
}

export function DocsModal({
  open,
  onClose,
  onTestInTerminal,
  onInspectStage
}: DocsModalProps) {
  const [activeTab, setActiveTab] = useState<DocTabId>('architecture');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [starred, setStarred] = useState<boolean>(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard fallback ignored safely
    }
  };

  const handleRunInTerminal = (cmd: string) => {
    onClose();
    onTestInTerminal(cmd);
  };

  const handleInspectLifecycleStage = (stageId: number) => {
    if (onInspectStage) {
      onClose();
      onInspectStage(stageId);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-5 eink:bg-[#141413]/40 eink:backdrop-blur-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="docs-modal-title"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-cyan-500/30 bg-[#0B1120]/95 backdrop-blur-xl shadow-[0_0_55px_rgba(6,182,212,0.18)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:shadow-[4px_4px_0px_#141413] eink:backdrop-blur-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-col gap-3 border-b border-slate-800/90 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="docs-modal-title" className="font-display text-lg font-bold text-slate-50 sm:text-xl eink:text-[#141413]">
                NexOS v2.4.0-amd64 Documentation
              </h2>
              <span className="inline-flex items-center gap-1.5 font-mono text-xs text-cyan-300 eink:text-[#4E4E4A]">
                <GitBranch className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                <span>github.com/nexos-kernel/nexos-core</span>
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400 eink:text-[#4E4E4A]">
              Modular Kernel Architecture · 13-Stage Lifecycle Reference · Interactive Shell &amp; Build Guide
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-end sm:self-center shrink-0">
            <button
              type="button"
              onClick={() => setStarred((s) => !s)}
              aria-pressed={starred}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                starred
                  ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                  : 'border-slate-700/90 bg-slate-900/80 text-slate-200 hover:border-cyan-500/50 hover:text-cyan-200 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]'
              }`}
            >
              <Star
                className={`w-3.5 h-3.5 ${
                  starred
                    ? 'fill-amber-400 text-amber-400 eink:fill-[#F6F6F2] eink:text-[#F6F6F2]'
                    : 'text-amber-400 eink:text-[#141413]'
                }`}
                aria-hidden="true"
              />
              <span>Star {starred ? '1,201' : '1.2k'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-800 bg-slate-900/80 p-2 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-400 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8] eink:focus-visible:outline-[#141413]"
              aria-label="Close documentation modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Horizontal Tab Bar */}
        <div
          role="tablist"
          aria-label="Documentation Sections"
          className="flex gap-1.5 overflow-x-auto border-b border-slate-800/80 bg-[#090D16]/70 px-4 py-2.5 md:hidden eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]"
        >
          {TABS.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border border-cyan-500/45 bg-cyan-500/15 text-cyan-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                    : 'border border-transparent text-slate-400 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:text-[#141413]'
                }`}
              >
                <TabIcon kind={tab.icon} className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body: Desktop Sidebar + Content Viewport */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Desktop Left Sidebar */}
          <aside
            role="tablist"
            aria-label="Documentation Sections"
            className="hidden w-64 shrink-0 flex-col gap-1.5 border-r border-slate-800/80 bg-[#080C17]/75 p-4 md:flex eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]"
          >
            {TABS.map((tab) => {
              const active = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-cyan-500/45 bg-cyan-500/10 text-slate-50 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[2px_2px_0px_#141413]'
                      : 'border-transparent text-slate-400 hover:bg-slate-900/60 hover:text-slate-200 eink:text-[#4E4E4A] eink:hover:bg-[#ECECE8] eink:hover:text-[#141413]'
                  }`}
                >
                  <TabIcon
                    kind={tab.icon}
                    className={`mt-0.5 w-4 h-4 shrink-0 ${
                      active
                        ? 'text-cyan-400 eink:text-[#141413]'
                        : 'text-slate-500 eink:text-[#4E4E4A]'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-snug">{tab.label}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">{tab.subtitle}</div>
                  </div>
                </button>
              );
            })}

            <div className="mt-auto rounded-lg border border-slate-800/80 bg-[#090D16]/80 p-3 text-[11px] text-slate-400 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:text-[#4E4E4A]">
              <div className="font-mono text-cyan-300 eink:font-semibold eink:text-[#141413]">NexOS v2.4.0-amd64</div>
              <div className="mt-1">Apache-2.0 · Freestanding ELF64</div>
            </div>
          </aside>

          {/* Main Tab Content */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-7">
            {activeTab === 'architecture' && (
              <div className="space-y-6">
                <div>
                  <div className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">01 · Core System Design</div>
                  <h3 className="mt-1 font-display text-xl font-bold tracking-[-0.02em] text-slate-50 eink:text-[#141413]">
                    Modular Kernel Architecture
                  </h3>
                  <p className="mt-2 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                    NexOS combines a fast, non-blocking Ring 0 micro-core with cleanly isolated
                    subsystems for scheduling, virtual memory, and storage. Hardware drivers execute
                    through a portable Hardware Abstraction Layer (HAL) so upper kernel logic stays
                    independent of x86_64 or RISC-V silicon specifics.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-800/90 bg-[#090D16]/80 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                    <div className="font-mono text-xs font-semibold text-cyan-300 eink:text-[#141413]">
                      Ring 0 / Ring 3 Privilege Isolation
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300 eink:text-[#4E4E4A]">
                      Userland applications and <code className="text-emerald-300 eink:font-semibold eink:text-[#141413]">/bin/nexsh</code> run
                      at CPL=3. Transitions into kernel services occur strictly through{' '}
                      <code className="text-cyan-200 eink:font-semibold eink:text-[#141413]">IA32_LSTAR</code> <code className="text-cyan-200 eink:font-semibold eink:text-[#141413]">SYSCALL/SYSRET</code>{' '}
                      gates with SMEP and SMAP hardware enforcement.
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-800/90 bg-[#090D16]/80 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                    <div className="font-mono text-xs font-semibold text-emerald-300 eink:text-[#141413]">
                      4-Level PML4 Virtual Memory Paging
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300 eink:text-[#4E4E4A]">
                      Each process owns an isolated 4-level page directory (CR3) supporting 4 KiB
                      demand-paged frames, Copy-on-Write <code className="text-emerald-300 eink:font-semibold eink:text-[#141413]">fork()</code>,
                      and 2 MiB huge-page mappings above the higher-half split (<code className="text-cyan-200 eink:font-semibold eink:text-[#141413]">0xFFFFFFFF80000000</code>).
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-800/90 bg-[#090D16]/80 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                    <div className="font-mono text-xs font-semibold text-cyan-300 eink:text-[#141413]">
                      EEVDF Preemptive Scheduler (380 ns)
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300 eink:text-[#4E4E4A]">
                      Per-CPU red-black runqueues select runnable tasks by earliest eligible virtual
                      deadline, delivering 380 ns Ring 0 context switches with lazy XSAVE FPU/AVX
                      state preservation and lockless SMP work stealing.
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-800/90 bg-[#090D16]/80 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                    <div className="font-mono text-xs font-semibold text-emerald-300 eink:text-[#141413]">
                      Hardware Abstraction Layer (HAL)
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300 eink:text-[#4E4E4A]">
                      Encapsulates Local/IO APIC interrupt routing, HPET/TSC timer calibration, PCIe
                      BDF enumeration, and NVMe MSI-X DMA queues behind deterministic capability
                      interfaces.
                    </p>
                  </div>
                </div>

                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-[#090D16]/75 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  <div className="flex items-center justify-between px-4 py-2.5 text-xs">
                    <span className="font-mono text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">0x0000000000400000</span>
                    <span className="text-slate-300 eink:text-[#4E4E4A]">User ELF .text / Heap (Ring 3, NX enforced)</span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5 text-xs">
                    <span className="font-mono text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">0xFFFF800000000000</span>
                    <span className="text-slate-300 eink:text-[#4E4E4A]">Higher-Half Direct Physical Memory Map</span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5 text-xs">
                    <span className="font-mono text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">0xFFFFFFFF80000000</span>
                    <span className="text-slate-300 eink:text-[#4E4E4A]">NexOS Kernel ELF64 Image, Slab Pools &amp; HAL</span>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'lifecycle' && (
              <div className="space-y-5">
                <div>
                  <div className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">02 · Boot-to-Execution Reference</div>
                  <h3 className="mt-1 font-display text-xl font-bold tracking-[-0.02em] text-slate-50 eink:text-[#141413]">
                    13-Stage Boot &amp; Execution Lifecycle
                  </h3>
                  <p className="mt-1.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                    Complete chronological reference of all 13 stages, including the bidirectional
                    Kernel-Hardware initialization loop (Stages 4 &lt;-&gt; 5) and 3-way command dispatch (Stages 9–11).
                  </p>
                </div>

                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/90 bg-[#090D16]/85 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  {WORKFLOW_STAGES.map((stage) => (
                    <div
                      key={stage.id}
                      className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-cyan-400 tabular-nums eink:text-[#141413]">
                            Stage {String(stage.id).padStart(2, '0')}
                          </span>
                          <span className="text-sm font-semibold text-slate-100 eink:text-[#141413]">
                            {stage.title}
                            {stage.bidirectionalWith ? ' <-> Stage 5' : ''}
                          </span>
                          <span className="font-mono text-[11px] text-emerald-400 eink:text-[#4E4E4A]">
                            ({stage.subtitle})
                          </span>
                        </div>
                        <p className="max-w-2xl text-xs leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">{stage.summary}</p>
                        <div className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                          {stage.ring} · {stage.memoryAddress} · {stage.avgLatency}
                        </div>
                      </div>

                      {onInspectStage && (
                        <button
                          type="button"
                          onClick={() => handleInspectLifecycleStage(stage.id)}
                          className="inline-flex items-center gap-1 self-start rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-[11px] font-medium text-cyan-300 transition-colors hover:border-cyan-500/50 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
                        >
                          <span>Inspect</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === 'shell' && (
              <div className="space-y-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400 eink:text-[#4E4E4A]">03 · /bin/nexsh Command Reference</div>
                    <h3 className="mt-1 font-display text-xl font-bold tracking-[-0.02em] text-slate-50 eink:text-[#141413]">
                      nexsh Shell Quick-Reference Cheat Sheet
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      handleRunInTerminal('neofetch && ls -la && cat readme.txt | grep Stage')
                    }
                    className="inline-flex items-center gap-2 self-start rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
                  >
                    <Play className="w-3.5 h-3.5 fill-slate-950 eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
                    <span>Test in Live Terminal</span>
                  </button>
                </div>

                <p className="max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                  Supports full POSIX command syntax, pipes (<code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">|</code>),
                  output redirection (<code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">&gt;</code>, <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">&gt;&gt;</code>),
                  command chaining (<code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">&amp;&amp;</code>, <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">;</code>),
                  Tab completion, and Tier 2 toolchain simulation (<code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">gcc</code>, <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">systemctl</code>, <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">python3</code>).
                </p>

                <div className="space-y-3">
                  {SHELL_CHEATSHEET.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-800/90 bg-[#090D16]/85 p-3.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-medium text-cyan-400 eink:font-semibold eink:text-[#141413]">
                          {item.category}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopy(item.command, item.id)}
                            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-700 hover:text-cyan-200 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413]"
                          >
                            {copiedId === item.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400 eink:text-[#141413]" />
                                <span className="text-emerald-300 eink:font-semibold eink:text-[#141413]">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRunInTerminal(item.command)}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
                          >
                            <Play className="w-3 h-3" />
                            <span>Run</span>
                          </button>
                        </div>
                      </div>

                      <div className="mt-2 overflow-x-auto rounded-lg border border-slate-800/80 bg-[#060911] px-3 py-2 font-mono text-xs text-emerald-300 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF] eink:text-[#141413]">
                        <code>{item.command}</code>
                      </div>
                      <p className="mt-1.5 text-xs text-slate-400 eink:text-[#4E4E4A]">{item.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === 'source' && (
              <div className="space-y-6">
                <div>
                  <div className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">04 · Repository &amp; QEMU Workflow</div>
                  <h3 className="mt-1 font-display text-xl font-bold tracking-[-0.02em] text-slate-50 eink:text-[#141413]">
                    Source Tree &amp; Build Guide
                  </h3>
                  <p className="mt-1.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                    Explore the NexOS freestanding C/Assembly repository layout and compile a bootable
                    hybrid ISO image for QEMU x86_64 emulation.
                  </p>
                </div>

                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800/90 bg-[#090D16]/85 eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                  {REPO_TREE.map((node) => (
                    <div
                      key={node.path}
                      className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-cyan-300 shrink-0 eink:text-[#141413]">
                        <FolderOpen className="w-3.5 h-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                        <span>{node.path}</span>
                      </span>
                      <span className="text-xs text-slate-300 sm:text-right eink:text-[#4E4E4A]">{node.role}</span>
                    </div>
                  ))}
                </div>

                <div className="overflow-hidden rounded-xl border border-slate-800 bg-[#060911] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF]">
                  <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2.5 eink:border-[rgba(20,20,19,0.18)] eink:bg-[#E1E1DC]">
                    <span className="font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
                      Build ISO &amp; Boot in QEMU
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(BUILD_SCRIPT, 'build-script')}
                      className="inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-cyan-300 cursor-pointer eink:border eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413]"
                    >
                      {copiedId === 'build-script' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400 eink:text-[#141413]" />
                          <span className="text-emerald-300 eink:font-semibold eink:text-[#141413]">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Commands</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-emerald-300 eink:text-[#141413]">
                    <code>{BUILD_SCRIPT}</code>
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
