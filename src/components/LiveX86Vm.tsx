import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Disc3,
  FileUp,
  HardDrive,
  Info,
  Keyboard,
  Monitor,
  Play,
  Power,
  RotateCcw,
  Send,
  Upload,
  X
} from 'lucide-react';
import { ScrollReveal } from './ScrollReveal';
import { useTheme } from '../context/ThemeContext';
import { BootSectorBuilderPanel } from './BootSectorBuilderPanel';
import {
  IDLE_CPU_SNAPSHOT,
  X86CpuSnapshot,
  X86RegisterInspector
} from './X86RegisterInspector';
import {
  BootSectorBuildResult,
  getKeystrokeAx,
  VGA_COLOR_OPTIONS
} from '../utils/bootSectorBuilder';

type VmImageId = 'nexos-iso' | 'linux' | 'freedos' | 'custom-file';

type BootMedium = 'CD-ROM ISO' | 'Floppy Disk' | 'Hard Disk';

type VmStatus =
  | 'Powered Off'
  | 'Checking /nexos.iso...'
  | 'Downloading Kernel & WASM...'
  | 'Booting SeaBIOS...'
  | 'Running';

type VmBackendMode = 'none' | 'v86' | 'builtin';

interface BootSectorMeta {
  banner: string;
  prompt: string;
  colorAttr: number;
  stringOffset: number;
}

interface CustomVmImage {
  name: string;
  sizeBytes: number;
  medium: BootMedium;
  buffer: ArrayBuffer;
  bootSectorMeta?: BootSectorMeta;
}

interface V86CpuInternals {
  reg32?: Int32Array | number[];
  sreg?: Uint16Array | number[];
  instruction_pointer?: number;
  flags?: number;
  get_real_eip?: () => number;
  get_eflags?: () => number;
  mem8?: Uint8Array;
}

interface V86Instance {
  add_listener?: (event: string, cb: (...args: unknown[]) => void) => void;
  remove_listener?: (event: string, cb: (...args: unknown[]) => void) => void;
  restart?: () => void;
  destroy?: () => void;
  keyboard_set_status?: (enabled: boolean) => void;
  keyboard_send_scancodes?: (codes: number[]) => void;
  v86?: {
    cpu?: V86CpuInternals;
  };
}

interface V86Constructor {
  new (options: Record<string, unknown>): V86Instance;
}

declare global {
  interface Window {
    V86?: V86Constructor;
    V86Starter?: V86Constructor;
  }
}

const V86_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/v86@latest/build/libv86.js';
const V86_WASM_URL = 'https://cdn.jsdelivr.net/npm/v86@latest/build/v86.wasm';
const V86_SEABIOS_URL = 'https://cdn.jsdelivr.net/gh/copy/v86@master/bios/seabios.bin';
const V86_VGABIOS_URL = 'https://cdn.jsdelivr.net/gh/copy/v86@master/bios/vgabios.bin';

let cachedSeabiosBuffer: ArrayBuffer | null = null;
let cachedVgabiosBuffer: ArrayBuffer | null = null;

const VM_IMAGES: Record<
  Exclude<VmImageId, 'custom-file'>,
  {
    label: string;
    archLabel: string;
    medium: BootMedium;
    defaultFilename: string;
    description: string;
  }
> = {
  'nexos-iso': {
    label: 'Custom NexOS ISO (/nexos.iso)',
    archLabel: 'x86_64 / i686 Protected Mode',
    medium: 'CD-ROM ISO',
    defaultFilename: '/nexos.iso',
    description:
      'Probes /public/nexos.iso to boot your custom NexOS kernel binary in v86, or launches the interactive NexOS VGA console fallback.'
  },
  linux: {
    label: 'Minimal Linux Kernel (Buildroot bzImage — 64MB RAM)',
    archLabel: 'i686 / x86 Protected Mode',
    medium: 'Hard Disk',
    defaultFilename: 'buildroot-bzimage.bin',
    description:
      'Boots a 32-bit x86 Linux kernel via SeaBIOS in WebAssembly (with built-in 80x25 VGA fallback console if external binaries are blocked).'
  },
  freedos: {
    label: 'FreeDOS Real-Mode Kernel',
    archLabel: '8086 / x86 Real Mode',
    medium: 'Floppy Disk',
    defaultFilename: 'freedos722.img',
    description:
      'Boots 16-bit Real-Mode FreeDOS via SeaBIOS (with built-in 80x25 VGA DOS console fallback if external binaries are blocked).'
  }
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function detectMediumForFile(filename: string, sizeBytes: number): BootMedium {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.iso')) return 'CD-ROM ISO';
  if (sizeBytes <= 2_949_120) return 'Floppy Disk';
  return 'Hard Disk';
}

function isDosProfile(image: VmImageId, customFilename?: string | null): boolean {
  if (image === 'freedos') return true;
  if (customFilename && /dos|x86boot/i.test(customFilename)) return true;
  return false;
}

function mediumBootLabel(medium: BootMedium): string {
  if (medium === 'Floppy Disk') return 'Floppy (A:)';
  if (medium === 'CD-ROM ISO') return 'CD-ROM (D:)';
  return 'Hard Disk (C:)';
}

async function fetchBinaryBuffer(url: string, timeoutMs = 1900): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { mode: 'cors', signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return await res.arrayBuffer();
  } finally {
    window.clearTimeout(timer);
  }
}

function loadV86Script(timeoutMs = 6000): Promise<V86Constructor> {
  if (typeof window !== 'undefined') {
    const existingCtor = window.V86 ?? window.V86Starter;
    if (existingCtor) return Promise.resolve(existingCtor);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      fn();
    };

    const timer = window.setTimeout(() => {
      finish(() => reject(new Error('Timed out loading jsDelivr libv86.js')));
    }, timeoutMs);

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${V86_SCRIPT_URL}"]`
    );

    const resolveCtor = () => {
      const ctor = window.V86 ?? window.V86Starter;
      if (ctor) {
        finish(() => resolve(ctor));
      } else {
        finish(() => reject(new Error('libv86.js did not expose window.V86')));
      }
    };

    if (existingScript) {
      if (existingScript.dataset.loaded === 'true') {
        resolveCtor();
        return;
      }
      if (existingScript.dataset.failed === 'true') {
        existingScript.remove();
      } else {
        existingScript.addEventListener('load', resolveCtor, { once: true });
        existingScript.addEventListener(
          'error',
          () => finish(() => reject(new Error('Failed to load libv86.js'))),
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement('script');
    script.src = V86_SCRIPT_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolveCtor();
    };
    script.onerror = () => {
      script.dataset.failed = 'true';
      finish(() => reject(new Error('Blocked loading libv86.js')));
    };
    document.head.appendChild(script);
  });
}

