import { useEffect, useState } from 'react';
import { Play, Terminal } from 'lucide-react';
import { RevealDelay, ScrollReveal } from './ScrollReveal';

interface HeroSectionProps {
  onLaunchBoot: () => void;
  onOpenShell: () => void;
}

const TITLE_WORDS = ['NexOS', '—', 'Modular', 'Kernel', '&', 'System', 'Architecture'] as const;
const WORD_STEP_MS = 240;
const FULL_HOLD_MS = 2500;
const CLEAR_PAUSE_MS = 350;

const ARCHITECTURE_HIGHLIGHTS = [
  { label: 'Lifecycle Pipeline', value: '13 Stages', detail: 'Reset vector to silicon' },
  { label: 'Privilege Isolation', value: 'Ring 0 / Ring 3', detail: 'Sysret hardware boundary' },
  { label: 'Virtual Memory', value: '4-Level PML4', detail: '4 KiB & 2 MiB pages' },
  { label: 'Scheduler Latency', value: '380 ns', detail: 'Preemptive EEVDF switch' }
];

export function HeroSection({ onLaunchBoot, onOpenShell }: HeroSectionProps) {
  const [visibleCount, setVisibleCount] = useState<number>(1);
  const [isClearing, setIsClearing] = useState<boolean>(false);
  const [cycle, setCycle] = useState<number>(0);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      setVisibleCount(TITLE_WORDS.length);
      setIsClearing(false);
      return;
    }

    let timer: number;

    if (isClearing) {
      timer = window.setTimeout(() => {
        setVisibleCount(1);
        setIsClearing(false);
        setCycle((c) => c + 1);
      }, CLEAR_PAUSE_MS);
    } else if (visibleCount < TITLE_WORDS.length) {
      timer = window.setTimeout(() => {
        setVisibleCount((count) => count + 1);
      }, WORD_STEP_MS);
    } else {
      timer = window.setTimeout(() => {
        setIsClearing(true);
      }, FULL_HOLD_MS);
    }

    return () => window.clearTimeout(timer);
  }, [visibleCount, isClearing]);

  return (
    <section
      id="top"
      className="relative overflow-hidden bg-[#05070E] transition-colors duration-200 eink:bg-[#ECECE8]"
    >
      {/* Architectural grid backdrop with smooth radial edge-fade mask */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.22] [mask-image:radial-gradient(ellipse_at_center,black_55%,transparent_100%)] eink:opacity-[0.28]"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(148, 163, 184, 0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(148, 163, 184, 0.14) 1px, transparent 1px)',
          backgroundSize: '48px 48px'
        }}
      />

      {/* Dual-tone Electric Cyan to Indigo ambient spotlight behind Hero title (hidden in E-Ink) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 left-1/2 h-[440px] w-[920px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 36% 45%, rgba(6,182,212,0.16) 0%, rgba(99,102,241,0.12) 52%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 pt-28 pb-14 sm:px-8 md:pt-32 sm:pb-20">
        <div className="max-w-3xl">
          {/* Kernel Status Pill */}
          <div className="inline-flex items-center gap-2.5 rounded-full border border-white/[0.1] bg-gradient-to-b from-white/[0.06] to-white/[0.02] px-3.5 py-1.5 backdrop-blur-md shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] eink:border-[1.5px] eink:border-[#141413] eink:bg-none eink:bg-[#F6F6F2] eink:backdrop-blur-none eink:shadow-[2px_2px_0px_#141413]">
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_10px_rgba(16,185,129,0.9)] eink:bg-[#141413] eink:animate-none eink:shadow-none" aria-hidden="true" />
            <span className="font-mono text-[11px] font-medium tracking-wider text-slate-200 eink:text-[#141413] eink:font-semibold">
              KERNEL v2.4.0-AMD64 • RING 0 ISOLATION ACTIVE
            </span>
          </div>

          <div className="mt-5 min-h-[110px] md:min-h-[130px]">
            <h1
              aria-label="NexOS — Modular Kernel & System Architecture"
              className={`font-display text-3xl font-bold tracking-[-0.03em] leading-[1.12] sm:text-5xl lg:text-[3.5rem] lg:leading-[1.12] transition-opacity duration-300 ${
                isClearing ? 'opacity-0' : 'opacity-100'
              }`}
              style={{ textWrap: 'balance' }}
            >
              {TITLE_WORDS.slice(0, visibleCount).map((word, index) => {
                const isGradientWord = index === 0 || index === 5 || index === 6;
                return (
                  <span
                    key={`${cycle}-${index}`}
                    className={`animate-word-reveal inline-block mr-[0.26em] ${
                      isGradientWord
                        ? 'bg-gradient-to-r from-cyan-400 via-sky-300 to-indigo-400 bg-clip-text text-transparent eink:bg-none eink:text-[#141413] eink:underline eink:decoration-[3px] eink:underline-offset-[6px]'
                        : 'text-white eink:text-[#141413]'
                    }`}
                  >
                    {word}
                  </span>
                );
              })}
              <span
                aria-hidden="true"
                className="animate-cursor-blink inline-block align-baseline font-mono text-[0.88em] text-[#06B6D4] eink:text-[#141413]"
              >
                ▌
              </span>
            </h1>
          </div>

          <p className="mt-4 max-w-2xl text-base leading-[1.7] text-slate-300/90 sm:text-lg eink:text-[#4E4E4A]">
            Follow the complete boot-to-execution lifecycle of a modern Unix-like operating system—from
            firmware reset and higher-half ELF64 kernel initialization to interactive shell command
            dispatch across process, virtual memory, and filesystem managers down to native silicon.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={onLaunchBoot}
              className="inline-flex items-center gap-2.5 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-[0_0_24px_rgba(6,182,212,0.32),0_0_38px_rgba(37,99,235,0.22)] transition-all duration-300 hover:-translate-y-0.5 hover:brightness-110 hover:shadow-[0_0_32px_rgba(6,182,212,0.6),0_0_48px_rgba(59,130,246,0.42)] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 cursor-pointer eink:border-[1.5px] eink:border-[#141413] eink:bg-none eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-[2px_2px_0px_#4E4E4A] eink:hover:brightness-100 eink:hover:shadow-[3px_3px_0px_#141413] eink:focus-visible:outline-[#141413]"
            >
              <Play className="w-4 h-4 fill-white eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
              <span>Launch Interactive Boot</span>
            </button>

            <button
              type="button"
              onClick={onOpenShell}
              className="inline-flex items-center gap-2.5 rounded-lg border border-white/[0.12] bg-gradient-to-b from-white/[0.06] to-white/[0.02] px-5 py-3 text-sm font-semibold text-slate-100 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md transition-all duration-300 hover:-translate-y-0.5 hover:border-cyan-400/80 hover:text-cyan-200 hover:shadow-[0_0_20px_rgba(6,182,212,0.3)] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 cursor-pointer eink:border-[1.5px] eink:border-[#141413] eink:bg-none eink:bg-[#F6F6F2] eink:text-[#141413] eink:backdrop-blur-none eink:shadow-[2px_2px_0px_#141413] eink:hover:bg-[#E1E1DC] eink:hover:border-[#141413] eink:hover:text-[#141413] eink:hover:shadow-[2px_2px_0px_#141413] eink:focus-visible:outline-[#141413]"
            >
              <Terminal className="w-4 h-4 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
              <span>Open NexOS Shell</span>
            </button>
          </div>
        </div>

        {/* 4-column architecture benchmark strip */}
        <div className="mt-12 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {ARCHITECTURE_HIGHLIGHTS.map((item, idx) => {
            const staggerDelays: RevealDelay[] = [75, 150, 225, 300];
            return (
              <ScrollReveal key={item.label} delay={staggerDelays[idx % 4]} className="h-full">
                <div
                  className="group relative h-full overflow-hidden rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] px-5 py-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md transition-all duration-300 ease-out hover:-translate-y-1 hover:border-cyan-500/60 hover:shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12),0_8px_30px_rgba(6,182,212,0.18)] before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-cyan-400/55 before:to-transparent before:opacity-0 before:transition-opacity before:duration-300 hover:before:opacity-100 eink:border-[rgba(20,20,19,0.22)] eink:bg-none eink:bg-[#F6F6F2] eink:backdrop-blur-none eink:shadow-none eink:before:hidden eink:hover:border-[#141413] eink:hover:shadow-[2px_2px_0px_#141413]"
                >
                  <div className="text-xs font-medium text-slate-400 eink:text-[#4E4E4A]">{item.label}</div>
                  <div className="mt-1.5 font-mono text-lg font-semibold text-slate-100 tabular-nums transition-colors duration-300 group-hover:text-cyan-200 eink:text-[#141413] eink:group-hover:text-[#141413]">
                    {item.value}
                  </div>
                  <div className="mt-1 text-xs leading-[1.6] text-slate-400 eink:text-[#4E4E4A]">{item.detail}</div>
                </div>
              </ScrollReveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
