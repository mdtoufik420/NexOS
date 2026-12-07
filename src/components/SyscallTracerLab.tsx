import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  SkipForward
} from 'lucide-react';
import { ScrollReveal } from './ScrollReveal';

type SyscallId = 'sys_write' | 'sys_read' | 'sys_mmap' | 'sys_openat' | 'sys_exit';

interface SyscallSpec {
  id: SyscallId;
  rax: number;
  subsystem: 'File System / VFS' | 'Memory Manager' | 'Process Manager';
  handlerSymbol: string;
  arg1Label: string;
  arg2Label: string;
  arg3Label: string;
  defaultArg1: string;
  defaultArg2: string;
  defaultArg3: string;
  arg3Editable?: boolean;
  summary: string;
}

interface RegisterSnapshot {
  rax: string;
  rdi: string;
  rsi: string;
  rdx: string;
  rcx: string;
  rip: string;
  rsp: string;
  csCpl: string;
  r11?: string;
}

const SYSCALL_SPECS: Record<SyscallId, SyscallSpec> = {
  sys_write: {
    id: 'sys_write',
    rax: 1,
    subsystem: 'File System / VFS',
    handlerSymbol: 'ksys_write()',
    arg1Label: 'fd (RDI)',
    arg2Label: 'buf (RSI)',
    arg3Label: 'count (RDX)',
    defaultArg1: '1',
    defaultArg2: 'Hello NexOS',
    defaultArg3: '11',
    summary: 'Writes buffer bytes to a file descriptor via NexFS / TTY0 driver.'
  },
  sys_read: {
    id: 'sys_read',
    rax: 0,
    subsystem: 'File System / VFS',
    handlerSymbol: 'ksys_read()',
    arg1Label: 'fd (RDI)',
    arg2Label: 'buf (RSI)',
    arg3Label: 'count (RDX)',
    defaultArg1: '0',
    defaultArg2: '0x00007FFF8A2B4000',
    defaultArg3: '64',
    summary: 'Reads up to count bytes from an open descriptor into user buffer.'
  },
  sys_mmap: {
    id: 'sys_mmap',
    rax: 9,
    subsystem: 'Memory Manager',
    handlerSymbol: 'do_mmap()',
    arg1Label: 'addr (RDI)',
    arg2Label: 'len (RSI)',
    arg3Label: 'prot (RDX)',
    defaultArg1: '0x0',
    defaultArg2: '4096',
    defaultArg3: '0x3 (RW)',
    summary: 'Allocates anonymous 4 KiB pages into process PML4 address space.'
  },
  sys_openat: {
    id: 'sys_openat',
    rax: 257,
    subsystem: 'File System / VFS',
    handlerSymbol: 'do_sys_openat2()',
    arg1Label: 'dfd (RDI)',
    arg2Label: 'pathname (RSI)',
    arg3Label: 'flags (RDX)',
    defaultArg1: '-100 (AT_FDCWD)',
    defaultArg2: '/etc/nexos.conf',
    defaultArg3: '0 (O_RDONLY)',
    summary: 'Resolves pathname through VFS dentry cache and allocates a new fd.'
  },
  sys_exit: {
    id: 'sys_exit',
    rax: 60,
    subsystem: 'Process Manager',
    handlerSymbol: 'do_exit()',
    arg1Label: 'error_code (RDI)',
    arg2Label: 'reserved (RSI)',
    arg3Label: 'reserved (RDX)',
    defaultArg1: '0',
    defaultArg2: '0x0',
    defaultArg3: '0x0',
    summary: 'Terminates current Ring 3 thread and releases resources to scheduler.'
  }
};

const SYSCALL_LIST: SyscallId[] = ['sys_write', 'sys_read', 'sys_mmap', 'sys_openat', 'sys_exit'];

const USER_RIP_CALL = '0x00000000004011A4';
const USER_RIP_RET = '0x00000000004011A6';
const MSR_LSTAR = '0xFFFFFFFF80002000';
const USER_RSP = '0x00007FFF8A2B4108';
const KERNEL_RSP = '0xFFFF888001F28000';
const USER_BUF_PTR = '0x00007FFF8A2B3F10';