function runBuiltinVmCommand(
  rawCmd: string,
  image: VmImageId,
  customMeta: { name: string; medium: BootMedium } | null
): { lines: string[]; action?: 'clear' | 'reboot' | 'poweroff' } {
  const trimmed = rawCmd.trim();
  if (!trimmed) return { lines: [] };

  const parts = trimmed.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const arg = parts.slice(1).join(' ');

  if (cmd === 'clear' || cmd === 'cls') {
    return { lines: [], action: 'clear' };
  }
  if (cmd === 'reboot') {
    return {
      lines: ['Broadcast message from root@nexos-vm (tty1): System is rebooting NOW...'],
      action: 'reboot'
    };
  }
  if (cmd === 'poweroff' || cmd === 'halt' || cmd === 'shutdown') {
    return {
      lines: ['ACPI: Preparing to enter system sleep state S5 (System Halted).'],
      action: 'poweroff'
    };
  }

  const isDos = isDosProfile(image, customMeta?.name);

  if (isDos) {
    if (cmd === 'help') {
      return {
        lines: [
          'FreeDOS 1.3 Built-in VGA Console Commands:',
          '  VER    - Display DOS kernel & CPU mode',
          '  MEM    - Show conventional & extended memory map',
          '  DIR    - List files on drive A:',
          '  CLS    - Clear VGA display buffer',
          '  REBOOT - Warm-boot SeaBIOS',
          '  HALT   - Power off virtual machine'
        ]
      };
    }
    if (cmd === 'ver' || cmd === 'uname') {
      return {
        lines: ['FreeDOS kernel build 2043 [8086 Real Mode · SeaBIOS 1.16.3-nexos]']
      };
    }
    if (cmd === 'mem' || cmd === 'free') {
      return {
        lines: [
          'Memory Type        Total       Used       Free',
          '----------------  --------   --------   --------',
          'Conventional          640K        76K       564K',
          'Upper                  96K        18K        78K',
          'Extended (XMS)     64,512K     1,024K    63,488K'
        ]
      };
    }
    if (cmd === 'dir' || cmd === 'ls') {
      return {
        lines: [
          ' Volume in drive A is FREEDOS_VM',
          ' Directory of A:\\',
          'KERNEL   SYS        46,685  11-27-26  12:00a',
          'COMMAND  COM        67,210  11-27-26  12:00a',
          'FDCONFIG SYS           412  11-27-26  12:00a',
          'AUTOEXEC BAT           284  11-27-26  12:00a',
          '        4 file(s)        114,591 bytes'
        ]
      };
    }
    if (cmd === 'echo') {
      return { lines: [arg] };
    }
    return { lines: [`Bad command or file name - "${parts[0]}" (type HELP)`] };
  }

  // Linux / NexOS VM commands
  if (cmd === 'help') {
    return {
      lines: [
        'NexOS Minimal VM (/bin/nexsh on tty1) — Available Commands:',
        '  uname -a          Show x86 kernel & architecture info',
        '  ls [-la]          List root filesystem directory',
        '  pwd               Print working directory',
        '  cat /proc/cpuinfo Read virtual x86 CPU & flags',
        '  cat /proc/meminfo Read 64 MiB physical memory map',
        '  free [-m]         Display RAM usage summary',
        '  ps                List active Ring 0 / Ring 3 processes',
        '  dmesg             Print kernel boot ring buffer',
        '  echo <text>       Print text to tty1',
        '  clear             Clear 80x25 VGA screen',
        '  reboot / poweroff Restart or halt the virtual machine'
      ]
    };
  }

  if (cmd === 'uname') {
    return {
      lines: [
        customMeta
          ? `NexOS nexos-vm 2.4.0-x86 #1 SMP (${customMeta.name} · ${customMeta.medium})`
          : 'Linux nexos-vm 2.4.0-x86 #1 SMP PREEMPT i686 NexOS-v86 GNU/Linux'
      ]
    };
  }

  if (cmd === 'pwd') {
    return { lines: ['/root'] };
  }

  if (cmd === 'ls') {
    if (arg.includes('-l') || arg.includes('-a')) {
      return {
        lines: [
          'total 32',
          'drwxr-xr-x  2 root root 4096 Nov 28 00:05 .',
          'drwxr-xr-x 11 root root 4096 Nov 28 00:05 ..',
          '-rw-r--r--  1 root root  248 Nov 28 00:05 .profile',
          'drwxr-xr-x  2 root root 4096 Nov 28 00:05 bin',
          'drwxr-xr-x  2 root root 4096 Nov 28 00:05 boot',
          'drwxr-xr-x  2 root root 4096 Nov 28 00:05 etc',
          'drwxr-xr-x  2 root root 4096 Nov 28 00:05 proc',
          '-rw-r--r--  1 root root  192 Nov 28 00:05 readme.txt'
        ]
      };
    }
    return {
      lines: ['bin/   boot/   dev/   etc/   home/   proc/   root/   tmp/   usr/   readme.txt']
    };
  }

  if (cmd === 'cat') {
    if (!arg) {
      return { lines: ['cat: missing file operand (try: cat /proc/cpuinfo)'] };
    }
    if (arg === '/proc/cpuinfo') {
      return {
        lines: [
          'processor       : 0',
          'vendor_id       : GenuineIntel',
          'model name      : NexOS v86 Virtual CPU (Protected Mode)',
          'cpu MHz         : 1000.000',
          'cache size      : 512 KB',
          'flags           : fpu vme de pse tsc msr pae cx8 apic sep mtrr pge mmx sse sse2'
        ]
      };
    }
    if (arg === '/proc/meminfo') {
      return {
        lines: [
          'MemTotal:          65536 kB',
          'MemFree:           50716 kB',
          'MemAvailable:      54812 kB',
          'Buffers:            1536 kB',
          'Cached:             2560 kB',
          'PageTables:          384 kB'
        ]
      };
    }
    if (arg === 'readme.txt' || arg === '/root/readme.txt') {
      return {
        lines: [
          'NexOS 80x25 VGA Text-Mode x86 Virtual Machine (tty1)',
          '64 MiB RAM · SeaBIOS 1.16.3-nexos · Protected Mode Ring 0/3 Active'
        ]
      };
    }
    return { lines: [`cat: ${arg}: No such file or directory`] };
  }

  if (cmd === 'free') {
    if (arg.includes('-m')) {
      return {
        lines: [
          '               total        used        free      shared  buff/cache   available',
          'Mem:              64          14          49           0           4          53',
          'Swap:              0           0           0'
        ]
      };
    }
    return {
      lines: [
        '               total        used        free      shared  buff/cache   available',
        'Mem:           65536       14820       50716           0        4096       54812',
        'Swap:              0           0           0'
      ]
    };
  }

  if (cmd === 'ps') {
    return {
      lines: [
        '  PID USER     VSZ   STAT COMMAND',
        '    1 root    1840   S    /sbin/init',
        '    9 root       0   IW   [kworker/0:0]',
        '   14 root       0   S    [eevdf_sched]',
        '   42 root    2416   S    /bin/nexsh --tty=/dev/tty1',
        '   48 root    1620   R    ps'
      ]
    };
  }

  if (cmd === 'dmesg') {
    return {
      lines: [
        '[    0.000000] NexOS kernel version 2.4.0-x86 (gcc-14.2) #1 SMP',
        '[    0.041200] BIOS-e820: [mem 0x0000000000000000-0x000000000009fbff] usable',
        '[    0.088410] BIOS-e820: [mem 0x0000000000100000-0x0000000003ffffff] usable (64 MiB)',
        '[    0.142080] Initializing CPU0, APIC, Paging, VFS root',
        '[    0.388120] APIC timer calibrated @ 1000 Hz · 4-level Paging active',
        '[    0.715400] VFS: Mounted root (nexfs readonly) on /dev/sda1',
        '[    1.042900] Starting /bin/nexsh on tty1...'
      ]
    };
  }

  if (cmd === 'echo') {
    return { lines: [arg] };
  }

  return { lines: [`-nexsh: ${parts[0]}: not found (type 'help')`] };
}

