import { Cpu, Layers } from 'lucide-react';
import { formatHex16, formatHex32 } from '../utils/bootSectorBuilder';

export interface X86StackRow {
  offsetLabel: string;
  wordValue: number;
  annotation: string;
}

export interface X86CpuSnapshot {
  eax: number;
  ebx: number;
  ecx: number;
  edx: number;
  esi: number;
  edi: number;
  esp: number;
  ebp: number;
  eip: number;
  cs: number;
  ds: number;
  es: number;
  ss: number;
  zf: boolean;
  cf: boolean;
  sf: boolean;
  ifFlag: boolean;
  modeLabel: string;
  syncSource: 'v86' | 'realtime' | 'idle';
  stackRows: X86StackRow[];
}

interface X86RegisterInspectorProps {
  cpu: X86CpuSnapshot;
  changedKeys: Set<string>;
}

export const IDLE_CPU_SNAPSHOT: X86CpuSnapshot = {
  eax: 0x00000000,
  ebx: 0x00000000,
  ecx: 0x00000000,
  edx: 0x00000000,
  esi: 0x00000000,
  edi: 0x00000000,
  esp: 0x00007c00,
  ebp: 0x00000000,
  eip: 0x0000fff0,
  cs: 0xf000,
  ds: 0x0000,
  es: 0x0000,
  ss: 0x0000,
  zf: false,
  cf: false,
  sf: false,
  ifFlag: false,
  modeLabel: 'Reset Vector (Halted)',
  syncSource: 'idle',
  stackRows: [
    { offsetLabel: '[SP+00]', wordValue: 0x0000, annotation: 'Unmapped / Idle' },
    { offsetLabel: '[SP+02]', wordValue: 0x0000, annotation: 'Unmapped / Idle' },
    { offsetLabel: '[SP+04]', wordValue: 0x0000, annotation: 'Unmapped / Idle' },
    { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Boot Sig' }
  ]
};

export function X86RegisterInspector({ cpu, changedKeys }: X86RegisterInspectorProps) {
  const gpRegisters: { key: string; label: string; value: number }[] = [
    { key: 'EAX', label: 'EAX', value: cpu.eax },
    { key: 'EBX', label: 'EBX', value: cpu.ebx },
    { key: 'ECX', label: 'ECX', value: cpu.ecx },
    { key: 'EDX', label: 'EDX', value: cpu.edx },
    { key: 'ESI', label: 'ESI', value: cpu.esi },
    { key: 'EDI', label: 'EDI', value: cpu.edi },
    { key: 'ESP', label: 'ESP', value: cpu.esp },
    { key: 'EBP', label: 'EBP', value: cpu.ebp },
    { key: 'EIP', label: 'EIP', value: cpu.eip }
  ];

  const segmentRegisters: { key: string; label: string; value: number }[] = [
    { key: 'CS', label: 'CS', value: cpu.cs },
    { key: 'DS', label: 'DS', value: cpu.ds },
    { key: 'ES', label: 'ES', value: cpu.es },
    { key: 'SS', label: 'SS', value: cpu.ss }
  ];

  const flags: { key: string; label: string; name: string; active: boolean }[] = [
    { key: 'ZF', label: 'ZF', name: 'Zero', active: cpu.zf },
    { key: 'CF', label: 'CF', name: 'Carry', active: cpu.cf },
    { key: 'SF', label: 'SF', name: 'Sign', active: cpu.sf },
    { key: 'IF', label: 'IF', name: 'Interrupt', active: cpu.ifFlag }
  ];

  return (
    <aside
      aria-label="x86 CPU Registers and Stack"
      className="flex h-full flex-col justify-between rounded-lg border border-slate-800/90 bg-[#0B0F1A]/95 p-3.5 eink:border eink:border-[#141413] eink:bg-[#F6F6F2]"
    >
      <div className="space-y-3">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2 eink:border-[rgba(20,20,19,0.2)]">
          <div className="flex items-center gap-2 min-w-0">
            <Cpu className="h-3.5 w-3.5 text-amber-400 shrink-0 eink:text-[#141413]" aria-hidden="true" />
            <h3 className="font-mono text-xs font-semibold text-slate-100 truncate eink:text-[#141413]">
              x86 CPU Registers &amp; Stack
            </h3>
          </div>
          <span className="font-mono text-[10px] text-emerald-300 truncate max-w-[155px] eink:font-semibold eink:text-[#141413]">
            {cpu.modeLabel}
          </span>
        </div>

        {/* General Purpose & Pointer Registers */}
        <div>
          <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400 eink:text-[#4E4E4A]">
            <span>General Purpose &amp; Pointers</span>
            <span>{cpu.syncSource === 'v86' ? 'Live v86 CPU' : cpu.syncSource === 'realtime' ? 'Synced Execution' : 'Standby'}</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
            {gpRegisters.map((reg) => {
              const isFlashing = changedKeys.has(reg.key);
              const isEip = reg.key === 'EIP';
              return (
                <div
                  key={reg.key}
                  className={`flex items-center justify-between gap-1.5 rounded border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                    isFlashing
                      ? 'border-amber-400/80 bg-amber-500/20 text-amber-100 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                      : isEip
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]'
                        : 'border-slate-800/90 bg-[#070A12] text-slate-200 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#ECECE8] eink:text-[#141413]'
                  }`}
                >
                  <span
                    className={`text-[10px] font-semibold ${
                      isFlashing
                        ? 'text-amber-300 eink:text-[#F6F6F2]'
                        : isEip
                          ? 'text-emerald-400 eink:text-[#141413]'
                          : 'text-slate-400 eink:text-[#4E4E4A]'
                    }`}
                  >
                    {reg.label}
                  </span>
                  <span className="font-medium tracking-tight">{formatHex32(reg.value)}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Segment Registers & EFLAGS */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <div>
            <div className="mb-1 font-mono text-[10px] text-slate-400 eink:text-[#4E4E4A]">
              Segment Registers
            </div>
            <div className="grid grid-cols-2 gap-1">
              {segmentRegisters.map((seg) => {
                const isFlashing = changedKeys.has(seg.key);
                return (
                  <div
                    key={seg.key}
                    className={`flex items-center justify-between rounded border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                      isFlashing
                        ? 'border-amber-400/80 bg-amber-500/20 text-amber-100 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                        : 'border-slate-800/90 bg-[#070A12] text-slate-200 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#ECECE8] eink:text-[#141413]'
                    }`}
                  >
                    <span className="text-[10px] text-slate-400 eink:text-current/75">{seg.label}</span>
                    <span>{formatHex16(seg.value)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-1 font-mono text-[10px] text-slate-400 eink:text-[#4E4E4A]">
              CPU EFLAGS
            </div>
            <div className="grid grid-cols-2 gap-1">
              {flags.map((flag) => {
                const isFlashing = changedKeys.has(flag.key);
                return (
                  <div
                    key={flag.key}
                    title={`${flag.name} Flag (${flag.active ? '1' : '0'})`}
                    className={`flex items-center justify-between rounded border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                      isFlashing
                        ? 'border-amber-400/80 bg-amber-500/25 text-amber-100 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                        : flag.active
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                          : 'border-slate-800/90 bg-[#070A12] text-slate-500 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#ECECE8] eink:text-[#4E4E4A]'
                    }`}
                  >
                    <span className="font-semibold">{flag.label}</span>
                    <span>{flag.active ? '1' : '0'}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Live Stack Frame (0x7C00 ↓) */}
      <div className="mt-3 border-t border-slate-800/80 pt-2.5 eink:border-[rgba(20,20,19,0.2)]">
        <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400 eink:text-[#4E4E4A]">
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3 w-3 text-amber-400 eink:text-[#141413]" aria-hidden="true" />
            <span>Live Stack Frame (0x7C00 ↓)</span>
          </span>
          <span className="tabular-nums">SS:SP {formatHex16(cpu.ss)}:{formatHex16(cpu.esp)}</span>
        </div>

        <div className="divide-y divide-slate-800/70 rounded border border-slate-800/90 bg-[#070A12] font-mono text-[11px] tabular-nums eink:divide-[rgba(20,20,19,0.18)] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF]">
          {cpu.stackRows.map((row) => (
            <div
              key={row.offsetLabel}
              className="flex items-center justify-between gap-2 px-2.5 py-1"
            >
              <span className="text-slate-400 shrink-0 eink:text-[#4E4E4A]">{row.offsetLabel}</span>
              <span className="font-semibold text-amber-300 shrink-0 eink:text-[#141413]">
                {formatHex16(row.wordValue)}
              </span>
              <span className="truncate text-right text-[10px] text-slate-400 eink:text-[#4E4E4A]">
                {row.annotation}
              </span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
