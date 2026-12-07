import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  Layers,
  MemoryStick,
  RotateCcw,
  Shuffle,
  Sparkles,
  Zap
} from 'lucide-react';
import { RevealDelay, ScrollReveal } from './ScrollReveal';

interface PresetAddress {
  id: string;
  label: string;
  address: string;
  description: string;
}

interface BitFields {
  valid: boolean;
  canonicalOk: boolean;
  rawBigInt: bigint;
  canonicalHex: string;
  canonicalBin: string;
  pml4Idx: number;
  pdptIdx: number;
  pdIdx: number;
  ptIdx: number;
  offset: number;
  vpnHex: string;
  vpnKey: string;
  isKernelSpace: boolean;
  isMmio: boolean;
}

interface PageFlags {
  present: boolean;
  rw: boolean;
  user: boolean;
  nx: boolean;
}

interface WalkStep {
  id: 'cr3' | 'pml4' | 'pdpt' | 'pd' | 'pt' | 'phys';
  title: string;
  indexLabel: string;
  entryAddr: string;
  nextBaseAddr: string;
  flags: PageFlags;
}

interface TlbEntry {
  vpnKey: string;
  vpnHex: string;
  pfnHex: string;
  flags: PageFlags;
  hits: number;
  regionLabel: string;
}

const PRESET_ADDRESSES: PresetAddress[] = [
  {
    id: 'user-stack',
    label: 'User Stack',
    address: '0x00007FFF8A2B4108',
    description: 'Ring 3 stack frame · User R/W · NX enforced'
  },
  {
    id: 'kernel-heap',
    label: 'Kernel Heap',
    address: '0xFFFF888014C293A0',
    description: 'Higher-half slab allocation · Ring 0 Supervisor'
  },
  {
    id: 'mmio-frame',
    label: 'MMIO Frame',
    address: '0xFFFFFFFFC004E080',
    description: 'Uncached PCIe / NVMe BAR0 MMIO aperture'
  }
];

const CR3_BASE = 0x0000000001a40000n;

function toBinaryGrouped(value: number, bits: number): string {
  const raw = value.toString(2).padStart(bits, '0');
  if (bits === 16 || bits === 12) {
    return raw.replace(/(.{4})(?=.)/g, '$1 ');
  }
  // 9-bit grouping: 1 + 4 + 4
  return `${raw.slice(0, 1)} ${raw.slice(1, 5)} ${raw.slice(5, 9)}`;
}

function formatHex64(val: bigint): string {
  return `0x${val.toString(16).toUpperCase().padStart(16, '0')}`;
}

function formatHexN(val: number | bigint, digits: number): string {
  return `0x${val.toString(16).toUpperCase().padStart(digits, '0')}`;
}

function parseVirtualAddress(input: string): BitFields {
  const cleaned = input.trim().replace(/^0x/i, '').replace(/_/g, '');
  if (!/^[0-9a-fA-F]{1,16}$/.test(cleaned)) {
    return {
      valid: false,
      canonicalOk: false,
      rawBigInt: 0n,
      canonicalHex: '0x0000',
      canonicalBin: '0000 0000 0000 0000',
      pml4Idx: 0,
      pdptIdx: 0,
      pdIdx: 0,
      ptIdx: 0,
      offset: 0,
      vpnHex: '0x000000000',
      vpnKey: '0',
      isKernelSpace: false,
      isMmio: false
    };
  }

  const val = BigInt(`0x${cleaned}`);
  const canonicalBits = Number((val >> 48n) & 0xffffn);
  const bit47 = Number((val >> 47n) & 1n);
  const canonicalOk =
    (bit47 === 0 && canonicalBits === 0x0000) ||
    (bit47 === 1 && canonicalBits === 0xffff);

  const pml4Idx = Number((val >> 39n) & 0x1ffn);
  const pdptIdx = Number((val >> 30n) & 0x1ffn);
  const pdIdx = Number((val >> 21n) & 0x1ffn);
  const ptIdx = Number((val >> 12n) & 0x1ffn);
  const offset = Number(val & 0xfffn);

  const vpn = (val >> 12n) & 0xfffffffffn;
  const isKernelSpace = bit47 === 1;
  const isMmio = isKernelSpace && pml4Idx === 511 && pdptIdx >= 511;

  return {
    valid: true,
    canonicalOk,
    rawBigInt: val,
    canonicalHex: formatHexN(canonicalBits, 4),
    canonicalBin: toBinaryGrouped(canonicalBits, 16),
    pml4Idx,
    pdptIdx,
    pdIdx,
    ptIdx,
    offset,
    vpnHex: formatHexN(vpn, 9),
    vpnKey: vpn.toString(16),
    isKernelSpace,
    isMmio
  };
}

