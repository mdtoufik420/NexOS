import { useCallback, useEffect, useRef, useState } from 'react';
import { Power, ShieldAlert } from 'lucide-react';

export interface KernelPanicInfo {
  kind: 'vfs-destroy' | 'nmi-test';
  reason: string;
  triggerCommand: string;
}

interface KernelPanicOverlayProps {
  panic: KernelPanicInfo | null;
  onHardReboot: () => void;
}

export function KernelPanicOverlay({ panic, onHardReboot }: KernelPanicOverlayProps) {
  const rebootButtonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [isRebooting, setIsRebooting] = useState(false);

  const handleRebootClick = useCallback(() => {
    if (isRebooting) return;
    setIsRebooting(true);
    setVisible(false);
    window.setTimeout(() => {
      onHardReboot();
      setIsRebooting(false);
    }, 180);
  }, [isRebooting, onHardReboot]);

  useEffect(() => {
    if (!panic) {
      setVisible(false);
      setIsRebooting(false);
      return;
    }

    const rafId = window.requestAnimationFrame(() => setVisible(true));
    const focusTimer = window.setTimeout(() => {
      rebootButtonRef.current?.focus();
    }, 60);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleRebootClick();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [panic, handleRebootClick]);

  if (!panic) return null;

  const isVfsDestroy = panic.kind === 'vfs-destroy';

  const registers: { name: string; value: string; highlight?: boolean }[] = [
    { name: 'RIP', value: isVfsDestroy ? '0xffffffff812a4d80' : '0xffffffff8104b91c', highlight: true },
    { name: 'RSP', value: '0xffffc90000013e28' },
    { name: 'CS', value: '0010 (Ring 0)', highlight: true },
    { name: 'RAX', value: isVfsDestroy ? '0xfffffffffffffff7' : '0x00000000dead0001' },
    { name: 'RBX', value: '0xffff888104a2b000' },
    { name: 'RCX', value: '0x00007fff8a2b4108' },
    { name: 'RDX', value: '0x0000000000000009' },
    { name: 'RSI', value: '0xffff888100421c00' },
    { name: 'RDI', value: '0xffff888100004000' },
    { name: 'RBP', value: '0xffffc90000013e60' },
    { name: 'R08', value: '0x0000000000000001' },
    { name: 'R09', value: '0xffff88810290e400' },
    { name: 'R10', value: '0x0000000000000246' },
    { name: 'R11', value: '0x0000000000000202' },
    { name: 'R12', value: '0xffff888100004068' },
    { name: 'R13', value: '0xffff888101c80800' },
    { name: 'R14', value: '0x0000000000000000' },
    { name: 'R15', value: '0xffff88810018a000' },
    { name: 'CR2', value: isVfsDestroy ? '0x0000000000000008' : '0xffffffff8104b91c' },
    { name: 'CR3', value: '0x0000000104800000' },
    { name: 'RFLAGS', value: '0x00010246 [PF ZF IF]' }
  ];

  const callTrace = isVfsDestroy
    ? [
        { addr: 'ffffffff812a4d80', fn: 'vfs_unlink+0x80/0x140' },
        { addr: 'ffffffff812a7f12', fn: 'do_unlinkat+0x112/0x290' },
        { addr: 'ffffffff81005a54', fn: 'do_syscall_64+0x54/0x90' },
        { addr: 'ffffffff81a00093', fn: 'entry_SYSCALL_64_after_hwframe+0x63/0x6b' }
      ]
    : [
        { addr: 'ffffffff8104b91c', fn: 'nmi_watchdog_panic+0x1c/0x40' },
        { addr: 'ffffffff812a4d80', fn: 'vfs_unlink+0x80/0x140' },
        { addr: 'ffffffff812a7f12', fn: 'do_unlinkat+0x112/0x290' },
        { addr: 'ffffffff81005a54', fn: 'do_syscall_64+0x54/0x90' },
        { addr: 'ffffffff81a00093', fn: 'entry_SYSCALL_64_after_hwframe+0x63/0x6b' }
      ];

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="kernel-panic-title"
      aria-describedby="kernel-panic-reason"
      className={`fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-[#090204]/95 p-4 backdrop-blur-md transition-opacity duration-200 sm:p-6 eink:bg-[#ECECE8]/95 eink:backdrop-blur-none ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* Subtle red CRT scanline texture & crimson radial vignette */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 eink:hidden"
        style={{
          backgroundImage:
            'repeating-linear-gradient(0deg, rgba(239, 68, 68, 0.085) 0px, rgba(239, 68, 68, 0.085) 1px, transparent 1px, transparent 3px), radial-gradient(circle at 50% 40%, rgba(220, 38, 38, 0.14), transparent 72%)'
        }}
      />

      <div
        className={`relative my-auto w-full max-w-4xl rounded-xl border border-red-500/60 bg-[#0D0306]/95 p-5 font-mono text-red-100 shadow-[0_0_85px_rgba(239,68,68,0.32),inset_0_1px_0_0_rgba(248,113,113,0.22)] transition-transform duration-200 sm:p-7 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[4px_4px_0px_#141413] ${
          visible ? 'scale-100' : 'scale-95'
        }`}
      >
        {/* Alert Banner */}
        <div className="flex flex-col gap-3 rounded-lg border border-red-500/50 bg-red-950/60 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400 eink:text-[#F6F6F2]" aria-hidden="true" />
            <div>
              <h2
                id="kernel-panic-title"
                className="text-sm font-bold tracking-wider text-red-300 sm:text-base eink:text-[#F6F6F2]"
              >
                KERNEL PANIC - NOT SYNCING
              </h2>
              <p
                id="kernel-panic-reason"
                className="mt-1 text-xs leading-relaxed text-red-100 sm:text-[13px] eink:text-[#ECECE8]"
              >
                {panic.reason}
              </p>
            </div>
          </div>
          <span className="self-start rounded border border-red-500/40 bg-red-900/40 px-2.5 py-1 text-[11px] font-semibold text-red-200 whitespace-nowrap shrink-0 sm:self-center eink:border-[#F6F6F2]/40 eink:bg-[#F6F6F2]/15 eink:text-[#F6F6F2]">
            RING 0 HALT
          </span>
        </div>

        {/* Kernel Build Header */}
        <div className="mt-4 space-y-1 border-b border-red-900/60 pb-3 text-[11px] leading-relaxed text-red-200/85 sm:text-xs eink:border-[rgba(20,20,19,0.22)] eink:text-[#141413]">
          <div className="break-all">
            CPU: 0 PID: 1 Comm: init Tainted: G        D          2.4.0-nexos-amd64 #1
          </div>
          <div className="text-red-300/70 eink:text-[#4E4E4A]">
            Hardware name: NexCore Virtual/Native SMP x86_64 · Trigger: <code className="text-red-200 eink:font-semibold eink:text-[#141413]">{panic.triggerCommand}</code>
          </div>
        </div>

        {/* x86_64 Register Dump Grid */}
        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between text-xs font-semibold tracking-wide text-red-400/90 eink:text-[#141413]">
            <span>x86_64 Register Dump</span>
            <span className="text-red-300/75 eink:text-[#4E4E4A]">CPL = 0 (Supervisor Mode)</span>
          </div>
          <div className="grid grid-cols-1 gap-x-5 gap-y-1.5 rounded-lg border border-red-900/60 bg-[#070103]/85 p-3.5 text-xs tabular-nums sm:grid-cols-2 lg:grid-cols-3 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF]">
            {registers.map((reg) => (
              <div key={reg.name} className="flex items-center justify-between gap-2">
                <span className="font-semibold text-red-400 eink:text-[#4E4E4A]">{reg.name.padEnd(6, ' ')}:</span>
                <span
                  className={
                    reg.highlight ? 'font-semibold text-amber-300 eink:font-bold eink:underline eink:text-[#141413]' : 'text-red-100/90 eink:text-[#141413]'
                  }
                >
                  {reg.value}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Hexadecimal Call Trace */}
        <div className="mt-4">
          <div className="mb-2 text-xs font-semibold tracking-wide text-red-400/90 eink:text-[#141413]">
            Call Trace
          </div>
          <div className="rounded-lg border border-red-900/60 bg-[#070103]/85 p-3.5 text-xs leading-6 text-red-100/90 tabular-nums eink:border-[rgba(20,20,19,0.28)] eink:bg-[#E5E5DF] eink:text-[#141413]">
            <div className="text-red-300/70 eink:text-[#4E4E4A]">&lt;TASK&gt;</div>
            {callTrace.map((frame, index) => (
              <div key={`${frame.fn}-${index}`} className="pl-3 break-all">
                <span className="text-red-400/90 eink:text-[#4E4E4A]">[&lt;{frame.addr}&gt;]</span>{' '}
                <span className={index === 0 ? 'font-semibold text-amber-300 eink:font-bold eink:underline eink:text-[#141413]' : 'text-red-100 eink:text-[#141413]'}>
                  {frame.fn}
                </span>
              </div>
            ))}
            <div className="text-red-300/70 eink:text-[#4E4E4A]">&lt;/TASK&gt;</div>
            <div className="mt-1.5 border-t border-red-950/80 pt-1.5 text-[11px] text-red-300/80 eink:border-[rgba(20,20,19,0.22)] eink:text-[#4E4E4A]">
              ---[ end Kernel panic - not syncing: {panic.reason} ]---
            </div>
          </div>
        </div>

        {/* Recovery Action Bar */}
        <div className="mt-5 flex flex-col gap-3 border-t border-red-900/60 pt-4 sm:flex-row sm:items-center sm:justify-between eink:border-[rgba(20,20,19,0.22)]">
          <p className="text-xs text-red-200/80 eink:text-[#4E4E4A]">
            All userland Ring 3 processes halted. Press{' '}
            <kbd className="rounded border border-red-500/40 bg-red-950/80 px-1.5 py-0.5 text-[11px] font-semibold text-red-200 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]">
              Enter
            </kbd>{' '}
            or click to cold-boot and restore NexFS.
          </p>

          <button
            ref={rebootButtonRef}
            type="button"
            disabled={isRebooting}
            onClick={handleRebootClick}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-400/70 bg-gradient-to-r from-red-600 to-rose-500 px-5 py-2.5 text-xs font-bold tracking-wide text-white shadow-[0_0_26px_rgba(239,68,68,0.55)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_0_36px_rgba(248,113,113,0.85)] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:bg-none eink:text-[#F6F6F2] eink:shadow-none eink:hover:bg-[#2A2A28] eink:hover:shadow-none eink:hover:brightness-100 eink:focus-visible:outline-[#141413]"
          >
            <Power className="h-4 w-4" aria-hidden="true" />
            <span>Hard Reboot System</span>
          </button>
        </div>
      </div>
    </div>
  );
}