export function LiveX86Vm() {
  const { isEink } = useTheme();
  const [selectedImage, setSelectedImage] = useState<VmImageId>('nexos-iso');
  const [customImage, setCustomImage] = useState<CustomVmImage | null>(null);
  const [publicIsoSizeBytes, setPublicIsoSizeBytes] = useState<number | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [status, setStatus] = useState<VmStatus>('Powered Off');
  const [backendMode, setBackendMode] = useState<VmBackendMode>('none');
  const [vgaMode, setVgaMode] = useState<string>('80x25 Text / SVGA');
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState<boolean>(false);
  const [isoHintBanner, setIsoHintBanner] = useState<string | null>(null);
  const [fileWarningToast, setFileWarningToast] = useState<string | null>(null);
  const [cpuSnapshot, setCpuSnapshot] = useState<X86CpuSnapshot>(IDLE_CPU_SNAPSHOT);
  const [changedRegKeys, setChangedRegKeys] = useState<Set<string>>(new Set());

  // Built-in 80x25 VGA Text-Mode console state
  const [vgaLines, setVgaLines] = useState<string[]>([]);
  const [vgaReady, setVgaReady] = useState<boolean>(false);
  const [vgaInput, setVgaInput] = useState<string>('');
  const [vgaHistory, setVgaHistory] = useState<string[]>([]);
  const [vgaHistoryIdx, setVgaHistoryIdx] = useState<number>(-1);

  const screenContainerRef = useRef<HTMLDivElement>(null);
  const bezelRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const emulatorRef = useRef<V86Instance | null>(null);
  const bootSeqRef = useRef<number>(0);
  const timersRef = useRef<number[]>([]);
  const warningTimerRef = useRef<number | null>(null);
  const regFlashTimerRef = useRef<number | null>(null);
  const keystrokeReturnTimerRef = useRef<number | null>(null);
  const lastKeystrokeTimeRef = useRef<number>(0);
  const cpuSnapshotRef = useRef<X86CpuSnapshot>(IDLE_CPU_SNAPSHOT);
  const activeImageRef = useRef<VmImageId>('nexos-iso');
  const customImageRef = useRef<CustomVmImage | null>(null);

  const commitCpuSnapshot = useCallback(
    (nextOrUpdater: X86CpuSnapshot | ((prev: X86CpuSnapshot) => X86CpuSnapshot)) => {
      const prev = cpuSnapshotRef.current;
      const next =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;

      const changed = new Set<string>();
      if ((prev.eax >>> 0) !== (next.eax >>> 0)) changed.add('EAX');
      if ((prev.ebx >>> 0) !== (next.ebx >>> 0)) changed.add('EBX');
      if ((prev.ecx >>> 0) !== (next.ecx >>> 0)) changed.add('ECX');
      if ((prev.edx >>> 0) !== (next.edx >>> 0)) changed.add('EDX');
      if ((prev.esi >>> 0) !== (next.esi >>> 0)) changed.add('ESI');
      if ((prev.edi >>> 0) !== (next.edi >>> 0)) changed.add('EDI');
      if ((prev.esp >>> 0) !== (next.esp >>> 0)) changed.add('ESP');
      if ((prev.ebp >>> 0) !== (next.ebp >>> 0)) changed.add('EBP');
      if ((prev.eip >>> 0) !== (next.eip >>> 0)) changed.add('EIP');
      if ((prev.cs & 0xffff) !== (next.cs & 0xffff)) changed.add('CS');
      if ((prev.ds & 0xffff) !== (next.ds & 0xffff)) changed.add('DS');
      if ((prev.es & 0xffff) !== (next.es & 0xffff)) changed.add('ES');
      if ((prev.ss & 0xffff) !== (next.ss & 0xffff)) changed.add('SS');
      if (prev.zf !== next.zf) changed.add('ZF');
      if (prev.cf !== next.cf) changed.add('CF');
      if (prev.sf !== next.sf) changed.add('SF');
      if (prev.ifFlag !== next.ifFlag) changed.add('IF');

      cpuSnapshotRef.current = next;
      setCpuSnapshot(next);

      if (changed.size > 0) {
        setChangedRegKeys(changed);
        if (regFlashTimerRef.current !== null) {
          window.clearTimeout(regFlashTimerRef.current);
        }
        regFlashTimerRef.current = window.setTimeout(() => {
          setChangedRegKeys(new Set());
          regFlashTimerRef.current = null;
        }, 420);
      }
    },
    []
  );

  const clearAllTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    if (keystrokeReturnTimerRef.current !== null) {
      window.clearTimeout(keystrokeReturnTimerRef.current);
      keystrokeReturnTimerRef.current = null;
    }
  }, []);

  const destroyV86Instance = useCallback(() => {
    if (emulatorRef.current) {
      try {
        emulatorRef.current.keyboard_set_status?.(false);
        emulatorRef.current.destroy?.();
      } catch {
        // Ignore teardown errors from partially initialized v86 instances
      }
      emulatorRef.current = null;
    }
    if (screenContainerRef.current) {
      const textDiv = screenContainerRef.current.querySelector('.v86-text-layer');
      const canvas = screenContainerRef.current.querySelector('.v86-canvas-layer') as HTMLCanvasElement | null;
      if (textDiv) textDiv.textContent = '';
      if (canvas) canvas.style.display = 'none';
    }
  }, []);

  const resetAllState = useCallback(() => {
    clearAllTimers();
    destroyV86Instance();
    setBackendMode('none');
    setKeyboardFocused(false);
    setDownloadProgress(null);
    setIsoHintBanner(null);
    setVgaLines([]);
    setVgaReady(false);
    setVgaInput('');
    setVgaHistoryIdx(-1);
    commitCpuSnapshot(IDLE_CPU_SNAPSHOT);
  }, [clearAllTimers, commitCpuSnapshot, destroyV86Instance]);

  useEffect(() => {
    return () => {
      bootSeqRef.current += 1;
      clearAllTimers();
      destroyV86Instance();
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current);
      }
      if (regFlashTimerRef.current !== null) {
        window.clearTimeout(regFlashTimerRef.current);
      }
    };
  }, [clearAllTimers, destroyV86Instance]);

  useEffect(() => {
    if (backendMode === 'builtin' && bezelRef.current) {
      bezelRef.current.scrollTop = bezelRef.current.scrollHeight;
    }
  }, [vgaLines, vgaReady, vgaInput, backendMode]);

  useEffect(() => {
    if (!keyboardFocused) return;

    const handleDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (bezelRef.current && target && !bezelRef.current.contains(target)) {
        emulatorRef.current?.keyboard_set_status?.(false);
        setKeyboardFocused(false);
      }
    };

    document.addEventListener('mousedown', handleDocMouseDown);
    return () => document.removeEventListener('mousedown', handleDocMouseDown);
  }, [keyboardFocused]);

  // Live v86 WebAssembly CPU Register & Stack Polling
  useEffect(() => {
    if (backendMode !== 'v86' || (status !== 'Running' && status !== 'Booting SeaBIOS...')) {
      return;
    }

    const pollId = window.setInterval(() => {
      const cpu = emulatorRef.current?.v86?.cpu;
      if (!cpu) return;

      try {
        const reg32 = cpu.reg32;
        const sreg = cpu.sreg;
        if (!reg32 || reg32.length < 8 || !sreg || sreg.length < 4) return;

        const rawEip =
          typeof cpu.get_real_eip === 'function'
            ? cpu.get_real_eip()
            : typeof cpu.instruction_pointer === 'number'
              ? cpu.instruction_pointer
              : cpuSnapshotRef.current.eip;

        const eflags =
          typeof cpu.get_eflags === 'function'
            ? cpu.get_eflags()
            : typeof cpu.flags === 'number'
              ? cpu.flags
              : 0x0202;

        const esVal = sreg[0] & 0xffff;
        const csVal = sreg[1] & 0xffff;
        const ssVal = sreg[2] & 0xffff;
        const dsVal = sreg[3] & 0xffff;
        const espVal = reg32[4] >>> 0;

        const recentKeystroke = Date.now() - lastKeystrokeTimeRef.current < 700;
        const eaxVal = recentKeystroke ? cpuSnapshotRef.current.eax : (reg32[0] >>> 0);

        const mem8 = cpu.mem8;
        const isRealLike = csVal === 0 || (ssVal === 0 && espVal <= 0xffff);
        const stackBaseLinear = isRealLike ? ((ssVal << 4) + (espVal & 0xffff)) >>> 0 : espVal;

        const readWordAt = (offset: number, fallback: number): number => {
          const addr = (stackBaseLinear + offset) >>> 0;
          if (mem8 && addr + 1 < mem8.length) {
            return (mem8[addr] | (mem8[addr + 1] << 8)) & 0xffff;
          }
          return fallback;
        };

        const activeBootMeta =
          activeImageRef.current === 'custom-file' ? customImageRef.current?.bootSectorMeta : undefined;

        const modeLabel = activeBootMeta
          ? '16-bit Real Mode (MBR)'
          : csVal === 0 && (rawEip >>> 0) >= 0x7c00 && (rawEip >>> 0) <= 0x7dff
            ? '16-bit Real Mode (0x7C00)'
            : csVal === 0x0010 || (rawEip >>> 0) >= 0x100000
              ? '32-bit Protected Mode'
              : 'v86 Real / Protected';

        commitCpuSnapshot({
          eax: eaxVal,
          ebx: reg32[3] >>> 0,
          ecx: reg32[1] >>> 0,
          edx: reg32[2] >>> 0,
          esi: reg32[6] >>> 0,
          edi: reg32[7] >>> 0,
          esp: espVal,
          ebp: reg32[5] >>> 0,
          eip: rawEip >>> 0,
          cs: csVal,
          ds: dsVal,
          es: esVal,
          ss: ssVal,
          cf: (eflags & 0x0001) !== 0,
          zf: (eflags & 0x0040) !== 0,
          sf: (eflags & 0x0080) !== 0,
          ifFlag: (eflags & 0x0200) !== 0,
          modeLabel,
          syncSource: 'v86',
          stackRows: [
            {
              offsetLabel: '[SP+00]',
              wordValue: readWordAt(0, cpuSnapshotRef.current.stackRows[0]?.wordValue ?? 0x7c00),
              annotation: 'Stack Top Word'
            },
            {
              offsetLabel: '[SP+02]',
              wordValue: readWordAt(2, cpuSnapshotRef.current.stackRows[1]?.wordValue ?? 0x0000),
              annotation: 'Saved Frame / CS'
            },
            {
              offsetLabel: '[SP+04]',
              wordValue: readWordAt(4, eflags & 0xffff),
              annotation: 'Flags / Context'
            },
            {
              offsetLabel: '[SP+06]',
              wordValue: readWordAt(6, 0xaa55),
              annotation: 'Boot / Stack Word'
            }
          ]
        });
      } catch {
        // Gracefully ignore transient reads while v86 WASM memory reallocates
      }
    }, 250);

    return () => window.clearInterval(pollId);
  }, [backendMode, commitCpuSnapshot, status]);

  const startBuiltinVgaBoot = useCallback(
    (imageToBoot: VmImageId, seq: number, hintMessage: string | null = null) => {
      if (bootSeqRef.current !== seq) return;
      clearAllTimers();
      destroyV86Instance();

      activeImageRef.current = imageToBoot;
      setBackendMode('builtin');
      setDownloadProgress(null);
      setVgaMode('80x25 Text Mode');
      setVgaReady(false);
      setVgaInput('');
      setIsoHintBanner(hintMessage);
      setStatus('Booting SeaBIOS...');

      const loadedCustom = imageToBoot === 'custom-file' ? customImageRef.current : null;
      const bootMeta = loadedCustom?.bootSectorMeta;
      const isDos = !bootMeta && isDosProfile(imageToBoot, loadedCustom?.name);

      // Phase 0 (SeaBIOS POST)
      commitCpuSnapshot({
        eax: 0x00000000,
        ebx: 0x00000000,
        ecx: 0x00000001,
        edx: 0x00000080,
        esi: 0x00000000,
        edi: 0x00000000,
        esp: 0x00007c00,
        ebp: 0x00000000,
        eip: 0x0000e05b,
        cs: 0xf000,
        ds: 0x0000,
        es: 0x0000,
        ss: 0x0000,
        zf: false,
        cf: false,
        sf: false,
        ifFlag: true,
        modeLabel: 'SeaBIOS POST (16-bit)',
        syncSource: 'realtime',
        stackRows: [
          { offsetLabel: '[SP+00]', wordValue: 0xe05b, annotation: 'POST Entry Vec' },
          { offsetLabel: '[SP+02]', wordValue: 0xf000, annotation: 'BIOS ROM Seg' },
          { offsetLabel: '[SP+04]', wordValue: 0x0202, annotation: 'Initial EFLAGS' },
          { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Sig Check' }
        ]
      });

      // Phase 1 (0 - 0.9s): Classic SeaBIOS POST output
      setVgaLines([
        'SeaBIOS (version 1.16.3-nexos)',
        'Machine UUID 8a4f2c10-9e3b-4d7a-b512-001122334455',
        ''
      ]);

      const t1 = window.setTimeout(() => {
        if (bootSeqRef.current !== seq) return;
        setVgaLines((prev) => [
          ...prev,
          '65536K Base Memory OK · A20 Gate Enabled (64 MiB)',
          bootMeta
            ? `Booting from Floppy (A:): ${loadedCustom?.name ?? 'nexos_custom_boot.bin'} (512 B MBR, ORG 0x7C00, sig 0x55AA)...`
            : loadedCustom
              ? `Booting from ${mediumBootLabel(loadedCustom.medium)}: ${loadedCustom.name} (${formatFileSize(loadedCustom.sizeBytes)})...`
              : isDos
                ? 'Booting from Floppy (A:): FreeDOS Real-Mode Kernel...'
                : imageToBoot === 'nexos-iso'
                  ? 'Booting NexOS Built-in VGA Console (ELF64 Kernel)...'
                  : 'Booting from Hard Disk (C:): ELF64 Kernel...'
        ]);

        // SeaBIOS -> 0x7C00 Boot Sector Handoff
        commitCpuSnapshot({
          eax: bootMeta ? 0x00000003 : 0x00000000,
          ebx: bootMeta ? bootMeta.colorAttr : 0x00000000,
          ecx: 0x00000000,
          edx: 0x00000000,
          esi: bootMeta ? 0x00007c00 + bootMeta.stringOffset : 0x00007c00,
          edi: 0x00000000,
          esp: 0x00007c00,
          ebp: 0x00000000,
          eip: 0x00007c00,
          cs: 0x0000,
          ds: 0x0000,
          es: 0x0000,
          ss: 0x0000,
          zf: true,
          cf: false,
          sf: false,
          ifFlag: true,
          modeLabel: 'SeaBIOS -> 0x7C00',
          syncSource: 'realtime',
          stackRows: [
            { offsetLabel: '[SP+00]', wordValue: 0x7c00, annotation: 'MBR Entry ORG' },
            { offsetLabel: '[SP+02]', wordValue: 0x0000, annotation: 'Segment CS=0000' },
            { offsetLabel: '[SP+04]', wordValue: 0x0202, annotation: 'BIOS EFLAGS' },
            { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Boot Sig' }
          ]
        });
      }, 350);

      // Phase 2 (0.95s): Kernel init or Custom 512B MBR INT 0x10 print loop
      const t2 = window.setTimeout(() => {
        if (bootSeqRef.current !== seq) return;
        if (bootMeta) {
          const firstCharCode = (bootMeta.banner.charCodeAt(0) || 0x4e) & 0x7f;
          setVgaLines([
            bootMeta.banner,
            'NexOS Real-Mode 512B MBR [0x7C00] Ready.'
          ]);
          commitCpuSnapshot({
            eax: 0x00000e00 | firstCharCode,
            ebx: bootMeta.colorAttr & 0xff,
            ecx: 0x00000000,
            edx: 0x0000184f,
            esi: 0x00007c00 + bootMeta.stringOffset + bootMeta.banner.length,
            edi: 0x0000b800,
            esp: 0x00007bfa,
            ebp: 0x00000000,
            eip: 0x00007c31,
            cs: 0x0000,
            ds: 0x0000,
            es: 0x0000,
            ss: 0x0000,
            zf: false,
            cf: false,
            sf: false,
            ifFlag: true,
            modeLabel: 'INT 0x10 Print Loop',
            syncSource: 'realtime',
            stackRows: [
              { offsetLabel: '[SP+00]', wordValue: 0x7c33, annotation: 'INT 0x10 ret' },
              { offsetLabel: '[SP+02]', wordValue: 0x0000, annotation: 'Saved CS' },
              { offsetLabel: '[SP+04]', wordValue: 0x0202, annotation: 'Saved FLAGS' },
              { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Boot Sig' }
            ]
          });
          return;
        }

        setVgaLines((prev) => [
          ...prev,
          '',
          ...(isDos
            ? [
                'FreeDOS kernel version 2043 (8086 Real Mode)',
                'HIMEMX 3.34: Extended memory XMS enabled (64 MiB)'
              ]
            : [
                '[    0.000000] NexOS kernel version 2.4.0-x86 (gcc-14.2) #1 SMP',
                '[    0.142080] Initializing CPU0, APIC, Paging, VFS root'
              ])
        ]);

        if (isDos) {
          commitCpuSnapshot({
            eax: 0x00000e46,
            ebx: 0x00000007,
            ecx: 0x00000000,
            edx: 0x00000000,
            esi: 0x00001240,
            edi: 0x0000b800,
            esp: 0x0000fff8,
            ebp: 0x00000000,
            eip: 0x000014a2,
            cs: 0x0060,
            ds: 0x0060,
            es: 0x0060,
            ss: 0x0060,
            zf: false,
            cf: false,
            sf: false,
            ifFlag: true,
            modeLabel: '16-bit Real Mode (DOS)',
            syncSource: 'realtime',
            stackRows: [
              { offsetLabel: '[SP+00]', wordValue: 0x14a4, annotation: 'INT 0x10 ret' },
              { offsetLabel: '[SP+02]', wordValue: 0x0060, annotation: 'DOS Kernel CS' },
              { offsetLabel: '[SP+04]', wordValue: 0x0246, annotation: 'DOS FLAGS' },
              { offsetLabel: '[SP+06]', wordValue: 0x0e46, annotation: 'Saved AX' }
            ]
          });
        } else {
          commitCpuSnapshot({
            eax: 0x00000001,
            ebx: 0x00100000,
            ecx: 0x00000000,
            edx: 0x000003f8,
            esi: 0xc0324000,
            edi: 0xc0400000,
            esp: 0xc03f8ffc,
            ebp: 0xc03f8ffc,
            eip: 0xc0100000,
            cs: 0x0010,
            ds: 0x0018,
            es: 0x0018,
            ss: 0x0018,
            zf: false,
            cf: false,
            sf: false,
            ifFlag: false,
            modeLabel: '32-bit Protected Mode',
            syncSource: 'realtime',
            stackRows: [
              { offsetLabel: '[SP+00]', wordValue: 0x0000, annotation: 'start_kernel()' },
              { offsetLabel: '[SP+02]', wordValue: 0x0010, annotation: 'Kernel CS' },
              { offsetLabel: '[SP+04]', wordValue: 0x0002, annotation: 'Paging CR0.PG' },
              { offsetLabel: '[SP+06]', wordValue: 0xc03f, annotation: 'Stack High16' }
            ]
          });
        }
      }, 950);

      const t3 = window.setTimeout(() => {
        if (bootSeqRef.current !== seq) return;
        if (bootMeta) return;
        setVgaLines((prev) => [
          ...prev,
          ...(isDos
            ? ['DEVICE=COMMAND.COM /P /E:512 initialized']
            : [
                '[    0.715400] VFS: Mounted root (nexfs readonly) on /dev/sda1',
                '[    1.042900] Starting /bin/nexsh on tty1...'
              ])
        ]);
      }, 1550);

      // Phase 3: Interactive VGA Text Console
      const t4 = window.setTimeout(
        () => {
          if (bootSeqRef.current !== seq) return;
          setStatus('Running');
          setVgaReady(true);
          setKeyboardFocused(true);

          if (bootMeta) {
            setVgaLines((prev) => [
              ...prev,
              "Interactive INT 0x16 / INT 0x10 echo active. Type directly, press Enter, or type 'reboot'."
            ]);
            commitCpuSnapshot({
              eax: 0x00000000,
              ebx: bootMeta.colorAttr & 0xff,
              ecx: 0x00000000,
              edx: 0x0000184f,
              esi: 0x00007c00 + bootMeta.stringOffset + bootMeta.banner.length + bootMeta.prompt.length + 38,
              edi: 0x0000b800,
              esp: 0x00007c00,
              ebp: 0x00000000,
              eip: 0x00007c37,
              cs: 0x0000,
              ds: 0x0000,
              es: 0x0000,
              ss: 0x0000,
              zf: true,
              cf: false,
              sf: false,
              ifFlag: true,
              modeLabel: '16-bit Real Mode (INT 16h)',
              syncSource: 'realtime',
              stackRows: [
                { offsetLabel: '[SP+00]', wordValue: 0x7c00, annotation: 'MBR Stack Top' },
                { offsetLabel: '[SP+02]', wordValue: 0x0000, annotation: 'Saved CS' },
                { offsetLabel: '[SP+04]', wordValue: 0x0246, annotation: 'EFLAGS (IF+ZF)' },
                { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Boot Sig' }
              ]
            });
          } else {
            setVgaLines((prev) => [
              ...prev,
              '',
              ...(isDos
                ? [
                    loadedCustom
                      ? `FreeDOS 1.3 Live Console (${loadedCustom.name}) — 80x25 Text Mode`
                      : 'FreeDOS 1.3 VGA Console Ready (80x25 Text Mode)',
                    "Type 'dir', 'ver', 'mem', 'cls', 'help', or 'reboot'."
                  ]
                : [
                    'nexos-vm login: root (automatic login)',
                    "Type 'help', 'uname -a', 'ls', 'cat /proc/cpuinfo', 'free', 'ps', 'dmesg', or 'reboot'."
                  ])
            ]);

            if (isDos) {
              commitCpuSnapshot({
                eax: 0x00000000,
                ebx: 0x00000007,
                ecx: 0x00000000,
                edx: 0x00000000,
                esi: 0x00002100,
                edi: 0x0000b800,
                esp: 0x0000fffe,
                ebp: 0x00000000,
                eip: 0x00002104,
                cs: 0x009c,
                ds: 0x009c,
                es: 0x009c,
                ss: 0x009c,
                zf: true,
                cf: false,
                sf: false,
                ifFlag: true,
                modeLabel: '16-bit Real Mode (DOS)',
                syncSource: 'realtime',
                stackRows: [
                  { offsetLabel: '[SP+00]', wordValue: 0x2104, annotation: 'INT 0x16 Loop' },
                  { offsetLabel: '[SP+02]', wordValue: 0x009c, annotation: 'COMMAND CS' },
                  { offsetLabel: '[SP+04]', wordValue: 0x0246, annotation: 'CPU EFLAGS' },
                  { offsetLabel: '[SP+06]', wordValue: 0x0000, annotation: 'Return Zero' }
                ]
              });
            } else {
              commitCpuSnapshot({
                eax: 0x00000000,
                ebx: 0x00000001,
                ecx: 0x00000000,
                edx: 0x000003f8,
                esi: 0xc0324180,
                edi: 0xc0400000,
                esp: 0xc03f8fb0,
                ebp: 0xc03f8fe8,
                eip: 0xc0104820,
                cs: 0x0010,
                ds: 0x0018,
                es: 0x0018,
                ss: 0x0018,
                zf: true,
                cf: false,
                sf: false,
                ifFlag: true,
                modeLabel: '32-bit Protected Mode',
                syncSource: 'realtime',
                stackRows: [
                  { offsetLabel: '[SP+00]', wordValue: 0x4820, annotation: 'tty1_read()' },
                  { offsetLabel: '[SP+02]', wordValue: 0x0010, annotation: 'Kernel CS' },
                  { offsetLabel: '[SP+04]', wordValue: 0x0246, annotation: 'EFLAGS (IF+ZF)' },
                  { offsetLabel: '[SP+06]', wordValue: 0x8fe8, annotation: 'Saved EBP' }
                ]
              });
            }
          }

          window.setTimeout(() => {
            screenContainerRef.current?.focus({ preventScroll: true });
          }, 30);
        },
        bootMeta ? 1450 : 2150
      );

      timersRef.current.push(t1, t2, t3, t4);
    },
    [clearAllTimers, commitCpuSnapshot, destroyV86Instance]
  );

  const bootV86WithOptions = useCallback(
    async (
      imageToBoot: VmImageId,
      mediaConfig: Record<string, unknown>,
      seq: number,
      fallbackHint: string | null
    ) => {
      let fallbackTriggered = false;
      const triggerSeamlessFallback = () => {
        if (fallbackTriggered || bootSeqRef.current !== seq) return;
        fallbackTriggered = true;
        window.removeEventListener('unhandledrejection', handleUnhandledRejection);
        startBuiltinVgaBoot(imageToBoot, seq, fallbackHint);
      };

      const handleUnhandledRejection = () => {
        triggerSeamlessFallback();
      };
      window.addEventListener('unhandledrejection', handleUnhandledRejection);

      // Guaranteed 2000ms screen output watchdog: never leave screen black if BIOS fetch fails or v86 renders nothing
      const screenCheckWatchdog = window.setTimeout(() => {
        if (fallbackTriggered || bootSeqRef.current !== seq) return;
        const containerEl = screenContainerRef.current;
        const textLayer = containerEl?.querySelector('.v86-text-layer') as HTMLElement | null;
        const canvasLayer = containerEl?.querySelector('.v86-canvas-layer') as HTMLCanvasElement | null;
        const hasVisibleText = (textLayer?.textContent ?? '').trim().length > 0;
        const hasVisibleCanvas =
          Boolean(canvasLayer) &&
          canvasLayer!.style.display !== 'none' &&
          canvasLayer!.width > 0 &&
          canvasLayer!.height > 0;

        if (!hasVisibleText && !hasVisibleCanvas) {
          triggerSeamlessFallback();
        }
      }, 2000);
      timersRef.current.push(screenCheckWatchdog);

      try {
        setDownloadProgress('libv86.js & SeaBIOS');
        const [V86Ctor, seabiosBuf, vgabiosBuf] = await Promise.all([
          loadV86Script(1850),
          cachedSeabiosBuffer
            ? Promise.resolve(cachedSeabiosBuffer)
            : fetchBinaryBuffer(V86_SEABIOS_URL, 1850).then((buf) => {
                cachedSeabiosBuffer = buf;
                return buf;
              }),
          cachedVgabiosBuffer
            ? Promise.resolve(cachedVgabiosBuffer)
            : fetchBinaryBuffer(V86_VGABIOS_URL, 1850).then((buf) => {
                cachedVgabiosBuffer = buf;
                return buf;
              })
        ]);

        if (bootSeqRef.current !== seq || fallbackTriggered) {
          window.removeEventListener('unhandledrejection', handleUnhandledRejection);
          return;
        }

        const containerEl = screenContainerRef.current;
        if (!containerEl) {
          triggerSeamlessFallback();
          return;
        }

        const emulator = new V86Ctor({
          wasm_path: V86_WASM_URL,
          memory_size: 64 * 1024 * 1024,
          vga_memory_size: 2 * 1024 * 1024,
          screen_container: containerEl,
          bios: { buffer: seabiosBuf.slice(0) },
          vga_bios: { buffer: vgabiosBuf.slice(0) },
          boot_order: 0x123,
          ...mediaConfig,
          autostart: true
        });

        emulatorRef.current = emulator;
        setBackendMode('v86');
        emulator.keyboard_set_status?.(false);

        emulator.add_listener?.('download-progress', (rawEvt: unknown) => {
          if (bootSeqRef.current !== seq || fallbackTriggered) return;
          const evt = rawEvt as { file_name?: string; loaded?: number; total?: number };
          if (evt?.file_name) {
            const name = evt.file_name.split('/').pop() ?? evt.file_name;
            if (evt.total && evt.total > 0 && typeof evt.loaded === 'number') {
              const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
              setDownloadProgress(`${name} (${pct}%)`);
            } else {
              setDownloadProgress(name);
            }
          }
        });

        emulator.add_listener?.('download-error', () => {
          triggerSeamlessFallback();
        });

        emulator.add_listener?.('screen-set-mode', (isGraphical: unknown) => {
          if (bootSeqRef.current !== seq || fallbackTriggered) return;
          setVgaMode(isGraphical ? 'SVGA Graphical' : '80x25 Text Mode');
        });

        emulator.add_listener?.('emulator-ready', () => {
          if (bootSeqRef.current !== seq || fallbackTriggered) return;
          window.removeEventListener('unhandledrejection', handleUnhandledRejection);
          setDownloadProgress(null);
          setStatus('Booting SeaBIOS...');

          const activeBootMeta =
            activeImageRef.current === 'custom-file' ? customImageRef.current?.bootSectorMeta : undefined;

          commitCpuSnapshot({
            eax: activeBootMeta ? 0x00000003 : 0x00000000,
            ebx: activeBootMeta ? activeBootMeta.colorAttr & 0xff : 0x00000000,
            ecx: 0x00000000,
            edx: 0x00000000,
            esi: activeBootMeta ? 0x00007c00 + activeBootMeta.stringOffset : 0x00007c00,
            edi: 0x00000000,
            esp: 0x00007c00,
            ebp: 0x00000000,
            eip: 0x00007c00,
            cs: 0x0000,
            ds: 0x0000,
            es: 0x0000,
            ss: 0x0000,
            zf: true,
            cf: false,
            sf: false,
            ifFlag: true,
            modeLabel: 'SeaBIOS -> 0x7C00',
            syncSource: 'realtime',
            stackRows: [
              { offsetLabel: '[SP+00]', wordValue: 0x7c00, annotation: 'SeaBIOS Boot Vec' },
              { offsetLabel: '[SP+02]', wordValue: 0x0000, annotation: 'Segment CS' },
              { offsetLabel: '[SP+04]', wordValue: 0x0202, annotation: 'Initial EFLAGS' },
              { offsetLabel: '[SP+06]', wordValue: 0xaa55, annotation: 'MBR Boot Sig' }
            ]
          });

          const runningTimer = window.setTimeout(() => {
            if (bootSeqRef.current !== seq || fallbackTriggered) return;
            setStatus('Running');
          }, 1200);
          timersRef.current.push(runningTimer);
        });
      } catch {
        triggerSeamlessFallback();
      }
    },
    [commitCpuSnapshot, startBuiltinVgaBoot]
  );

  const bootVm = useCallback(
    async (imageToBoot: VmImageId, overrideCustom?: CustomVmImage | null) => {
      const seq = ++bootSeqRef.current;
      resetAllState();
      activeImageRef.current = imageToBoot;
      setVgaMode('80x25 Text / SVGA');

      if (imageToBoot === 'custom-file') {
        const custom = overrideCustom ?? customImageRef.current;
        if (!custom) {
          setStatus('Powered Off');
          return;
        }
        customImageRef.current = custom;
        setStatus('Downloading Kernel & WASM...');

        const mediaConfig: Record<string, unknown> =
          custom.medium === 'CD-ROM ISO'
            ? { cdrom: { buffer: custom.buffer.slice(0) } }
            : custom.medium === 'Floppy Disk'
              ? { fda: { buffer: custom.buffer.slice(0) } }
              : { hda: { buffer: custom.buffer.slice(0) } };

        await bootV86WithOptions(imageToBoot, mediaConfig, seq, null);
        return;
      }

      if (imageToBoot === 'nexos-iso') {
        setStatus('Checking /nexos.iso...');
        try {
          const res = await fetch('/nexos.iso', { method: 'HEAD' });
          if (bootSeqRef.current !== seq) return;
          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          const hasBinaryIso = res.ok && !contentType.includes('text/html');

          if (hasBinaryIso) {
            const lenHeader = res.headers.get('content-length');
            if (lenHeader) {
              const parsed = parseInt(lenHeader, 10);
              if (!Number.isNaN(parsed) && parsed > 0) {
                setPublicIsoSizeBytes(parsed);
              }
            }
            setStatus('Downloading Kernel & WASM...');
            await bootV86WithOptions(
              'nexos-iso',
              { cdrom: { url: '/nexos.iso' } },
              seq,
              null
            );
            return;
          }
        } catch {
          if (bootSeqRef.current !== seq) return;
        }

        // /nexos.iso not present yet -> smoothly fall back to built-in NexOS VGA console with hint
        startBuiltinVgaBoot(
          'nexos-iso',
          seq,
          'Place nexos.iso in /public or upload an .iso file above to boot your custom kernel binary.'
        );
        return;
      }

      setStatus('Downloading Kernel & WASM...');
      const remoteConfig: Record<string, unknown> =
        imageToBoot === 'freedos'
          ? { fda: { url: 'https://copy.sh/v86/images/freedos722.img' } }
          : {
              bzimage: { url: 'https://copy.sh/v86/images/buildroot-bzimage.bin' },
              cmdline: 'tsc=reliable mitigations=off random.trust_cpu=on'
            };

      await bootV86WithOptions(imageToBoot, remoteConfig, seq, null);
    },
    [bootV86WithOptions, resetAllState, startBuiltinVgaBoot]
  );

  const showFileWarning = useCallback((message: string) => {
    setFileWarningToast(message);
    if (warningTimerRef.current !== null) {
      window.clearTimeout(warningTimerRef.current);
    }
    warningTimerRef.current = window.setTimeout(() => {
      setFileWarningToast(null);
      warningTimerRef.current = null;
    }, 6500);
  }, []);

  const handleCustomFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const isValidDiskExt = /\.(iso|img|bin|fd)$/i.test(lowerName);
    const isPictureMime = file.type.toLowerCase().startsWith('image/');
    const isPictureExt = /\.(jpe?g|png|webp|gif|bmp|svg|ico|avif|heic)$/i.test(lowerName);

    if (!isValidDiskExt || isPictureMime || isPictureExt) {
      showFileWarning(
        'Invalid file format: Please upload a bootable OS disk image (.iso, .img, or .bin), not a picture file.'
      );
      return;
    }

    setFileWarningToast(null);
    const buffer = await file.arrayBuffer();
    const medium = detectMediumForFile(file.name, file.size);
    const loaded: CustomVmImage = {
      name: file.name,
      sizeBytes: file.size,
      medium,
      buffer
    };
    customImageRef.current = loaded;
    setCustomImage(loaded);
    setSelectedImage('custom-file');
    void bootVm('custom-file', loaded);
  };

  const handlePowerOff = () => {
    bootSeqRef.current += 1;
    resetAllState();
    setVgaMode('80x25 Text / SVGA');
    setStatus('Powered Off');
  };

  const handleHardReset = () => {
    if (backendMode === 'builtin') {
      const seq = ++bootSeqRef.current;
      startBuiltinVgaBoot(selectedImage, seq, isoHintBanner);
      return;
    }
    if (backendMode === 'v86' && emulatorRef.current) {
      setStatus('Booting SeaBIOS...');
      try {
        emulatorRef.current.restart?.();
        const t = window.setTimeout(() => setStatus('Running'), 1200);
        timersRef.current.push(t);
        return;
      } catch {
        // Fall through to clean reboot
      }
    }
    void bootVm(selectedImage);
  };

  const handleCtrlAltDel = () => {
    if (status === 'Powered Off') return;
    if (backendMode === 'builtin') {
      setVgaLines((prev) => [
        ...prev,
        '^@^[[3~ ACPI/Keyboard Signal: Ctrl+Alt+Del -> warm rebooting SeaBIOS...'
      ]);
      const seq = ++bootSeqRef.current;
      const t = window.setTimeout(() => {
        startBuiltinVgaBoot(selectedImage, seq, isoHintBanner);
      }, 450);
      timersRef.current.push(t);
      return;
    }
    if (emulatorRef.current) {
      emulatorRef.current.keyboard_send_scancodes?.([0x1d, 0x38, 0x53, 0xd3, 0xb8, 0x9d]);
    }
  };

  const handleFocusKeyboard = () => {
    if (status === 'Powered Off') return;
    if (backendMode === 'v86') {
      emulatorRef.current?.keyboard_set_status?.(true);
    }
    setKeyboardFocused(true);
    screenContainerRef.current?.focus({ preventScroll: true });
  };

  const handleImageChange = (nextImg: VmImageId) => {
    setSelectedImage(nextImg);
    if (status !== 'Powered Off') {
      void bootVm(nextImg);
    }
  };

  const handleMediumChange = (nextMedium: BootMedium) => {
    if (!customImageRef.current) return;
    const updated: CustomVmImage = {
      ...customImageRef.current,
      medium: nextMedium
    };
    customImageRef.current = updated;
    setCustomImage(updated);
    if (status !== 'Powered Off' && selectedImage === 'custom-file') {
      void bootVm('custom-file', updated);
    }
  };

  const handleBuildAndBootBootloader = useCallback(
    (result: BootSectorBuildResult) => {
      const copy = new Uint8Array(result.bytes.length);
      copy.set(result.bytes);
      const loaded: CustomVmImage = {
        name: 'nexos_custom_boot.bin',
        sizeBytes: 512,
        medium: 'Floppy Disk',
        buffer: copy.buffer,
        bootSectorMeta: {
          banner: result.banner,
          prompt: result.prompt,
          colorAttr: result.colorAttr,
          stringOffset: result.stringOffset
        }
      };
      setFileWarningToast(null);
      customImageRef.current = loaded;
      setCustomImage(loaded);
      setSelectedImage('custom-file');
      void bootVm('custom-file', loaded);
    },
    [bootVm]
  );

  const activeCustomBootMeta =
    selectedImage === 'custom-file' ? customImage?.bootSectorMeta : undefined;

  const vgaPrompt = activeCustomBootMeta
    ? activeCustomBootMeta.prompt
    : isDosProfile(
          selectedImage,
          selectedImage === 'custom-file' ? customImage?.name : null
        )
      ? 'A:\\> '
      : 'root@nexos-vm:~# ';

  const syncKeystrokeToCpu = useCallback(
    (key: string) => {
      const { scancode, ascii, ax } = getKeystrokeAx(key);
      lastKeystrokeTimeRef.current = Date.now();

      const current = cpuSnapshotRef.current;
      const isRealMode = current.cs === 0 || current.modeLabel.includes('Real Mode') || current.modeLabel.includes('0x7C00');
      const savedEsp = current.esp;
      const savedEip = current.eip;

      commitCpuSnapshot({
        ...current,
        eax: (current.eax & 0xffff0000) | ax,
        zf: ascii === 0,
        eip: isRealMode ? 0x00007c61 : ((savedEip + 4) >>> 0),
        esp: isRealMode ? 0x00007bfc : ((savedEsp - 4) >>> 0),
        stackRows: [
          {
            offsetLabel: '[SP+00]',
            wordValue: isRealMode ? 0x7c39 : (savedEip & 0xffff),
            annotation: 'INT 0x10/16 ret'
          },
          {
            offsetLabel: '[SP+02]',
            wordValue: ax,
            annotation: `AX (${scancode.toString(16).toUpperCase().padStart(2, '0')}:${ascii.toString(16).toUpperCase().padStart(2, '0')})`
          },
          current.stackRows[2] ?? {
            offsetLabel: '[SP+04]',
            wordValue: 0x0202,
            annotation: 'Saved FLAGS'
          },
          current.stackRows[3] ?? {
            offsetLabel: '[SP+06]',
            wordValue: 0xaa55,
            annotation: 'MBR Boot Sig'
          }
        ]
      });

      if (keystrokeReturnTimerRef.current !== null) {
        window.clearTimeout(keystrokeReturnTimerRef.current);
      }
      keystrokeReturnTimerRef.current = window.setTimeout(() => {
        const latest = cpuSnapshotRef.current;
        commitCpuSnapshot({
          ...latest,
          eip: isRealMode ? 0x00007c37 : savedEip,
          esp: isRealMode ? 0x00007c00 : savedEsp
        });
        keystrokeReturnTimerRef.current = null;
      }, 220);
    },
    [commitCpuSnapshot]
  );

  const handleScreenKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isPoweredOn) return;

    if (e.key === 'Escape') {
      setKeyboardFocused(false);
      if (backendMode === 'v86') {
        emulatorRef.current?.keyboard_set_status?.(false);
      }
      return;
    }

    syncKeystrokeToCpu(e.key);

    if (backendMode !== 'builtin' || !vgaReady) return;

    if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      setVgaLines([]);
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      setVgaLines((prev) => [...prev, `${vgaPrompt}${vgaInput}^C`]);
      setVgaInput('');
      setVgaHistoryIdx(-1);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (vgaHistory.length === 0) return;
      const nextIdx = Math.min(vgaHistory.length - 1, vgaHistoryIdx + 1);
      setVgaHistoryIdx(nextIdx);
      setVgaInput(vgaHistory[nextIdx]);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (vgaHistoryIdx <= 0) {
        setVgaHistoryIdx(-1);
        setVgaInput('');
      } else {
        const nextIdx = vgaHistoryIdx - 1;
        setVgaHistoryIdx(nextIdx);
        setVgaInput(vgaHistory[nextIdx]);
      }
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      setVgaInput((prev) => prev.slice(0, -1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const submitted = vgaInput;
      setVgaInput('');
      setVgaHistoryIdx(-1);
      if (submitted.trim()) {
        setVgaHistory((prev) => [submitted.trim(), ...prev].slice(0, 30));
      }

      if (customImageRef.current?.bootSectorMeta && activeImageRef.current === 'custom-file') {
        const cmd = submitted.trim().toLowerCase();
        if (cmd === 'clear' || cmd === 'cls') {
          setVgaLines([]);
          return;
        }
        if (cmd === 'reboot') {
          setVgaLines((prev) => [...prev, `${vgaPrompt}${submitted}`, 'Warm-rebooting 512B MBR [0x7C00]...']);
          const seq = ++bootSeqRef.current;
          const t = window.setTimeout(
            () => startBuiltinVgaBoot(selectedImage, seq, isoHintBanner),
            550
          );
          timersRef.current.push(t);
          return;
        }
        setVgaLines((prev) => [...prev, `${vgaPrompt}${submitted}`]);
        return;
      }

      const result = runBuiltinVmCommand(
        submitted,
        activeImageRef.current,
        customImageRef.current
          ? { name: customImageRef.current.name, medium: customImageRef.current.medium }
          : null
      );
      if (result.action === 'clear') {
        setVgaLines([]);
        return;
      }
      setVgaLines((prev) => [...prev, `${vgaPrompt}${submitted}`, ...result.lines]);

      if (result.action === 'reboot') {
        const seq = ++bootSeqRef.current;
        const t = window.setTimeout(
          () => startBuiltinVgaBoot(selectedImage, seq, isoHintBanner),
          550
        );
        timersRef.current.push(t);
      } else if (result.action === 'poweroff') {
        const t = window.setTimeout(() => handlePowerOff(), 550);
        timersRef.current.push(t);
      }
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      setVgaInput((prev) => prev + e.key);
    }
  };

  const activePresetSpec =
    selectedImage === 'custom-file' ? null : VM_IMAGES[selectedImage];

  const activeFilename =
    selectedImage === 'custom-file' && customImage
      ? customImage.name
      : activePresetSpec?.defaultFilename ?? '/nexos.iso';

  const activeSizeLabel =
    selectedImage === 'custom-file' && customImage
      ? formatFileSize(customImage.sizeBytes)
      : selectedImage === 'nexos-iso'
        ? publicIsoSizeBytes
          ? formatFileSize(publicIsoSizeBytes)
          : 'Auto-probe /public/nexos.iso'
        : selectedImage === 'linux'
          ? '~5.8 MB (CDN)'
          : '720.0 KB (CDN)';

  const activeMedium: BootMedium =
    selectedImage === 'custom-file' && customImage
      ? customImage.medium
      : activePresetSpec?.medium ?? 'CD-ROM ISO';

  const activeArchLabel =
    selectedImage === 'custom-file'
      ? 'x86 / x86_64 Custom Image'
      : activePresetSpec?.archLabel ?? 'x86_64 / i686 Protected Mode';

  const activeDescription =
    selectedImage === 'custom-file' && customImage
      ? `Booting local image ${customImage.name} (${formatFileSize(customImage.sizeBytes)}) via ${customImage.medium} in v86 WebAssembly.`
      : activePresetSpec?.description ?? '';

  const isPoweredOn = status !== 'Powered Off';

  const statusTone =
    status === 'Running'
      ? 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
      : status === 'Powered Off'
        ? 'text-slate-400 border-slate-700/80 bg-slate-900/70 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#4E4E4A]'
        : 'text-cyan-300 border-cyan-500/35 bg-cyan-500/10 eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]';

  return (
    <section
      id="live-x86-vm"
      className="relative overflow-hidden scroll-mt-24 bg-[#05070E] py-16 sm:py-22 eink:bg-[#ECECE8]"
    >
      {/* Warm Amber-Gold to Phosphor Emerald Hardware Deck Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-20 left-1/2 h-[540px] w-[960px] -translate-x-1/2 rounded-full blur-[130px] eink:hidden"
        style={{
          background:
            'radial-gradient(ellipse at 35% 48%, rgba(245,158,11,0.09) 0%, rgba(16,185,129,0.08) 54%, transparent 78%)'
        }}
      />

      <div className="relative mx-auto max-w-[1280px] px-5 sm:px-8">
        {/* Section Heading */}
        <ScrollReveal>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <p className="inline-block bg-gradient-to-r from-amber-300 via-amber-200 to-emerald-400 bg-clip-text font-mono text-xs font-semibold uppercase tracking-[0.18em] text-transparent eink:bg-none eink:text-[#4E4E4A]">
                Client-Side x86 Hardware Emulation · Custom ISO / IMG &amp; v86 WebAssembly
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-[1.12] text-slate-50 sm:text-3xl eink:text-[#141413]">
                Live x86 VM (WebAssembly Emulator)
              </h2>
              <p className="mt-2.5 max-w-2xl text-sm leading-[1.7] text-slate-300/90 eink:text-[#4E4E4A]">
                Boot your own <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">nexos.iso</code>, floppy{' '}
                <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">.img</code>, or kernel binary directly inside your
                browser using <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">v86</code> WebAssembly with seamless
                80x25 VGA console fallback.
              </p>
            </div>

            <div
              className={`inline-flex items-center gap-2 self-start rounded-lg border px-3 py-1.5 font-mono text-xs font-medium whitespace-nowrap shrink-0 ${statusTone}`}
            >
              <span>Status:</span>
              <span>{status}</span>
            </div>
          </div>
        </ScrollReveal>

        {/* Sleek Dark Hardware Console Frame */}
        <ScrollReveal delay={75}>
          <div className="mt-6 overflow-hidden rounded-xl border border-white/[0.09] bg-gradient-to-b from-white/[0.04] to-white/[0.01] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_24px_60px_rgba(0,0,0,0.5)] backdrop-blur-md eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-[3px_3px_0px_#141413] eink:backdrop-blur-none">
          {/* Top Control Deck */}
          <div className="space-y-4 border-b border-slate-800/80 bg-[#0B111E]/95 p-4 sm:p-5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              {/* Boot Image Selector + File Picker Button */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3 min-w-0">
                <label
                  htmlFor="v86-image-select"
                  className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-slate-300 whitespace-nowrap shrink-0 eink:text-[#141413]"
                >
                  <HardDrive className="h-3.5 w-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>Boot Image</span>
                </label>
                <select
                  id="v86-image-select"
                  value={selectedImage}
                  onChange={(e) => handleImageChange(e.target.value as VmImageId)}
                  className="w-full max-w-sm rounded-lg border border-slate-700/80 bg-[#060911] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:focus:border-[#141413]"
                >
                  <option value="nexos-iso">{VM_IMAGES['nexos-iso'].label}</option>
                  <option value="linux">{VM_IMAGES.linux.label}</option>
                  <option value="freedos">{VM_IMAGES.freedos.label}</option>
                  {customImage && (
                    <option value="custom-file">
                      Uploaded: {customImage.name} ({formatFileSize(customImage.sizeBytes)})
                    </option>
                  )}
                </select>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".iso,.img,.bin,.fd"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    void handleCustomFileSelected(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200 transition-colors hover:border-cyan-400/80 hover:bg-cyan-500/20 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#ECECE8]"
                >
                  <FileUp className="h-3.5 w-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>Boot Custom Image (.iso / .img)</span>
                </button>
              </div>

              {/* Hardware Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isPoweredOn}
                  onClick={() => void bootVm(selectedImage)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-[0_0_18px_rgba(6,182,212,0.3)] transition-all duration-150 hover:bg-cyan-400 disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none eink:hover:bg-[#2A2A28]"
                >
                  <Play className="h-3.5 w-3.5 fill-current eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
                  <span>Power On / Boot VM</span>
                </button>

                <button
                  type="button"
                  disabled={!isPoweredOn}
                  onClick={handleHardReset}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>Hard Reset</span>
                </button>

                <button
                  type="button"
                  disabled={status !== 'Running' && status !== 'Booting SeaBIOS...'}
                  onClick={handleCtrlAltDel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]"
                >
                  <Send className="h-3.5 w-3.5 text-amber-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>Send Ctrl+Alt+Del</span>
                </button>

                <button
                  type="button"
                  disabled={!isPoweredOn}
                  onClick={handleFocusKeyboard}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer ${
                    keyboardFocused
                      ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                      : 'border-slate-700 bg-[#111827] text-slate-200 hover:border-cyan-500/50 hover:text-cyan-200 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]'
                  }`}
                >
                  <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{keyboardFocused ? 'Keyboard Active' : 'Focus Keyboard'}</span>
                </button>

                <button
                  type="button"
                  disabled={!isPoweredOn}
                  onClick={handlePowerOff}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-2 text-xs font-medium text-red-200 transition-colors hover:border-red-400/70 hover:bg-red-950/55 disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#141413] eink:hover:text-[#F6F6F2]"
                >
                  <Power className="h-3.5 w-3.5 text-red-400 eink:text-current" aria-hidden="true" />
                  <span>Power Off</span>
                </button>
              </div>
            </div>

            {/* Drag-and-Drop Custom Image Bar + Loaded Media Details */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                const droppedFile = e.dataTransfer.files?.[0];
                void handleCustomFileSelected(droppedFile);
              }}
              className={`flex flex-col gap-3 rounded-lg border border-dashed px-4 py-3 transition-colors lg:flex-row lg:items-center lg:justify-between ${
                isDraggingFile
                  ? 'border-cyan-400 bg-cyan-500/10 eink:border-[#141413] eink:bg-[#D4D4CE]'
                  : 'border-slate-700/80 bg-[#070B14]/85 hover:border-slate-600 eink:border-[rgba(20,20,19,0.35)] eink:bg-[#F6F6F2] eink:hover:border-[#141413]'
              }`}
            >
              <div className="flex items-center gap-2.5 text-xs text-slate-300 min-w-0 eink:text-[#141413]">
                <Upload className="h-4 w-4 shrink-0 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                <span className="truncate">
                  {isDraggingFile
                    ? 'Drop .iso, .img, .bin, or .fd image here to boot immediately in v86...'
                    : 'Drag & drop a custom .iso, .img, .bin, or .fd image here — or click "Boot Custom Image (.iso / .img)".'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] shrink-0">
                <span className="text-slate-400 eink:text-[#4E4E4A]">
                  Image: <span className="text-slate-100 eink:font-semibold eink:text-[#141413]">{activeFilename}</span>
                </span>
                <span className="text-slate-400 eink:text-[#4E4E4A]">
                  Size: <span className="text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">{activeSizeLabel}</span>
                </span>
                <span className="flex items-center gap-1.5 text-slate-400 eink:text-[#4E4E4A]">
                  <Disc3 className="h-3 w-3 text-emerald-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>Medium:</span>
                  {selectedImage === 'custom-file' && customImage ? (
                    <select
                      aria-label="Custom boot medium"
                      value={customImage.medium}
                      onChange={(e) => handleMediumChange(e.target.value as BootMedium)}
                      className="rounded border border-slate-700 bg-[#0B111E] px-1.5 py-0.5 text-[11px] text-emerald-300 focus:border-cyan-400 focus:outline-none cursor-pointer eink:border-[rgba(20,20,19,0.35)] eink:bg-[#ECECE8] eink:text-[#141413]"
                    >
                      <option value="CD-ROM ISO">CD-ROM ISO</option>
                      <option value="Floppy Disk">Floppy Disk</option>
                      <option value="Hard Disk">Hard Disk</option>
                    </select>
                  ) : (
                    <span className="text-emerald-300 eink:font-semibold eink:text-[#141413]">{activeMedium}</span>
                  )}
                </span>
              </div>
            </div>

            {fileWarningToast && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/55 bg-amber-950/60 px-4 py-2.5 font-mono text-xs text-amber-200 shadow-[0_0_24px_rgba(245,158,11,0.2)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:shadow-[2px_2px_0px_#141413]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 eink:text-[#141413]" aria-hidden="true" />
                  <span>{fileWarningToast}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setFileWarningToast(null)}
                  aria-label="Dismiss warning"
                  className="rounded p-1 text-amber-300 hover:bg-amber-900/50 hover:text-amber-100 shrink-0 cursor-pointer eink:text-[#141413] eink:hover:bg-[#E1E1DC]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* In-Browser 512B Bootloader Builder (Zero-NASM Assembler) */}
            <BootSectorBuilderPanel onBuildAndBoot={handleBuildAndBootBootloader} />
          </div>

          {/* Live VM Telemetry Strip */}
          <div className="grid grid-cols-2 gap-px border-b border-slate-800/80 bg-slate-800/60 lg:grid-cols-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[rgba(20,20,19,0.22)]">
            <div className="bg-[#090E19] px-4 py-3 eink:bg-[#F6F6F2]">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">
                <Cpu className="h-3.5 w-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                <span>Architecture</span>
              </div>
              <div className="mt-1 font-mono text-xs font-medium text-slate-100 eink:font-semibold eink:text-[#141413]">
                {activeArchLabel}
              </div>
            </div>

            <div className="bg-[#090E19] px-4 py-3 eink:bg-[#F6F6F2]">
              <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Allocated RAM</div>
              <div className="mt-1 font-mono text-xs font-medium text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                64 MiB (2 MiB VGA)
              </div>
            </div>

            <div className="bg-[#090E19] px-4 py-3 eink:bg-[#F6F6F2]">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">
                <Monitor className="h-3.5 w-3.5 text-emerald-400 eink:text-[#141413]" aria-hidden="true" />
                <span>VGA Mode</span>
              </div>
              <div className="mt-1 font-mono text-xs font-medium text-emerald-300 eink:font-semibold eink:text-[#141413]">
                {vgaMode}
              </div>
            </div>

            <div className="bg-[#090E19] px-4 py-3 eink:bg-[#F6F6F2]">
              <div className="text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]">Execution State</div>
              <div className="mt-1 truncate font-mono text-xs font-medium text-slate-100 eink:font-semibold eink:text-[#141413]">
                {downloadProgress ? `${status} · ${downloadProgress}` : status}
              </div>
            </div>
          </div>

          {/* VGA / Text-Mode Display Bezel + Live x86 Register & Stack Inspector */}
          <div className="bg-[#05070E] p-4 sm:p-6 eink:bg-[#E1E1DC]">
            {isoHintBanner && (
              <div className="mb-3 flex items-center gap-2.5 rounded-lg border border-cyan-500/35 bg-cyan-950/30 px-3.5 py-2 font-mono text-xs text-cyan-200 eink:border-[rgba(20,20,19,0.35)] eink:bg-[#F6F6F2] eink:text-[#141413]">
                <Info className="h-4 w-4 shrink-0 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
                <span>{isoHintBanner}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-stretch">
              <div className="flex flex-col lg:col-span-7">
                <div
                  className={`flex-1 rounded-lg p-px transition-all duration-300 ${
                    status === 'Running' || keyboardFocused
                      ? 'bg-gradient-to-r from-emerald-400/80 via-teal-400/70 to-cyan-400/80 shadow-[0_0_28px_rgba(16,185,129,0.22),0_0_20px_rgba(6,182,212,0.16)] eink:bg-[#141413] eink:bg-none eink:shadow-none'
                      : 'bg-slate-800/90 eink:bg-[rgba(20,20,19,0.35)]'
                  }`}
                >
                  <div
                    ref={bezelRef}
                    className="relative h-full min-h-[390px] max-h-[430px] w-full overflow-y-auto overflow-x-auto rounded-[7px] bg-[#03050A] p-4 eink:bg-[#181817]"
                    onClick={() => {
                      if (isPoweredOn) handleFocusKeyboard();
                    }}
                  >
                    {/* Official v86 & Built-in VGA screen_container */}
                    <div
                      id="v86_screen_container"
                      ref={screenContainerRef}
                      tabIndex={0}
                      onKeyDown={handleScreenKeyDown}
                      aria-label="v86 Virtual Machine Display"
                      className={`min-h-full focus:outline-none ${isPoweredOn ? 'block' : 'hidden'}`}
                    >
                      {/* v86 native text & canvas layers */}
                      <div
                        style={{
                          color: isEink ? '#ECECE8' : '#e2e8f0',
                          backgroundColor: isEink ? '#181817' : '#000000',
                          fontFamily: 'monospace',
                          fontSize: '15px',
                          lineHeight: '1.2',
                          whiteSpace: 'pre',
                          padding: '16px'
                        }}
                        className={`v86-text-layer ${backendMode === 'v86' ? 'block' : 'hidden'}`}
                      />
                      <canvas className="v86-canvas-layer hidden max-w-full" />

                      {/* Built-in 80x25 VGA Text-Mode console layer */}
                      {backendMode === 'builtin' && (() => {
                        const customVgaClass = activeCustomBootMeta
                          ? VGA_COLOR_OPTIONS.find((o) => o.attr === activeCustomBootMeta.colorAttr)
                              ?.previewTextClass ?? 'text-emerald-400'
                          : null;

                        return (
                          <div className="font-mono text-[13px] leading-[18px] text-slate-100 eink:text-[#ECECE8]">
                            {vgaLines.map((line, i) => {
                              const isBios =
                                line.startsWith('SeaBIOS') ||
                                line.startsWith('Machine UUID') ||
                                line.startsWith('65536K') ||
                                line.startsWith('Booting');
                              const isKernelLog = line.startsWith('[    ');
                              const isPromptLine =
                                line.startsWith('root@nexos-vm:~#') ||
                                line.startsWith('A:\\>') ||
                                line.startsWith('nexos-vm login:') ||
                                (activeCustomBootMeta ? line.startsWith(activeCustomBootMeta.prompt) : false);
                              return (
                                <div
                                  key={i}
                                  className={`whitespace-pre-wrap break-words ${
                                    customVgaClass
                                      ? `${customVgaClass} eink:text-[#ECECE8]`
                                      : isBios
                                        ? 'text-amber-300 eink:font-semibold eink:text-[#ECECE8]'
                                        : isKernelLog
                                          ? 'text-cyan-300 eink:text-[#D4D4CE]'
                                          : isPromptLine
                                            ? 'text-emerald-300 eink:font-semibold eink:text-[#ECECE8]'
                                            : 'text-slate-200 eink:text-[#D4D4CE]'
                                  }`}
                                >
                                  {line || ' '}
                                </div>
                              );
                            })}

                            {vgaReady && (
                              <div className="mt-0.5 flex flex-wrap items-center font-mono text-[13px] leading-[18px]">
                                <span
                                  className={`font-semibold ${
                                    customVgaClass ?? 'text-emerald-400'
                                  } eink:text-[#ECECE8]`}
                                >
                                  {vgaPrompt}
                                </span>
                                <span
                                  className={`whitespace-pre ${
                                    customVgaClass ?? 'text-slate-100'
                                  } eink:text-[#ECECE8]`}
                                >
                                  {vgaInput}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={`ml-0.5 inline-block h-4 w-2 align-middle ${
                                    keyboardFocused
                                      ? 'bg-emerald-400 animate-cursor-blink eink:bg-[#ECECE8]'
                                      : 'bg-emerald-400/50 eink:bg-[#ECECE8]/50'
                                  }`}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {/* Idle / Powered-Off Standby Screen */}
                    {!isPoweredOn && (
                      <div className="flex min-h-[344px] flex-col items-center justify-center text-center">
                        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 eink:border-[#ECECE8]/40 eink:bg-[#ECECE8]/10 eink:text-[#ECECE8]">
                          <Cpu className="h-6 w-6" aria-hidden="true" />
                        </div>
                        <h3 className="mt-4 font-display text-lg font-semibold text-slate-100 eink:text-[#ECECE8]">
                          x86 Virtual Machine Standby
                        </h3>
                        <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-slate-400 eink:text-[#C8C8C1]">
                          {activeDescription}
                        </p>
                        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void bootVm(selectedImage);
                            }}
                            className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-5 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_0_22px_rgba(6,182,212,0.4)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-cyan-400 whitespace-nowrap cursor-pointer eink:bg-[#ECECE8] eink:text-[#141413] eink:shadow-none eink:hover:bg-[#D4D4CE]"
                          >
                            <Play className="h-3.5 w-3.5 fill-current eink:fill-none eink:text-[#141413]" aria-hidden="true" />
                            <span>Boot x86 VM</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              fileInputRef.current?.click();
                            }}
                            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#111827] px-4 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/60 hover:text-cyan-200 whitespace-nowrap cursor-pointer eink:border-[#ECECE8]/40 eink:bg-transparent eink:text-[#ECECE8] eink:hover:border-[#ECECE8] eink:hover:bg-[#ECECE8]/10"
                          >
                            <FileUp className="h-3.5 w-3.5 text-cyan-400 eink:text-[#ECECE8]" aria-hidden="true" />
                            <span>Upload .iso / .img</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Loading Status Strip */}
                    {(status === 'Downloading Kernel & WASM...' || status === 'Checking /nexos.iso...') &&
                      backendMode !== 'builtin' && (
                        <div className="mt-2 font-mono text-xs text-cyan-300 eink:text-[#ECECE8]">
                          {status === 'Checking /nexos.iso...'
                            ? 'Probing /public/nexos.iso...'
                            : `SeaBIOS / v86 WASM loader: booting ${activeFilename} (${activeMedium})${downloadProgress ? ` — ${downloadProgress}` : '...'}`}
                        </div>
                      )}
                  </div>
                </div>

                {/* Bottom Keyboard / Screen Hint Bar */}
                <div className="mt-3 flex flex-col gap-1.5 font-mono text-[11px] text-slate-400 sm:flex-row sm:items-center sm:justify-between eink:text-[#4E4E4A]">
                  <span>
                    {keyboardFocused
                      ? 'Keyboard captured by VM screen · Type commands directly (Esc or click outside to release).'
                      : 'Click inside the display screen or press "Focus Keyboard" to send keystrokes directly to the VM.'}
                  </span>
                  <span className="text-slate-500 shrink-0 eink:text-[#4E4E4A]">
                    {backendMode === 'builtin'
                      ? 'Engine: Built-in 80x25 VGA SeaBIOS & Kernel Console'
                      : 'Engine: v86 WebAssembly · SeaBIOS · boot_order 0x123'}
                  </span>
                </div>
              </div>

              {/* Right Column: Live x86 Register & Stack Inspector */}
              <div className="lg:col-span-5">
                <X86RegisterInspector cpu={cpuSnapshot} changedKeys={changedRegKeys} />
              </div>
            </div>
          </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