function toHex64FromNum(val: number): string {
  const safe = Number.isFinite(val) ? Math.max(0, Math.trunc(val)) : 0;
  return `0x${safe.toString(16).toUpperCase().padStart(16, '0')}`;
}

function formatArgForRegister(raw: string, fallbackPtr: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '0x0000000000000000';
  if (/^0x[0-9a-fA-F]+/i.test(trimmed)) {
    const cleanHex = trimmed.split(/\s+/)[0].replace(/^0x/i, '');
    return `0x${cleanHex.toUpperCase().padStart(16, '0').slice(-16)}`;
  }
  const numericMatch = trimmed.match(/^-?\d+/);
  if (numericMatch && /^-?\d+(\s*\([^)]+\))?$/.test(trimmed)) {
    const num = Number(numericMatch[0]);
    if (num < 0) {
      const unsigned = (BigInt.asUintN(64, BigInt(num))).toString(16).toUpperCase().padStart(16, '0');
      return `0x${unsigned}`;
    }
    return toHex64FromNum(num);
  }
  // String/pointer argument (e.g. "Hello NexOS" or "/etc/nexos.conf")
  return `${fallbackPtr} ("${trimmed.slice(0, 14)}")`;
}

function computeReturnRax(spec: SyscallSpec, arg1: string, arg2: string, arg3: string): string {
  switch (spec.id) {
    case 'sys_write': {
      const n = Number.parseInt(arg3, 10);
      const bytes = Number.isFinite(n) && n >= 0 ? n : arg2.length;
      return `${toHex64FromNum(bytes)} (${bytes} B)`;
    }
    case 'sys_read': {
      const n = Number.parseInt(arg3, 10);
      const bytes = Number.isFinite(n) && n >= 0 ? n : 64;
      return `${toHex64FromNum(bytes)} (${bytes} B)`;
    }
    case 'sys_mmap':
      return '0x00007F2000400000 (mapped)';
    case 'sys_openat':
      return `${toHex64FromNum(3)} (fd=3)`;
    case 'sys_exit': {
      const code = Number.parseInt(arg1, 10) || 0;
      return `EXIT(${code}) · task halted`;
    }
  }
}

