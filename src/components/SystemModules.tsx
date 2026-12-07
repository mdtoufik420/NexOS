import { useState } from 'react';
import { ArrowUpRight, Cpu, FolderOpen, Layers, ListChecks, MemoryStick } from 'lucide-react';
import { SYSTEM_MODULES, SystemModuleSpec } from '../data/nexosData';
import { RevealDelay, ScrollReveal } from './ScrollReveal';

interface SystemModulesProps {
  onInspectStage: (stageId: number) => void;
}

function ModuleIcon({ id, className }: { id: SystemModuleSpec['id']; className?: string }) {
  switch (id) {
    case 'process':
      return <ListChecks className={className} />;
    case 'memory':
      return <MemoryStick className={className} />;
    case 'filesystem':
      return <FolderOpen className={className} />;
    case 'hal':
      return <Layers className={className} />;
    default:
      return <Cpu className={className} />;
  }
}

export function SystemModules({ onInspectStage }: SystemModulesProps) {
  const [selectedId, setSelectedId] = useState<SystemModuleSpec['id']>('process');

  const activeModule =
    SYSTEM_MODULES.find((mod) => mod.id === selectedId) ?? SYSTEM_MODULES[0];

  return (
    <section id="system-modules" className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-16 left-1/2 h-[480px] w-[920px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 50% 50%, rgba(6,182,212,0.08) 0%, rgba(16,185,129,0.07) 55%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        <ScrollReveal>
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400 eink:text-[#4E4E4A]">
              Modular Subsystems · Stages 9–12 Core Architecture
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-3xl eink:text-[#141413]">
              Core System Modules
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
              NexOS decouples scheduling, virtual memory, storage, and hardware drivers into cleanly
              bounded Ring 0 subsystems communicating over zero-copy kernel interfaces.
            </p>
          </div>
        </ScrollReveal>

        {/* Module Selector Tabs */}
        <div
          role="tablist"
          aria-label="System Modules"
          className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {SYSTEM_MODULES.map((mod, idx) => {
            const isSelected = mod.id === selectedId;
            const staggerDelays: RevealDelay[] = [75, 150, 225, 300];
            return (
              <ScrollReveal key={mod.id} delay={staggerDelays[idx % 4]} className="h-full">
                <button
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setSelectedId(mod.id)}
                  className={`flex h-full w-full items-start gap-3.5 rounded-xl border p-4 text-left transition-all duration-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 eink:focus-visible:outline-[#141413] ${
                    isSelected
                      ? 'border-cyan-500/65 bg-gradient-to-b from-cyan-500/[0.12] to-white/[0.02] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_0_20px_rgba(6,182,212,0.14)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:bg-none eink:shadow-[2px_2px_0px_#141413]'
                      : 'border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] hover:border-white/[0.16] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:hover:border-[#141413]'
                  }`}
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                      isSelected
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                        : 'border-slate-700/80 bg-slate-900 text-slate-400 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E1E1DC] eink:text-[#141413]'
                    }`}
                  >
                    <ModuleIcon id={mod.id} className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                      Stage {mod.stageRef}
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-slate-100 eink:text-[#141413]">
                      {mod.name}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-400 eink:text-[#4E4E4A]">
                      {mod.subtitle}
                    </div>
                  </div>
                </button>
              </ScrollReveal>
            );
          })}
        </div>

        {/* Active Module Specification Panel */}
        <ScrollReveal delay={150}>
        <div className="mt-6 grid grid-cols-1 gap-6 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-6 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md lg:grid-cols-12 lg:p-8 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
          <div className="lg:col-span-7 space-y-6">
            <div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-emerald-400 tabular-nums eink:font-semibold eink:text-[#141413]">
                <span>Stage {String(activeModule.stageRef).padStart(2, '0')} Subsystem</span>
                <span aria-hidden="true" className="text-slate-600 eink:text-[#4E4E4A]">·</span>
                <span className="text-slate-400 eink:font-normal eink:text-[#4E4E4A]">{activeModule.sourceFile}</span>
              </div>
              <h3 className="mt-2 font-display text-2xl font-bold tracking-[-0.02em] text-slate-50 eink:text-[#141413]">
                {activeModule.name}
              </h3>
              <p className="mt-2 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                {activeModule.summary}
              </p>
            </div>

            <div>
              <h4 className="text-xs font-semibold tracking-wide text-slate-200 eink:text-[#141413]">
                Architectural Guarantees
              </h4>
              <ul className="mt-3 space-y-2.5">
                {activeModule.highlights.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-3 text-sm text-slate-300 eink:text-[#141413]">
                    <span className="mt-0.5 font-mono text-xs text-cyan-400 tabular-nums eink:font-semibold eink:text-[#4E4E4A]">
                      0{idx + 1}
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => onInspectStage(activeModule.stageRef)}
                className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-4 py-2 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
              >
                <span>Inspect Stage {activeModule.stageRef} in Workflow</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col justify-between gap-5">
            {/* Tabular metrics grid */}
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-slate-800 bg-slate-800/70 eink:border-[rgba(20,20,19,0.22)] eink:bg-[rgba(20,20,19,0.22)]">
              {activeModule.metrics.map((m) => (
                <div key={m.label} className="bg-[#090D16] p-4 eink:bg-[#E1E1DC]">
                  <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">{m.label}</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-50 tabular-nums eink:text-[#141413]">
                    {m.value}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400 eink:text-[#4E4E4A]">{m.note}</div>
                </div>
              ))}
            </div>

            {/* Kernel C excerpt */}
            <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#070A11] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF]">
              <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2 eink:border-[rgba(20,20,19,0.18)]">
                <span className="font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">{activeModule.sourceFile}</span>
                <span className="font-mono text-[11px] text-emerald-400 eink:font-semibold eink:text-[#141413]">Ring 0</span>
              </div>
              <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-slate-200 eink:text-[#141413]">
                <code>{activeModule.codeExcerpt}</code>
              </pre>
            </div>
          </div>
        </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