function deterministicHash(seed: number, salt: number): bigint {
  let x = (seed ^ (salt * 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return BigInt(x & 0x000fffff); // Keep physical PFN realistic under 4 GiB
}

function buildPageWalk(fields: BitFields): {
  steps: WalkStep[];
  pfnHex: string;
  physicalAddress: string;
  flags: PageFlags;
  regionLabel: string;
} {
  const flags: PageFlags = {
    present: true,
    rw: true,
    user: !fields.isKernelSpace,
    nx: true
  };

  const regionLabel = fields.isMmio
    ? 'MMIO BAR0'
    : fields.isKernelSpace
    ? 'Kernel Space'
    : 'User Space';

  const pdptPfn = 0x02100n + (deterministicHash(fields.pml4Idx, 1) % 0x0800n);
  const pdptBase = pdptPfn << 12n;

  const pdPfn = 0x03400n + (deterministicHash(fields.pml4Idx * 512 + fields.pdptIdx, 2) % 0x0c00n);
  const pdBase = pdPfn << 12n;

  const ptPfn =
    0x05200n + (deterministicHash(fields.pdptIdx * 512 + fields.pdIdx, 3) % 0x1400n);
  const ptBase = ptPfn << 12n;

  const physFramePfn = fields.isMmio
    ? 0xfe000n + BigInt((fields.pdIdx + fields.ptIdx) & 0xff)
    : 0x10400n +
      (deterministicHash(
        fields.pml4Idx * 131 + fields.pdptIdx * 37 + fields.pdIdx * 17 + fields.ptIdx,
        4
      ) %
        0x7fffn);

  const physFrameBase = physFramePfn << 12n;
  const finalPhysAddr = physFrameBase | BigInt(fields.offset);

  const pml4EntryAddr = CR3_BASE + BigInt(fields.pml4Idx * 8);
  const pdptEntryAddr = pdptBase + BigInt(fields.pdptIdx * 8);
  const pdEntryAddr = pdBase + BigInt(fields.pdIdx * 8);
  const ptEntryAddr = ptBase + BigInt(fields.ptIdx * 8);

  const steps: WalkStep[] = [
    {
      id: 'cr3',
      title: 'CR3 Register',
      indexLabel: 'Root Directory Base',
      entryAddr: formatHex64(CR3_BASE),
      nextBaseAddr: formatHex64(pml4EntryAddr),
      flags: { present: true, rw: true, user: false, nx: false }
    },
    {
      id: 'pml4',
      title: 'PML4E',
      indexLabel: `Index [${fields.pml4Idx}]`,
      entryAddr: formatHex64(pml4EntryAddr),
      nextBaseAddr: formatHex64(pdptBase),
      flags
    },
    {
      id: 'pdpt',
      title: 'PDPTE',
      indexLabel: `Index [${fields.pdptIdx}]`,
      entryAddr: formatHex64(pdptEntryAddr),
      nextBaseAddr: formatHex64(pdBase),
      flags
    },
    {
      id: 'pd',
      title: 'PDE',
      indexLabel: `Index [${fields.pdIdx}]`,
      entryAddr: formatHex64(pdEntryAddr),
      nextBaseAddr: formatHex64(ptBase),
      flags
    },
    {
      id: 'pt',
      title: 'PTE',
      indexLabel: `Index [${fields.ptIdx}]`,
      entryAddr: formatHex64(ptEntryAddr),
      nextBaseAddr: formatHex64(physFrameBase),
      flags
    },
    {
      id: 'phys',
      title: 'Physical Frame',
      indexLabel: `+ Offset ${formatHexN(fields.offset, 3)}`,
      entryAddr: formatHex64(physFrameBase),
      nextBaseAddr: formatHex64(finalPhysAddr),
      flags
    }
  ];

  return {
    steps,
    pfnHex: formatHexN(physFramePfn, 5),
    physicalAddress: formatHex64(finalPhysAddr),
    flags,
    regionLabel
  };
}

function generateRandomCanonicalAddress(): string {
  const kernelSpace = Math.random() > 0.45;
  const pml4 = kernelSpace
    ? 256 + Math.floor(Math.random() * 256)
    : Math.floor(Math.random() * 256);
  const pdpt = Math.floor(Math.random() * 512);
  const pd = Math.floor(Math.random() * 512);
  const pt = Math.floor(Math.random() * 512);
  const offset = Math.floor(Math.random() * 4096);

  const prefix = kernelSpace ? 0xffffn : 0x0000n;
  const addr =
    (prefix << 48n) |
    (BigInt(pml4) << 39n) |
    (BigInt(pdpt) << 30n) |
    (BigInt(pd) << 21n) |
    (BigInt(pt) << 12n) |
    BigInt(offset);

  return formatHex64(addr);
}

function FlagChip({ label, active }: { label: string; active: boolean }) {
  return (
    <span
      className={`font-mono text-[10px] tabular-nums ${
        active
          ? 'text-emerald-300 font-semibold eink:text-[#141413] eink:underline'
          : 'text-slate-500 eink:text-[#7A7A74]'
      }`}
    >
      {label}:{active ? '1' : '0'}
    </span>
  );
}

export function MemoryTranslatorLab() {
  const [addressInput, setAddressInput] = useState<string>('0x00007FFF8A2B4108');
  const [tlbCache, setTlbCache] = useState<TlbEntry[]>([]);
  const [walkState, setWalkState] = useState<{
    status: 'idle' | 'checking-tlb' | 'tlb-hit' | 'walking' | 'walk-complete' | 'fault';
    activeStepIndex: number;
    resultPhysical: string | null;
    resultLatencyNs: number | null;
    highlightedVpnKey: string | null;
    walkSteps: WalkStep[];
    translatedAddress: string;
  }>({
    status: 'idle',
    activeStepIndex: -1,
    resultPhysical: null,
    resultLatencyNs: null,
    highlightedVpnKey: null,
    walkSteps: [],
    translatedAddress: '0x00007FFF8A2B4108'
  });

  const timersRef = useRef<number[]>([]);

  const clearTimers = () => {
    for (const t of timersRef.current) {
      window.clearTimeout(t);
    }
    timersRef.current = [];
  };

  useEffect(() => {
    return () => clearTimers();
  }, []);

  const parsed = useMemo(() => parseVirtualAddress(addressInput), [addressInput]);
  const previewWalk = useMemo(() => buildPageWalk(parsed), [parsed]);

  const handleSelectPreset = (addr: string) => {
    clearTimers();
    setAddressInput(addr);
    setWalkState((prev) => ({
      ...prev,
      status: 'idle',
      activeStepIndex: -1,
      resultPhysical: null,
      resultLatencyNs: null
    }));
  };

  const handleRandomAddress = () => {
    const next = generateRandomCanonicalAddress();
    handleSelectPreset(next);
  };

  const handleFlushTlb = () => {
    clearTimers();
    setTlbCache([]);
    setWalkState({
      status: 'idle',
      activeStepIndex: -1,
      resultPhysical: null,
      resultLatencyNs: null,
      highlightedVpnKey: null,
      walkSteps: [],
      translatedAddress: addressInput
    });
  };

  const handleTranslate = () => {
    clearTimers();
    if (!parsed.valid || !parsed.canonicalOk) {
      setWalkState({
        status: 'fault',
        activeStepIndex: -1,
        resultPhysical: null,
        resultLatencyNs: null,
        highlightedVpnKey: null,
        walkSteps: [],
        translatedAddress: addressInput
      });
      return;
    }

    const normalizedAddr = formatHex64(parsed.rawBigInt);
    setAddressInput(normalizedAddr);

    const existingTlb = tlbCache.find((entry) => entry.vpnKey === parsed.vpnKey);
    const walkData = buildPageWalk(parsed);

    setWalkState({
      status: 'checking-tlb',
      activeStepIndex: -1,
      resultPhysical: null,
      resultLatencyNs: null,
      highlightedVpnKey: parsed.vpnKey,
      walkSteps: walkData.steps,
      translatedAddress: normalizedAddr
    });

    if (existingTlb) {
      // Instant TLB Hit after brief 160ms probe visual
      const hitTimer = window.setTimeout(() => {
        const pfnBig = BigInt(existingTlb.pfnHex);
        const resolvedPhys = formatHex64((pfnBig << 12n) | BigInt(parsed.offset));
        setTlbCache((prev) =>
          prev.map((item) =>
            item.vpnKey === parsed.vpnKey ? { ...item, hits: item.hits + 1 } : item
          )
        );
        setWalkState({
          status: 'tlb-hit',
          activeStepIndex: 5,
          resultPhysical: resolvedPhys,
          resultLatencyNs: 1.2,
          highlightedVpnKey: parsed.vpnKey,
          walkSteps: walkData.steps,
          translatedAddress: normalizedAddr
        });
      }, 160);
      timersRef.current.push(hitTimer);
      return;
    }

    // TLB Miss -> Animate 6 hardware walk stages (CR3 -> PML4E -> PDPTE -> PDE -> PTE -> Physical Frame)
    walkData.steps.forEach((_, idx) => {
      const stepTimer = window.setTimeout(() => {
        const isLast = idx === walkData.steps.length - 1;
        setWalkState((prev) => ({
          ...prev,
          status: isLast ? 'walk-complete' : 'walking',
          activeStepIndex: idx,
          resultPhysical: isLast ? walkData.physicalAddress : null,
          resultLatencyNs: isLast ? 48.0 : null
        }));

        if (isLast) {
          setTlbCache((prev) => {
            if (prev.some((e) => e.vpnKey === parsed.vpnKey)) return prev;
            return [
              {
                vpnKey: parsed.vpnKey,
                vpnHex: parsed.vpnHex,
                pfnHex: walkData.pfnHex,
                flags: walkData.flags,
                hits: 1,
                regionLabel: walkData.regionLabel
              },
              ...prev
            ].slice(0, 6);
          });
        }
      }, 240 + idx * 340);
      timersRef.current.push(stepTimer);
    });
  };

  const displaySteps =
    walkState.walkSteps.length > 0 ? walkState.walkSteps : previewWalk.steps;

  const isHit = walkState.status === 'tlb-hit';
  const isWalkComplete = walkState.status === 'walk-complete';
  const isWalking = walkState.status === 'walking' || walkState.status === 'checking-tlb';

  return (
    <ScrollReveal delay={75}>
    <div className="mt-8 rounded-2xl border border-white/[0.08] bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)] backdrop-blur-md sm:p-7 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-none eink:backdrop-blur-none">
      {/* Lab 2 Header */}
      <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 lg:flex-row lg:items-center lg:justify-between eink:border-[rgba(20,20,19,0.22)]">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <MemoryStick className="h-4 w-4 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
            <h3 className="font-display text-lg font-semibold text-slate-50 sm:text-xl eink:text-[#141413]">
              Lab 2: 4-Level PML4 Virtual Memory Translator &amp; TLB Lab
            </h3>
            <span className="font-mono text-xs text-slate-400 tabular-nums eink:text-[#4E4E4A]">
              · CR3 = {formatHex64(CR3_BASE)}
            </span>
          </div>
          <p className="mt-1 font-mono text-xs text-slate-400 eink:text-[#4E4E4A]">
            Inspect x86_64 canonical bit slicing (9-9-9-9-12) and observe 48.0 ns page walks vs. 1.2 ns TLB hits.
          </p>
        </div>

        {/* Status Indicator Badge */}
        <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-auto">
          {isHit && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.22)] eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:shadow-none">
              <Zap className="h-3.5 w-3.5 text-emerald-400 eink:text-[#F6F6F2]" aria-hidden="true" />
              <span>TLB HIT · 1.2 ns (4-Level Walk Bypassed)</span>
            </div>
          )}
          {isWalkComplete && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-amber-200 eink:border-[#141413] eink:bg-[#D4D4CE] eink:text-[#141413]">
              <Layers className="h-3.5 w-3.5 text-amber-400 eink:text-[#141413]" aria-hidden="true" />
              <span>TLB MISS · 48.0 ns Page Walk Cached</span>
            </div>
          )}
          {isWalking && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-cyan-200 tabular-nums eink:border-[#141413] eink:bg-[#E1E1DC] eink:text-[#141413]">
              <Cpu className="h-3.5 w-3.5 text-cyan-400 eink:text-[#141413]" aria-hidden="true" />
              <span>
                {walkState.status === 'checking-tlb'
                  ? 'Probing TLB Associative Cache...'
                  : `Walking MMU Stage ${walkState.activeStepIndex + 1} / 6...`}
              </span>
            </div>
          )}
          {walkState.status === 'fault' && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3.5 py-1.5 font-mono text-xs font-semibold text-rose-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]">
              <span>#GP(0) Non-Canonical or Invalid Hex Address</span>
            </div>
          )}
        </div>
      </div>

      {/* Virtual Address Input & Presets */}
      <div className="mt-5 rounded-xl border border-slate-800/80 bg-[#090D16]/75 p-4 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="flex-1">
            <label
              htmlFor="pml4-vaddr-input"
              className="flex items-center justify-between font-mono text-[11px] font-medium text-slate-400 eink:text-[#4E4E4A]"
            >
              <span>64-Bit Virtual Address (Hex)</span>
              <span
                className={
                  !parsed.valid
                    ? 'text-rose-400 eink:text-[#141413] eink:font-bold'
                    : parsed.canonicalOk
                    ? 'text-emerald-400 eink:text-[#141413] eink:font-semibold'
                    : 'text-amber-300 eink:text-[#141413] eink:underline'
                }
              >
                {!parsed.valid
                  ? 'Invalid Hex (1–16 digits)'
                  : parsed.canonicalOk
                  ? parsed.isKernelSpace
                    ? 'Canonical Higher-Half (Ring 0)'
                    : 'Canonical User Space (Ring 3)'
                  : 'Non-Canonical Sign Bits (#GP)'}
              </span>
            </label>
            <input
              id="pml4-vaddr-input"
              type="text"
              value={addressInput}
              onChange={(e) => {
                clearTimers();
                setAddressInput(e.target.value);
                setWalkState((prev) => ({ ...prev, status: 'idle', activeStepIndex: -1 }));
              }}
              spellCheck={false}
              placeholder="0x00007FFF8A2B4108"
              className="mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#0B111E] px-3.5 py-2.5 font-mono text-sm font-semibold tracking-wider text-cyan-200 placeholder:text-slate-600 transition-all focus:border-cyan-400/60 focus:outline-none focus:ring-1 focus:ring-cyan-500/50 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:placeholder:text-[#7A7A74] eink:focus:border-[#141413] eink:focus:ring-[#141413]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleTranslate}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition-all duration-200 hover:bg-cyan-400 hover:shadow-[0_0_20px_rgba(6,182,212,0.45)] whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2E2E2B] eink:hover:shadow-none"
            >
              <Sparkles className="h-3.5 w-3.5 eink:text-[#F6F6F2]" aria-hidden="true" />
              <span>Translate Address</span>
            </button>

            <button
              type="button"
              onClick={handleRandomAddress}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] px-3.5 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#D4D4CE]"
            >
              <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Random Address</span>
            </button>
          </div>
        </div>

        {/* Quick-Preset Buttons */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-slate-500 eink:text-[#4E4E4A]">Presets:</span>
          {PRESET_ADDRESSES.map((preset) => {
            const active =
              addressInput.trim().toUpperCase() === preset.address.toUpperCase();
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.address)}
                title={preset.description}
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                    : 'border-slate-800 bg-[#111827]/90 text-slate-300 hover:border-slate-700 hover:text-cyan-200 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#D4D4CE]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 64-Bit Color-Coded Bit-Field Breakdown */}
      <div className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-xs font-semibold text-slate-200 eink:text-[#141413]">
            64-Bit Virtual Address Bit-Field Breakdown (9 · 9 · 9 · 9 · 12)
          </span>
          <span className="font-mono text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
            VPN: <strong className="text-cyan-300 eink:text-[#141413]">{parsed.vpnHex}</strong>
          </span>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
          <ScrollReveal delay={75} className="h-full">
          <div className="h-full rounded-xl border border-slate-700/80 bg-[#090D16]/90 p-3 eink:border-[rgba(20,20,19,0.25)] eink:bg-[#F6F6F2]">
            <div className="flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 63–48</span>
              <span>16-bit</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-200 eink:text-[#141413]">Canonical Sign</div>
            <div className="mt-1.5 font-mono text-base font-bold text-slate-100 tabular-nums eink:text-[#141413]">
              {parsed.canonicalHex}
            </div>
            <div className="mt-1 font-mono text-[10px] leading-tight text-slate-500 tabular-nums eink:text-[#4E4E4A]">
              {parsed.canonicalBin}
            </div>
          </div>
          </ScrollReveal>

          <ScrollReveal delay={150} className="h-full">
          <div className="h-full rounded-xl border border-cyan-500/45 bg-cyan-500/10 p-3 eink:border-[rgba(20,20,19,0.3)] eink:bg-[#EAEAE4]">
            <div className="flex items-center justify-between font-mono text-[10px] text-cyan-300 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 47–39</span>
              <span>9-bit</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-100 eink:text-[#141413]">PML4 Index</div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-base font-bold text-cyan-300 eink:text-[#141413]">
                {formatHexN(parsed.pml4Idx, 3)}
              </span>
              <span className="text-xs text-slate-300 eink:text-[#4E4E4A]">#{parsed.pml4Idx}</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-cyan-200/75 tabular-nums eink:text-[#4E4E4A]">
              {toBinaryGrouped(parsed.pml4Idx, 9)}
            </div>
          </div>
          </ScrollReveal>

          <ScrollReveal delay={225} className="h-full">
          <div className="h-full rounded-xl border border-sky-500/45 bg-sky-500/10 p-3 eink:border-[rgba(20,20,19,0.35)] eink:bg-[#E1E1DC]">
            <div className="flex items-center justify-between font-mono text-[10px] text-sky-300 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 38–30</span>
              <span>9-bit</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-100 eink:text-[#141413]">PDPT Index</div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-base font-bold text-sky-300 eink:text-[#141413]">
                {formatHexN(parsed.pdptIdx, 3)}
              </span>
              <span className="text-xs text-slate-300 eink:text-[#4E4E4A]">#{parsed.pdptIdx}</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-sky-200/75 tabular-nums eink:text-[#4E4E4A]">
              {toBinaryGrouped(parsed.pdptIdx, 9)}
            </div>
          </div>
          </ScrollReveal>

          <ScrollReveal delay={300} className="h-full">
          <div className="h-full rounded-xl border border-emerald-500/45 bg-emerald-500/10 p-3 eink:border-[rgba(20,20,19,0.4)] eink:bg-[#D8D8D2]">
            <div className="flex items-center justify-between font-mono text-[10px] text-emerald-300 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 29–21</span>
              <span>9-bit</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-100 eink:text-[#141413]">PD Index</div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-base font-bold text-emerald-300 eink:text-[#141413]">
                {formatHexN(parsed.pdIdx, 3)}
              </span>
              <span className="text-xs text-slate-300 eink:text-[#4E4E4A]">#{parsed.pdIdx}</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-emerald-200/75 tabular-nums eink:text-[#4E4E4A]">
              {toBinaryGrouped(parsed.pdIdx, 9)}
            </div>
          </div>
          </ScrollReveal>

          <ScrollReveal delay={75} className="h-full">
          <div className="h-full rounded-xl border border-amber-500/45 bg-amber-500/10 p-3 eink:border-[rgba(20,20,19,0.45)] eink:bg-[#D0D0C9]">
            <div className="flex items-center justify-between font-mono text-[10px] text-amber-300 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 20–12</span>
              <span>9-bit</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-100 eink:text-[#141413]">PT Index</div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-base font-bold text-amber-300 eink:text-[#141413]">
                {formatHexN(parsed.ptIdx, 3)}
              </span>
              <span className="text-xs text-slate-300 eink:text-[#4E4E4A]">#{parsed.ptIdx}</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-amber-200/75 tabular-nums eink:text-[#4E4E4A]">
              {toBinaryGrouped(parsed.ptIdx, 9)}
            </div>
          </div>
          </ScrollReveal>

          <ScrollReveal delay={150} className="h-full">
          <div className="h-full rounded-xl border border-violet-500/45 bg-violet-500/10 p-3 eink:border-[#141413] eink:bg-[#C8C8C1]">
            <div className="flex items-center justify-between font-mono text-[10px] text-violet-300 tabular-nums eink:text-[#4E4E4A]">
              <span>Bits 11–0</span>
              <span>12-bit · 4 KiB</span>
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-100 eink:text-[#141413]">Page Offset</div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-base font-bold text-violet-300 eink:text-[#141413]">
                {formatHexN(parsed.offset, 3)}
              </span>
              <span className="text-xs text-slate-300 eink:text-[#141413]">{parsed.offset} B</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-violet-200/75 tabular-nums eink:text-[#4E4E4A]">
              {toBinaryGrouped(parsed.offset, 12)}
            </div>
          </div>
          </ScrollReveal>
        </div>
      </div>

      {/* Hardware 4-Level Page Table Walk Visualization */}
      <div className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-xs font-semibold text-slate-200 eink:text-[#141413]">
            MMU Hardware Translation Pipeline (CR3 → PML4E → PDPTE → PDE → PTE → Physical Frame)
          </span>
          {walkState.resultLatencyNs !== null && (
            <span className="font-mono text-xs text-slate-300 tabular-nums eink:text-[#141413]">
              Latency:{' '}
              <strong className={isHit ? 'text-emerald-400 eink:text-[#141413]' : 'text-amber-300 eink:text-[#141413]'}>
                {walkState.resultLatencyNs.toFixed(1)} ns
              </strong>{' '}
              <span className="text-slate-500 eink:text-[#4E4E4A]">
                ({isHit ? 'vs 48.0 ns Page Walk · 40× faster' : 'vs 1.2 ns TLB Hit'})
              </span>
            </span>
          )}
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-6">
          {displaySteps.map((step, idx) => {
            const isMiddleWalkStep = idx >= 0 && idx <= 4;
            const bypassedByTlb = isHit && isMiddleWalkStep;
            const isActiveNow =
              (walkState.status === 'walking' || walkState.status === 'walk-complete') &&
              walkState.activeStepIndex === idx;
            const isReached =
              (isWalkComplete || (walkState.status === 'walking' && walkState.activeStepIndex > idx)) ||
              (isHit && step.id === 'phys');

            const stepDelays: RevealDelay[] = [0, 75, 150, 225, 300, 300];
            return (
              <ScrollReveal key={step.id} delay={stepDelays[idx] ?? 0} className="h-full">
              <div
                className={`relative flex h-full flex-col justify-between rounded-xl border p-3.5 transition-all duration-200 ${
                  isHit && step.id === 'phys'
                    ? 'border-emerald-400/70 bg-emerald-500/15 shadow-[0_0_24px_rgba(16,185,129,0.2)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : bypassedByTlb
                    ? 'border-slate-800/70 bg-[#090D16]/45 opacity-55 eink:border-[rgba(20,20,19,0.2)] eink:bg-[#EAEAE4] eink:opacity-60'
                    : isActiveNow
                    ? 'border-cyan-400/80 bg-cyan-500/15 shadow-[0_0_22px_rgba(6,182,212,0.22)] eink:border-[1.5px] eink:border-[#141413] eink:bg-[#D4D4CE] eink:shadow-[2px_2px_0px_#141413]'
                    : isReached
                    ? 'border-emerald-500/45 bg-[#090D16]/90 eink:border-[#141413] eink:bg-[#EAEAE4]'
                    : 'border-slate-800/90 bg-[#090D16]/85 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-slate-100 eink:text-[#141413]">{step.title}</span>
                    <span className="font-mono text-[10px] text-cyan-300 tabular-nums eink:text-[#4E4E4A] eink:font-semibold">
                      {bypassedByTlb ? 'BYPASSED' : step.indexLabel}
                    </span>
                  </div>

                  <div className="mt-2 font-mono text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                    <div>{step.id === 'phys' ? 'Frame Base' : 'Entry Phys'}</div>
                    <div className="truncate font-semibold text-slate-200 tabular-nums eink:text-[#141413]">
                      {step.entryAddr}
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-1 font-mono text-[11px] text-slate-400 eink:text-[#141413]">
                    <ArrowRight className="h-3 w-3 text-cyan-400 shrink-0 eink:text-[#141413]" aria-hidden="true" />
                    <span className="truncate font-semibold text-emerald-300 tabular-nums eink:text-[#141413]">
                      {step.nextBaseAddr}
                    </span>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-slate-800/80 pt-2 eink:border-[rgba(20,20,19,0.18)]">
                  <FlagChip label="P" active={step.flags.present} />
                  <FlagChip label="R/W" active={step.flags.rw} />
                  <FlagChip label={step.flags.user ? 'U' : 'S'} active={step.flags.user} />
                  <FlagChip label="NX" active={step.flags.nx} />
                </div>
              </div>
              </ScrollReveal>
            );
          })}
        </div>

        {/* Translation Output Strip */}
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-slate-800/90 bg-[#090D16]/90 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <div className="font-mono text-xs">
            <span className="text-slate-400 eink:text-[#4E4E4A]">Resolved Physical Address: </span>
            <strong
              className={`ml-1 text-sm tabular-nums ${
                walkState.resultPhysical ? 'text-emerald-300 eink:text-[#141413]' : 'text-slate-400 eink:text-[#4E4E4A]'
              }`}
            >
              {walkState.resultPhysical ??
                (parsed.valid && parsed.canonicalOk
                  ? `${previewWalk.physicalAddress} (click Translate Address)`
                  : '—')}
            </strong>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono text-xs text-slate-400 tabular-nums eink:text-[#4E4E4A]">
            <span>
              TLB Hit Latency: <strong className="text-emerald-400 eink:text-[#141413]">1.2 ns</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              4-Level Walk Latency: <strong className="text-amber-300 eink:text-[#141413]">48.0 ns</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Live TLB Cache Table */}
      <div className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 eink:text-[#141413]" aria-hidden="true" />
            <span className="font-mono text-xs font-semibold text-slate-200 eink:text-[#141413]">
              TLB (Translation Lookaside Buffer) Cache · 6-Entry Fully Associative
            </span>
          </div>

          <button
            type="button"
            onClick={handleFlushTlb}
            disabled={tlbCache.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#090D16] px-3 py-1.5 font-mono text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.28)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#E1E1DC]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>Flush TLB</span>
          </button>
        </div>

        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090D16]/85 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#F6F6F2]">
          {tlbCache.length === 0 ? (
            <div className="px-4 py-6 text-center font-mono text-xs text-slate-500 eink:text-[#4E4E4A]">
              TLB cache is empty. Click <strong className="text-cyan-300 eink:text-[#141413]">Translate Address</strong> to observe a 48.0 ns 4-level page walk, then translate the same page again to trigger a 1.2 ns <strong className="text-emerald-300 eink:text-[#141413]">TLB HIT</strong>.
            </div>
          ) : (
            <table className="w-full min-w-[640px] border-collapse text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-slate-800/90 text-[11px] text-slate-400 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC] eink:text-[#4E4E4A]">
                  <th className="px-4 py-2.5 font-medium">Virtual Page (VPN)</th>
                  <th className="px-3 py-2.5 font-medium">Physical Frame (PFN)</th>
                  <th className="px-3 py-2.5 font-medium">Memory Region</th>
                  <th className="px-3 py-2.5 font-medium">Protection Flags</th>
                  <th className="px-4 py-2.5 text-right font-medium">Lookups</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 eink:divide-[rgba(20,20,19,0.16)]">
                {tlbCache.map((entry) => {
                  const isHighlighted = walkState.highlightedVpnKey === entry.vpnKey;
                  return (
                    <tr
                      key={entry.vpnKey}
                      className={`transition-colors ${
                        isHighlighted && isHit
                          ? 'bg-emerald-500/12 eink:bg-[#D4D4CE]'
                          : isHighlighted && isWalkComplete
                          ? 'bg-cyan-500/10 eink:bg-[#EAEAE4]'
                          : 'hover:bg-slate-900/40 eink:hover:bg-[#EAEAE4]'
                      }`}
                    >
                      <td className="px-4 py-2.5 font-semibold text-cyan-300 tabular-nums eink:text-[#141413]">
                        {entry.vpnHex}
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-emerald-300 tabular-nums eink:text-[#141413]">
                        {entry.pfnHex}
                      </td>
                      <td className="px-3 py-2.5 text-slate-300 eink:text-[#4E4E4A]">{entry.regionLabel}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <FlagChip label="P" active={entry.flags.present} />
                          <FlagChip label="R/W" active={entry.flags.rw} />
                          <FlagChip label={entry.flags.user ? 'U' : 'S'} active={entry.flags.user} />
                          <FlagChip label="NX" active={entry.flags.nx} />
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-300 tabular-nums eink:text-[#141413]">
                        {entry.hits}×
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
    </ScrollReveal>
  );
}