export function SyscallTracerLab() {
  const [selectedSyscall, setSelectedSyscall] = useState<SyscallId>('sys_write');
  const [arg1, setArg1] = useState<string>(SYSCALL_SPECS.sys_write.defaultArg1);
  const [arg2, setArg2] = useState<string>(SYSCALL_SPECS.sys_write.defaultArg2);
  const [arg3, setArg3] = useState<string>(SYSCALL_SPECS.sys_write.defaultArg3);

  // stage: 0 = idle, 1..5 = 5 execution stages
  const [stage, setStage] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const playTimerRef = useRef<number | null>(null);

  const spec = SYSCALL_SPECS[selectedSyscall];

  const stopPlayback = () => {
    setIsPlaying(false);
    if (playTimerRef.current !== null) {
      window.clearInterval(playTimerRef.current);
      playTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (playTimerRef.current !== null) {
        window.clearInterval(playTimerRef.current);
      }
    };
  }, []);

  const handleSelectSyscall = (id: SyscallId) => {
    stopPlayback();
    const nextSpec = SYSCALL_SPECS[id];
    setSelectedSyscall(id);
    setArg1(nextSpec.defaultArg1);
    setArg2(nextSpec.defaultArg2);
    setArg3(nextSpec.defaultArg3);
    setStage(0);
  };

  const handleArg2Change = (val: string) => {
    setArg2(val);
    if (selectedSyscall === 'sys_write') {
      setArg3(String(val.length));
    }
    if (stage > 0) {
      stopPlayback();
      setStage(0);
    }
  };

  const handleExecuteSyscall = () => {
    stopPlayback();
    setStage(1);
    setIsPlaying(true);
  };

  const handleNextCycle = () => {
    stopPlayback();
    setStage((prev) => (prev >= 5 ? 0 : prev + 1));
  };

  const handleReset = () => {
    stopPlayback();
    setStage(0);
  };

  useEffect(() => {
    if (!isPlaying) return;
    playTimerRef.current = window.setInterval(() => {
      setStage((prev) => {
        if (prev >= 5) {
          setIsPlaying(false);
          if (playTimerRef.current !== null) {
            window.clearInterval(playTimerRef.current);
            playTimerRef.current = null;
          }
          return 5;
        }
        return prev + 1;
      });
    }, 1050);

    return () => {
      if (playTimerRef.current !== null) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
    };
  }, [isPlaying]);

  // Compute current CPU register bank & changed register keys for the active stage
  const { registers, changedKeys, cycleHeadline } = useMemo<{
    registers: RegisterSnapshot;
    changedKeys: Set<keyof RegisterSnapshot>;
    cycleHeadline: string;
  }>(() => {
    const rdiVal = formatArgForRegister(arg1, USER_BUF_PTR);
    const rsiVal = formatArgForRegister(arg2, USER_BUF_PTR);
    const rdxVal = formatArgForRegister(arg3, USER_BUF_PTR);
    const raxCall = `${toHex64FromNum(spec.rax)} (${spec.id})`;
    const raxRet = computeReturnRax(spec, arg1, arg2, arg3);

    if (stage === 0) {
      return {
        registers: {
          rax: '0x0000000000000000',
          rdi: '0x0000000000000000',
          rsi: '0x0000000000000000',
          rdx: '0x0000000000000000',
          rcx: '0x0000000000000000',
          rip: USER_RIP_CALL,
          rsp: USER_RSP,
          csCpl: '0x33 / CPL=3 (Ring 3)',
          r11: '0x0000000000000246'
        },
        changedKeys: new Set(),
        cycleHeadline: `Ready in Ring 3 · Click "Execute SYSCALL" or "Next CPU Cycle" to trace ${spec.id}.`
      };
    }

    if (stage === 1) {
      return {
        registers: {
          rax: raxCall,
          rdi: rdiVal,
          rsi: rsiVal,
          rdx: rdxVal,
          rcx: '0x0000000000000000',
          rip: USER_RIP_CALL,
          rsp: USER_RSP,
          csCpl: '0x33 / CPL=3 (Ring 3)',
          r11: '0x0000000000000246'
        },
        changedKeys: new Set(['rax', 'rdi', 'rsi', 'rdx']),
        cycleHeadline: `Stage 1 (Ring 3): User process loaded RAX=${spec.rax} and arguments into RDI, RSI, RDX.`
      };
    }

    if (stage === 2) {
      return {
        registers: {
          rax: raxCall,
          rdi: rdiVal,
          rsi: rsiVal,
          rdx: rdxVal,
          rcx: USER_RIP_RET,
          rip: `${MSR_LSTAR} (MSR_LSTAR)`,
          rsp: USER_RSP,
          csCpl: '0x10 / CPL=0 (Ring 0)',
          r11: '0x0000000000000246 (saved)'
        },
        changedKeys: new Set(['rcx', 'rip', 'csCpl']),
        cycleHeadline:
          'Stage 2 (Boundary Crossing): SYSCALL saved RIP→RCX, RFLAGS→R11, switched CS 0x33→0x10, jumped to MSR_LSTAR.'
      };
    }

    if (stage === 3) {
      return {
        registers: {
          rax: `${raxCall} → sys_call_table[${spec.rax}]`,
          rdi: rdiVal,
          rsi: rsiVal,
          rdx: rdxVal,
          rcx: USER_RIP_RET,
          rip: `${MSR_LSTAR} + 0x48`,
          rsp: `${KERNEL_RSP} (Kernel)`,
          csCpl: '0x10 / CPL=0 (Ring 0)',
          r11: '0x0000000000000246 (saved)'
        },
        changedKeys: new Set(['rsp', 'rip', 'rax']),
        cycleHeadline: `Stage 3 (Ring 0): Entry stub swapped to kernel stack RSP and dispatched sys_call_table[${spec.rax}].`
      };
    }

    if (stage === 4) {
      return {
        registers: {
          rax: `${spec.handlerSymbol} active`,
          rdi: rdiVal,
          rsi: rsiVal,
          rdx: rdxVal,
          rcx: USER_RIP_RET,
          rip: `0xFFFFFFFF8004A8C0 (${spec.handlerSymbol})`,
          rsp: `${KERNEL_RSP} (Kernel)`,
          csCpl: '0x10 / CPL=0 (Ring 0)',
          r11: '0x0000000000000246 (saved)'
        },
        changedKeys: new Set(['rip', 'rax']),
        cycleHeadline: `Stage 4 (Ring 0 Subsystem): ${spec.subsystem} executes ${spec.handlerSymbol}.`
      };
    }

    // Stage 5
    if (spec.id === 'sys_exit') {
      return {
        registers: {
          rax: raxRet,
          rdi: rdiVal,
          rsi: rsiVal,
          rdx: rdxVal,
          rcx: USER_RIP_RET,
          rip: '0xFFFFFFFF80019200 (schedule)',
          rsp: `${KERNEL_RSP} (Kernel)`,
          csCpl: '0x10 / CPL=0 (Scheduler)',
          r11: '0x0000000000000246'
        },
        changedKeys: new Set(['rax', 'rip']),
        cycleHeadline:
          'Stage 5 (Task Terminated): do_exit() reaped task and invoked scheduler (SYSRET skipped for exit).'
      };
    }

    return {
      registers: {
        rax: raxRet,
        rdi: rdiVal,
        rsi: rsiVal,
        rdx: rdxVal,
        rcx: USER_RIP_RET,
        rip: `${USER_RIP_RET} (from RCX)`,
        rsp: `${USER_RSP} (User)`,
        csCpl: '0x33 / CPL=3 (Ring 3)',
        r11: '0x0000000000000246 (restored)'
      },
      changedKeys: new Set(['rax', 'rip', 'rsp', 'csCpl']),
      cycleHeadline:
        'Stage 5 (Return to Ring 3): SYSRET restored RIP←RCX, reset CS to 0x33 (CPL=3), and returned result in RAX.'
    };
  }, [stage, spec, arg1, arg2, arg3]);

  const isRing0Active = stage >= 2 && stage <= 4;
  const isCrossingDown = stage === 2;
  const isReturningUp = stage === 5 && spec.id !== 'sys_exit';

  const registerItems: { key: keyof RegisterSnapshot; label: string; value: string }[] = [
    { key: 'rax', label: 'RAX', value: registers.rax },
    { key: 'rdi', label: 'RDI', value: registers.rdi },
    { key: 'rsi', label: 'RSI', value: registers.rsi },
    { key: 'rdx', label: 'RDX', value: registers.rdx },
    { key: 'rcx', label: 'RCX', value: registers.rcx },
    { key: 'rip', label: 'RIP', value: registers.rip },
    { key: 'rsp', label: 'RSP', value: registers.rsp },
    { key: 'csCpl', label: 'CS / CPL', value: registers.csCpl }
  ];

  const SubsystemIcon =
    spec.subsystem === 'Memory Manager'
      ? MemoryStick
      : spec.subsystem === 'Process Manager'
      ? Cpu
      : HardDrive;

  return (
    <ScrollReveal delay={75}>
    <div className="mt-8 rounded-2xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:p-7 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
      {/* Lab 3 Header & Playback */}
      <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 lg:flex-row lg:items-center lg:justify-between eink:border-[rgba(20,20,19,0.22)]">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
            <h3 className="font-display text-lg font-semibold text-slate-50 sm:text-xl eink:text-[#141413]">
              Lab 3: Ring 3 ↔ Ring 0 System Call Tracer
            </h3>
            <span className="font-mono text-xs text-slate-400 tabular-nums eink:text-[#4E4E4A]">
              · {spec.id} (RAX={spec.rax})
            </span>
          </div>
          <p className="mt-1 font-mono text-xs text-cyan-300/90 tabular-nums eink:text-[#141413] eink:font-medium">{cycleHeadline}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isPlaying ? (
            <button
              type="button"
              onClick={handleExecuteSyscall}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-all duration-200 hover:bg-cyan-400 hover:shadow-[0_0_20px_rgba(6,182,212,0.45)] whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B] eink:hover:shadow-none"
            >
              <Play className="h-3.5 w-3.5 fill-slate-950 eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
              <span>{stage === 5 ? 'Replay SYSCALL' : 'Execute SYSCALL'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stopPlayback}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413] eink:hover:bg-[#D4D4CE]"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pause</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleNextCycle}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#090D16]/90 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Next CPU Cycle</span>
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

      {/* Syscall Selector & Parameter Inputs */}
      <div className="mt-5 rounded-xl border border-slate-800/80 bg-[#090D16]/75 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {SYSCALL_LIST.map((id) => {
              const item = SYSCALL_SPECS[id];
              const active = id === selectedSyscall;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectSyscall(id)}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-cyan-500/55 bg-cyan-500/15 text-cyan-200 shadow-[0_0_16px_rgba(6,182,212,0.18)] eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none'
                      : 'border-slate-800 bg-[#111827] text-slate-300 hover:border-slate-700 hover:text-cyan-200 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#D4D4CE]'
                  }`}
                >
                  {item.id} <span className={`tabular-nums ${active ? 'text-slate-400 eink:text-[#D4D4CE]' : 'text-slate-500 eink:text-[#4E4E4A]'}`}>({item.rax})</span>
                </button>
              );
            })}
          </div>

          <span className="font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
            Target Subsystem: <strong className="text-emerald-300 eink:text-[#141413]">{spec.subsystem}</strong>
          </span>
        </div>

        <p className="mt-2.5 text-xs text-slate-400 eink:text-[#4E4E4A]">{spec.summary}</p>

        {/* Parameter Inputs */}
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="syscall-arg1"
              className="block font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
            >
              {spec.arg1Label}
            </label>
            <input
              id="syscall-arg1"
              type="text"
              value={arg1}
              onChange={(e) => {
                setArg1(e.target.value);
                if (stage > 0) {
                  stopPlayback();
                  setStage(0);
                }
              }}
              className="mt-1 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3 py-2 font-mono text-xs text-slate-100 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
            />
          </div>

          <div>
            <label
              htmlFor="syscall-arg2"
              className="block font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
            >
              {spec.arg2Label}
            </label>
            <input
              id="syscall-arg2"
              type="text"
              value={arg2}
              onChange={(e) => handleArg2Change(e.target.value)}
              className="mt-1 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3 py-2 font-mono text-xs text-slate-100 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
            />
          </div>

          <div>
            <label
              htmlFor="syscall-arg3"
              className="block font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
            >
              {spec.arg3Label}
            </label>
            <input
              id="syscall-arg3"
              type="text"
              value={arg3}
              onChange={(e) => {
                setArg3(e.target.value);
                if (stage > 0) {
                  stopPlayback();
                  setStage(0);
                }
              }}
              className="mt-1 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3 py-2 font-mono text-xs text-slate-100 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
            />
          </div>
        </div>
      </div>

      {/* Main Split View: Ring 3 / Ring 0 Visualization + Live CPU Register Bank */}
      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Split Privilege Boundary Visualization (7 cols) */}
        <ScrollReveal delay={75} className="lg:col-span-7 flex flex-col gap-3">
          {/* USER SPACE (RING 3 - CPL=3) */}
          <div
            className={`rounded-xl border p-4 transition-all duration-300 ${
              stage === 1 || stage === 5
                ? 'border-cyan-500/60 bg-cyan-500/10 shadow-[0_0_24px_rgba(6,182,212,0.16)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:shadow-[2px_2px_0px_#141413]'
                : 'border-slate-800/90 bg-[#090D16]/85 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-xs font-bold text-cyan-300 eink:text-[#141413]">
                User Space (Ring 3 — CPL=3)
              </div>
              <div className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                CS=0x33 · User RSP={USER_RSP}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Stage 1 Node */}
              <div
                className={`rounded-xl border p-3.5 transition-all duration-200 ${
                  stage === 1
                    ? 'border-cyan-400 bg-cyan-500/20 shadow-[0_0_20px_rgba(6,182,212,0.28)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : stage > 1
                    ? 'border-cyan-500/40 bg-[#0B1220] eink:border-[#141413] eink:bg-[#EAEAE4]'
                    : 'border-slate-800 bg-[#0B1220]/80 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-bold text-cyan-300 eink:text-[#141413]">Stage 1 · ABI Load</span>
                  <span className="text-slate-500 eink:text-[#4E4E4A] eink:font-semibold">{stage === 1 ? 'ACTIVE' : stage > 1 ? 'DONE' : 'WAIT'}</span>
                </div>
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-slate-300 eink:text-[#141413]">
                  mov rax, {spec.rax} ({spec.id})
                  <br />
                  load args → RDI, RSI, RDX
                </p>
              </div>

              {/* Stage 5 Node */}
              <div
                className={`rounded-xl border p-3.5 transition-all duration-200 ${
                  stage === 5
                    ? 'border-emerald-400 bg-emerald-500/20 shadow-[0_0_20px_rgba(16,185,129,0.28)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : 'border-slate-800 bg-[#0B1220]/80 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-bold text-emerald-300 eink:text-[#141413]">Stage 5 · Return to Ring 3</span>
                  <span className="text-slate-500 eink:text-[#4E4E4A] eink:font-semibold">{stage === 5 ? 'DONE' : 'WAIT'}</span>
                </div>
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-slate-300 eink:text-[#141413]">
                  {spec.id === 'sys_exit'
                    ? 'do_exit() reaps task; SYSRET skipped.'
                    : `SYSRET: RIP←RCX, CS=0x33, result in RAX`}
                </p>
              </div>
            </div>
          </div>

          {/* HARDWARE PRIVILEGE BOUNDARY (Stage 2 Crossing & Stage 5 Return) */}
          <div
            className={`relative rounded-xl border px-4 py-3 transition-all duration-300 ${
              isCrossingDown
                ? 'border-amber-400/80 bg-amber-500/15 shadow-[0_0_26px_rgba(245,158,11,0.28)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                : isReturningUp
                ? 'border-emerald-400/80 bg-emerald-500/15 shadow-[0_0_26px_rgba(16,185,129,0.26)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                : 'border-slate-700/80 bg-[#0B101D] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E1E1DC]'
            }`}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5">
                {isCrossingDown ? (
                  <ArrowDown className="h-4 w-4 text-amber-300 animate-bounce eink:text-[#141413]" aria-hidden="true" />
                ) : isReturningUp ? (
                  <ArrowUp className="h-4 w-4 text-emerald-300 animate-bounce eink:text-[#141413]" aria-hidden="true" />
                ) : (
                  <Layers className="h-4 w-4 text-slate-400 eink:text-[#141413]" aria-hidden="true" />
                )}
                <span className="font-mono text-xs font-semibold text-slate-100 eink:text-[#141413]">
                  Hardware Privilege Barrier · SYSCALL / SYSRET Gate (Stage 2)
                </span>
              </div>

              <span className="font-mono text-[11px] text-amber-300 tabular-nums eink:text-[#141413] eink:font-semibold">
                MSR_LSTAR = {MSR_LSTAR}
              </span>
            </div>

            <div className="mt-2 font-mono text-[11px] text-slate-300 eink:text-[#4E4E4A]">
              {isCrossingDown ? (
                <span className="text-amber-200 eink:text-[#141413] eink:font-semibold">
                  Packet crossing Ring 3 → Ring 0: RCX←{USER_RIP_RET}, R11←RFLAGS, CS: 0x33 → 0x10, RIP←MSR_LSTAR
                </span>
              ) : isReturningUp ? (
                <span className="text-emerald-200 eink:text-[#141413] eink:font-semibold">
                  Packet returning Ring 0 → Ring 3: RIP←RCX ({USER_RIP_RET}), CS: 0x10 → 0x33, CPL=3 restored
                </span>
              ) : (
                <span className="text-slate-400 eink:text-[#4E4E4A]">
                  CPU hardware gate enforces SMEP/SMAP isolation between CPL=3 userland and CPL=0 kernel.
                </span>
              )}
            </div>
          </div>

          {/* KERNEL SPACE (RING 0 - CPL=0) */}
          <div
            className={`rounded-xl border p-4 transition-all duration-300 ${
              isRing0Active
                ? 'border-emerald-500/60 bg-emerald-500/10 shadow-[0_0_24px_rgba(16,185,129,0.16)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#E1E1DC] eink:shadow-[2px_2px_0px_#141413]'
                : 'border-slate-800/90 bg-[#090D16]/85 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-xs font-bold text-emerald-300 eink:text-[#141413]">
                Kernel Space (Ring 0 — CPL=0)
              </div>
              <div className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                CS=0x10 · Kernel RSP={KERNEL_RSP}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Stage 3 Node */}
              <div
                className={`rounded-xl border p-3.5 transition-all duration-200 ${
                  stage === 3
                    ? 'border-cyan-400 bg-cyan-500/20 shadow-[0_0_20px_rgba(6,182,212,0.25)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : stage > 3
                    ? 'border-emerald-500/40 bg-[#0B1220] eink:border-[#141413] eink:bg-[#EAEAE4]'
                    : 'border-slate-800 bg-[#0B1220]/80 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-bold text-cyan-300 eink:text-[#141413]">Stage 3 · Entry Stub</span>
                  <span className="text-slate-500 eink:text-[#4E4E4A] eink:font-semibold">{stage === 3 ? 'ACTIVE' : stage > 3 ? 'DONE' : 'WAIT'}</span>
                </div>
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-slate-300 eink:text-[#141413]">
                  swapgs · mov rsp, gs:kstack
                  <br />
                  call sys_call_table[{spec.rax}]
                </p>
              </div>

              {/* Stage 4 Node */}
              <div
                className={`rounded-xl border p-3.5 transition-all duration-200 ${
                  stage === 4
                    ? 'border-emerald-400 bg-emerald-500/20 shadow-[0_0_20px_rgba(16,185,129,0.28)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : stage > 4
                    ? 'border-emerald-500/40 bg-[#0B1220] eink:border-[#141413] eink:bg-[#EAEAE4]'
                    : 'border-slate-800 bg-[#0B1220]/80 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-300 eink:text-[#141413]">
                    <SubsystemIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Stage 4 · {spec.subsystem}</span>
                  </span>
                  <span className="text-slate-500 eink:text-[#4E4E4A] eink:font-semibold">{stage === 4 ? 'ACTIVE' : stage > 4 ? 'DONE' : 'WAIT'}</span>
                </div>
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-slate-300 eink:text-[#141413]">
                  {spec.handlerSymbol} executing hardware/VFS work in Ring 0.
                </p>
              </div>
            </div>
          </div>
        </ScrollReveal>

        {/* Right: Live CPU Register Bank (5 cols) */}
        <ScrollReveal delay={150} className="lg:col-span-5 flex flex-col">
        <div className="flex-1 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3 eink:border-[rgba(20,20,19,0.22)]">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
              <h4 className="font-mono text-xs font-semibold text-slate-100 eink:text-[#141413]">
                Live x86_64 CPU Register Bank
              </h4>
            </div>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
              Cycle {stage}/5
            </span>
          </div>

          <div className="mt-3 space-y-2">
            {registerItems.map((reg) => {
              const changed = changedKeys.has(reg.key);
              const useEmeraldGlow = changed && (stage === 4 || stage === 5);

              return (
                <div
                  key={reg.key}
                  className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 font-mono text-xs transition-all duration-200 ${
                    useEmeraldGlow
                      ? 'border-emerald-400/75 bg-emerald-500/15 shadow-[0_0_16px_rgba(16,185,129,0.22)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                      : changed
                      ? 'border-cyan-400/75 bg-cyan-500/15 shadow-[0_0_16px_rgba(6,182,212,0.22)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                      : 'border-slate-800/85 bg-[#111827]/70 eink:border-[rgba(20,20,19,0.2)] eink:bg-[#E1E1DC]'
                  }`}
                >
                  <span
                    className={`w-20 shrink-0 font-bold ${
                      useEmeraldGlow
                        ? 'text-emerald-300 eink:text-[#141413]'
                        : changed
                        ? 'text-cyan-300 eink:text-[#141413]'
                        : 'text-slate-400 eink:text-[#4E4E4A]'
                    }`}
                  >
                    {reg.label}
                  </span>
                  <span
                    className={`truncate text-right tabular-nums ${
                      changed ? 'font-semibold text-slate-50 eink:text-[#141413]' : 'text-slate-300 eink:text-[#141413]'
                    }`}
                  >
                    {reg.value}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-3 rounded-lg border border-slate-800/80 bg-[#0B1120] px-3 py-2.5 font-mono text-[11px] text-slate-400 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:text-[#4E4E4A]">
            <div className="flex items-center justify-between">
              <span>R11 (Saved RFLAGS)</span>
              <span className="text-slate-200 tabular-nums eink:text-[#141413] eink:font-semibold">{registers.r11}</span>
            </div>
          </div>
        </div>
        </ScrollReveal>
      </div>
    </div>
    </ScrollReveal>
  );
}
