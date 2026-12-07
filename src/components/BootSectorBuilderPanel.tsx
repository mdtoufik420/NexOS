import { useMemo, useState } from 'react';
import { Binary, ChevronDown, ChevronUp, Download, Play } from 'lucide-react';
import {
  BootSectorBuildResult,
  buildBootSectorBin,
  VGA_COLOR_OPTIONS
} from '../utils/bootSectorBuilder';

interface BootSectorBuilderPanelProps {
  onBuildAndBoot: (result: BootSectorBuildResult) => void;
}

export function BootSectorBuilderPanel({ onBuildAndBoot }: BootSectorBuilderPanelProps) {
  const [expanded, setExpanded] = useState<boolean>(true);
  const [bannerTitle, setBannerTitle] = useState<string>('NexOS v2.4 Custom Kernel');
  const [promptText, setPromptText] = useState<string>('NexOS>_ ');
  const [colorAttr, setColorAttr] = useState<number>(0x0a);

  const buildResult = useMemo(
    () =>
      buildBootSectorBin({
        bannerTitle,
        promptText,
        colorAttr
      }),
    [bannerTitle, promptText, colorAttr]
  );

  const handleDownloadBin = () => {
    const copy = new Uint8Array(buildResult.bytes.length);
    copy.set(buildResult.bytes);
    const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'nexos_custom_boot.bin';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="rounded-lg border border-amber-500/25 bg-[#0B0F1A]/90 transition-colors eink:border eink:border-[#141413] eink:bg-[#F6F6F2]">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-2 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-400 eink:focus-visible:outline-[#141413]"
        >
          <Binary className="h-4 w-4 text-amber-400 shrink-0 eink:text-[#141413]" aria-hidden="true" />
          <span className="font-mono text-xs font-semibold text-slate-100 eink:text-[#141413]">
            512B Bootloader Builder
          </span>
          <span className="hidden font-mono text-[11px] text-slate-400 sm:inline eink:text-[#4E4E4A]">
            · Zero-NASM 16-bit x86 MBR Assembler (ORG 0x7C00)
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400 eink:text-[#141413]" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400 eink:text-[#141413]" aria-hidden="true" />
          )}
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-emerald-300 tabular-nums eink:font-semibold eink:text-[#141413]">
            {buildResult.bytesUsed} / 512 bytes used
          </span>
          <button
            type="button"
            onClick={() => onBuildAndBoot(buildResult)}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 whitespace-nowrap shrink-0 cursor-pointer eink:border eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
          >
            <Play className="h-3 w-3 fill-current eink:fill-none eink:text-[#F6F6F2]" aria-hidden="true" />
            <span>Build &amp; Boot in VM</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadBin}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#111827] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/60 hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413] eink:hover:bg-[#E1E1DC]"
          >
            <Download className="h-3 w-3 text-amber-400 eink:text-[#141413]" aria-hidden="true" />
            <span>Download .bin</span>
          </button>
        </div>
      </div>

      {/* Builder Body */}
      {expanded && (
        <div className="grid grid-cols-1 gap-4 border-t border-slate-800/80 p-4 lg:grid-cols-12 eink:border-[rgba(20,20,19,0.22)]">
          {/* Left: Custom Sector Configuration Inputs */}
          <div className="space-y-3 lg:col-span-5">
            <div>
              <label
                htmlFor="mbr-banner-input"
                className="block font-mono text-[11px] font-medium text-slate-300 eink:text-[#141413]"
              >
                Boot Banner Title
              </label>
              <input
                id="mbr-banner-input"
                type="text"
                maxLength={72}
                value={bannerTitle}
                onChange={(e) => setBannerTitle(e.target.value)}
                placeholder="NexOS v2.4 Custom Kernel"
                className="mt-1 w-full rounded-md border border-slate-700/80 bg-[#060911] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-400 focus:outline-none eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413] eink:placeholder:text-[#4E4E4A]"
              />
            </div>

            <div>
              <label
                htmlFor="mbr-prompt-input"
                className="block font-mono text-[11px] font-medium text-slate-300 eink:text-[#141413]"
              >
                Custom Owner / Prompt Text
              </label>
              <input
                id="mbr-prompt-input"
                type="text"
                maxLength={48}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="NexOS>_ "
                className="mt-1 w-full rounded-md border border-slate-700/80 bg-[#060911] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-400 focus:outline-none eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413] eink:placeholder:text-[#4E4E4A]"
              />
            </div>

            <div>
              <span className="block font-mono text-[11px] font-medium text-slate-300 eink:text-[#141413]">
                VGA Text Color Attribute (INT 0x10 BH/BL)
              </span>
              <div
                role="radiogroup"
                aria-label="VGA Text Color Attribute"
                className="mt-1.5 grid grid-cols-2 gap-1.5"
              >
                {VGA_COLOR_OPTIONS.map((opt) => {
                  const selected = colorAttr === opt.attr;
                  return (
                    <button
                      key={opt.attr}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setColorAttr(opt.attr)}
                      className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'border-amber-400/70 bg-amber-500/15 text-amber-200 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]'
                          : 'border-slate-700/80 bg-[#060911] text-slate-300 hover:border-slate-600 eink:border-[rgba(20,20,19,0.28)] eink:bg-[#ECECE8] eink:text-[#141413] eink:hover:border-[#141413]'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-xs ${opt.swatchBgClass} eink:border eink:border-[#141413] eink:bg-[#141413] ${
                            selected ? 'eink:border-[#F6F6F2] eink:bg-[#F6F6F2]' : ''
                          }`}
                        />
                        <span className="truncate">{opt.name}</span>
                      </span>
                      <span className="tabular-nums opacity-80">{opt.hexLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Live Hex Dump Preview */}
          <div className="flex flex-col justify-between rounded-md border border-slate-800/90 bg-[#060911] p-3 lg:col-span-7 eink:border-[#141413] eink:bg-[#E5E5DF]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5 font-mono text-[11px] eink:border-[rgba(20,20,19,0.2)]">
              <span className="font-semibold text-amber-300 eink:text-[#141413]">
                Live Hex Dump Preview · 512B Flat Binary
              </span>
              <span className="text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                SI=0x7C{buildResult.stringOffset.toString(16).toUpperCase().padStart(2, '0')} · {buildResult.bytesUsed}/512 B
              </span>
            </div>

            <div className="space-y-1 overflow-x-auto font-mono text-[11px] leading-5 tabular-nums">
              {buildResult.hexRows.map((row) => (
                <div
                  key={row.offsetLabel}
                  className="flex items-center gap-2.5 whitespace-nowrap"
                >
                  <span className="text-amber-400/90 font-semibold eink:text-[#141413]">
                    {row.offsetLabel}:
                  </span>
                  <span className="w-12 text-[10px] text-slate-500 eink:text-[#4E4E4A]">
                    [{row.regionLabel.trim()}]
                  </span>
                  <span className="text-slate-200 eink:text-[#141413]">
                    {row.hexPairs.slice(0, 8).join(' ')}{' '}
                    <span className="text-slate-600 eink:text-[#4E4E4A]">|</span>{' '}
                    {row.highlightTailSignature ? (
                      <>
                        {row.hexPairs.slice(8, 14).join(' ')}{' '}
                        <span className="font-bold text-emerald-300 eink:underline eink:text-[#141413]">
                          {row.hexPairs.slice(14, 16).join(' ')}
                        </span>
                      </>
                    ) : (
                      row.hexPairs.slice(8, 16).join(' ')
                    )}
                  </span>
                  <span className="ml-auto pl-2 text-cyan-300/85 eink:text-[#4E4E4A]">
                    |{row.ascii}|
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2 font-mono text-[10px] text-slate-400 eink:border-[rgba(20,20,19,0.2)] eink:text-[#4E4E4A]">
              <span>
                Opcodes: <span className="text-slate-200 eink:font-semibold eink:text-[#141413]">{buildResult.codeBytesLength} B</span> · ASCII+NUL:{' '}
                <span className="text-slate-200 eink:font-semibold eink:text-[#141413]">{buildResult.payloadBytesLength} B</span> · MBR Sig:{' '}
                <span className="text-emerald-300 eink:font-semibold eink:text-[#141413]">0x55AA @ 0x01FE</span>
              </span>
              <span className="text-slate-400 eink:text-[#4E4E4A]">
                QEMU: qemu-system-x86_64 -fda nexos_custom_boot.bin
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
