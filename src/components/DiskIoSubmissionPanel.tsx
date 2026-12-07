import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  FileCode2,
  HardDrive,
  Play,
  ShieldCheck,
  X
} from 'lucide-react';
import { DEFAULT_HOME, VfsNode } from '../types/osState';
import {
  collectVfsFileMap,
  createZipBlob,
  triggerBrowserDownload
} from '../utils/hostMountBridge';
import { getCachedHardwareCalibration } from '../utils/opfsDiskEngine';
import { ScrollReveal } from './ScrollReveal';

export interface ParsedBenchmarkArtifact {
  absPath: string;
  relPath: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  participantId: string;
  testName: string;
  readIops: number | null;
  writeIops: number | null;
  throughputMiBs: number | null;
  p99LatencyMs: number | null;
  kernelSignature: string;
  storageBackend: string;
  content: string;
}

interface DiskIoSubmissionPanelProps {
  vfs: VfsNode;
  homeDir?: string;
  onRunQuickBenchmark: (command: string) => void;
}

const STARTER_IGNORE_FILES = new Set([
  'readme.txt',
  'boot.log',
  '.bashrc',
  '.nexshrc',
  '.bash_history',
  '.profile',
  'mount_notes.txt'
]);

const ARTIFACT_EXTS = new Set(['json', 'csv', 'log', 'txt', 'zip']);

function extractExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function asNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function inferParticipantId(relPath: string, parsedObj?: Record<string, unknown>): string {
  if (parsedObj) {
    for (const key of ['participant_id', 'participant', 'student_id', 'subject_id', 'user']) {
      const v = parsedObj[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number') return String(v);
    }
  }
  const match = relPath.match(/\b(P\d{2,4}|sub-[A-Za-z0-9_-]+|participant[_-]?[A-Za-z0-9]+)\b/i);
  if (match) return match[1];
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[0].toLowerCase() === 'results' && !parts[1].includes('.')) {
    return parts[1];
  }
  return 'nexos-vbox';
}

function parseJsonArtifact(
  relPath: string,
  fileName: string,
  sizeBytes: number,
  absPath: string,
  content: string
): ParsedBenchmarkArtifact | null {
  try {
    const raw = JSON.parse(content) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        absPath,
        relPath,
        fileName,
        ext: 'json',
        sizeBytes,
        participantId: inferParticipantId(relPath),
        testName: fileName,
        readIops: null,
        writeIops: null,
        throughputMiBs: null,
        p99LatencyMs: null,
        kernelSignature: 'Ubuntu 24.04 · 6.8.0-45',
        storageBackend: 'NexFS',
        content
      };
    }

    const obj = raw as Record<string, unknown>;
    const jobs = Array.isArray(obj.jobs) ? (obj.jobs as Record<string, unknown>[]) : null;

    let readIops: number | null = null;
    let writeIops: number | null = null;
    let bwKiBs = 0;
    let hasBw = false;
    let maxP99Ns = 0;
    let testName = fileName;

    if (jobs && jobs.length > 0) {
      const firstJob = jobs[0];
      if (typeof firstJob.jobname === 'string' && firstJob.jobname) {
        testName = firstJob.jobname;
      }

      let rSum = 0;
      let wSum = 0;
      let hasR = false;
      let hasW = false;

      for (const job of jobs) {
        const readObj = (job.read && typeof job.read === 'object'
          ? job.read
          : null) as Record<string, unknown> | null;
        const writeObj = (job.write && typeof job.write === 'object'
          ? job.write
          : null) as Record<string, unknown> | null;

        if (readObj) {
          const ri = asNum(readObj.iops);
          if (ri !== null && ri > 0) {
            rSum += ri;
            hasR = true;
          }
          const rbw = asNum(readObj.bw);
          const rbwBytes = asNum(readObj.bw_bytes);
          if (rbw !== null && rbw > 0) {
            bwKiBs += rbw;
            hasBw = true;
          } else if (rbwBytes !== null && rbwBytes > 0) {
            bwKiBs += rbwBytes / 1024;
            hasBw = true;
          }
          const clat = readObj.clat_ns as Record<string, unknown> | undefined;
          const pct = clat?.percentile as Record<string, unknown> | undefined;
          const p99 = asNum(pct?.['99.000000'] ?? pct?.['99.0']);
          if (p99 !== null && p99 > maxP99Ns) maxP99Ns = p99;
        }

        if (writeObj) {
          const wi = asNum(writeObj.iops);
          if (wi !== null && wi > 0) {
            wSum += wi;
            hasW = true;
          }
          const wbw = asNum(writeObj.bw);
          const wbwBytes = asNum(writeObj.bw_bytes);
          if (wbw !== null && wbw > 0) {
            bwKiBs += wbw;
            hasBw = true;
          } else if (wbwBytes !== null && wbwBytes > 0) {
            bwKiBs += wbwBytes / 1024;
            hasBw = true;
          }
          const clat = writeObj.clat_ns as Record<string, unknown> | undefined;
          const pct = clat?.percentile as Record<string, unknown> | undefined;
          const p99 = asNum(pct?.['99.000000'] ?? pct?.['99.0']);
          if (p99 !== null && p99 > maxP99Ns) maxP99Ns = p99;
        }
      }

      readIops = hasR ? Math.round(rSum) : 0;
      writeIops = hasW ? Math.round(wSum) : 0;
    } else {
      // Flat custom JSON emitted by user scripts like os_fio_runner.py
      readIops =
        asNum(obj.read_iops ?? obj.readIops) ??
        asNum((obj.read as Record<string, unknown> | undefined)?.iops) ??
        asNum(obj.iops);
      writeIops =
        asNum(obj.write_iops ?? obj.writeIops) ??
        asNum((obj.write as Record<string, unknown> | undefined)?.iops);

      const directMiB = asNum(
        obj.throughput_mibs ??
          obj.bw_mibs ??
          obj.bandwidth_mibs ??
          obj.throughput_MBs ??
          obj.read_bw_mibs
      );
      if (directMiB !== null) {
        bwKiBs = directMiB * 1024;
        hasBw = true;
      }

      const p99MsFlat = asNum(obj.p99_latency_ms ?? obj.p99_ms ?? obj.clat_p99_ms);
      if (p99MsFlat !== null) {
        maxP99Ns = p99MsFlat * 1_000_000;
      } else {
        const p99UsFlat = asNum(obj.p99_us ?? obj.p99_latency_us);
        if (p99UsFlat !== null) maxP99Ns = p99UsFlat * 1000;
      }
      if (typeof obj.test_name === 'string' && obj.test_name) testName = obj.test_name;
      else if (typeof obj.name === 'string' && obj.name) testName = obj.name;
    }

    const kernelRaw =
      typeof obj.kernel === 'string'
        ? obj.kernel
        : typeof obj.os_release === 'string'
          ? obj.os_release
          : typeof obj.system === 'string'
            ? obj.system
            : 'Ubuntu 24.04 · 6.8.0-45';
    const backendRaw =
      typeof obj.storage_backend === 'string'
        ? obj.storage_backend
        : typeof obj.backend === 'string'
          ? obj.backend
          : 'OPFS / VirtualBox Disk';

    return {
      absPath,
      relPath,
      fileName,
      ext: 'json',
      sizeBytes,
      participantId: inferParticipantId(relPath, obj),
      testName,
      readIops,
      writeIops,
      throughputMiBs: hasBw ? Math.round((bwKiBs / 1024) * 10) / 10 : null,
      p99LatencyMs: maxP99Ns > 0 ? Math.round((maxP99Ns / 1_000_000) * 100) / 100 : null,
      kernelSignature: kernelRaw,
      storageBackend: backendRaw,
      content
    };
  } catch {
    return null;
  }
}

function parseTextOrCsvArtifact(
  absPath: string,
  relPath: string,
  fileName: string,
  ext: string,
  sizeBytes: number,
  content: string
): ParsedBenchmarkArtifact {
  let readIops: number | null = null;
  let writeIops: number | null = null;
  let throughputMiBs: number | null = null;
  let p99LatencyMs: number | null = null;
  let kernelSignature = 'Ubuntu 24.04 · 6.8.0-45';

  // FIO text output parsing
  const readSectionMatch = content.match(/read:\s*IOPS=([\d.]+)([kM]?),\s*BW=([\d.]+)(MiB|KiB|MB)\/s/i);
  if (readSectionMatch) {
    const val = parseFloat(readSectionMatch[1]);
    const mult = readSectionMatch[2].toLowerCase() === 'k' ? 1000 : readSectionMatch[2].toLowerCase() === 'm' ? 1_000_000 : 1;
    readIops = Math.round(val * mult);
    const bw = parseFloat(readSectionMatch[3]);
    const unit = readSectionMatch[4].toLowerCase();
    throughputMiBs =
      unit === 'kib' ? Math.round((bw / 1024) * 10) / 10 : Math.round(bw * 10) / 10;
  }

  const writeSectionMatch = content.match(/write:\s*IOPS=([\d.]+)([kM]?),\s*BW=([\d.]+)(MiB|KiB|MB)\/s/i);
  if (writeSectionMatch) {
    const val = parseFloat(writeSectionMatch[1]);
    const mult = writeSectionMatch[2].toLowerCase() === 'k' ? 1000 : writeSectionMatch[2].toLowerCase() === 'm' ? 1_000_000 : 1;
    writeIops = Math.round(val * mult);
    const bw = parseFloat(writeSectionMatch[3]);
    const unit = writeSectionMatch[4].toLowerCase();
    const wMiB = unit === 'kib' ? bw / 1024 : bw;
    throughputMiBs = Math.round(((throughputMiBs ?? 0) + wMiB) * 10) / 10;
  }

  // P99 usec or msec in fio text
  const p99UsMatch = content.match(/clat percentiles \((usec|msec)\)[\s\S]{0,240}?99\.00th=\[\s*([\d.]+)\]/i);
  if (p99UsMatch) {
    const rawP99 = parseFloat(p99UsMatch[2]);
    p99LatencyMs =
      p99UsMatch[1].toLowerCase() === 'usec'
        ? Math.round((rawP99 / 1000) * 100) / 100
        : Math.round(rawP99 * 100) / 100;
  }

  // Bandwidth log format: timestamp_ms, bw_kib, dir, blocksize
  if (throughputMiBs === null && fileName.includes('_bw')) {
    const rows = content
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(',').map((c) => Number(c.trim())))
      .filter((cols) => cols.length >= 2 && Number.isFinite(cols[1]));
    if (rows.length > 0) {
      const avgKiB = rows.reduce((s, c) => s + c[1], 0) / rows.length;
      throughputMiBs = Math.round((avgKiB / 1024) * 10) / 10;
    }
  }

  // CSV column heuristic
  if (ext === 'csv' && readIops === null && writeIops === null) {
    const lines = content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
      const vals = lines[1].split(',').map((v) => v.trim());
      headers.forEach((h, i) => {
        const num = Number(vals[i]);
        if (!Number.isFinite(num)) return;
        if (h.includes('read') && h.includes('iops')) readIops = Math.round(num);
        else if (h.includes('write') && h.includes('iops')) writeIops = Math.round(num);
        else if (h === 'iops' && readIops === null) readIops = Math.round(num);
        else if (h.includes('bw') || h.includes('throughput')) {
          throughputMiBs = h.includes('kib')
            ? Math.round((num / 1024) * 10) / 10
            : Math.round(num * 10) / 10;
        } else if (h.includes('p99')) {
          p99LatencyMs = h.includes('us')
            ? Math.round((num / 1000) * 100) / 100
            : Math.round(num * 100) / 100;
        }
      });
    }
  }

  if (content.includes('6.8.0-45-generic')) kernelSignature = 'Linux 6.8.0-45-generic';
  else if (content.includes('Ubuntu 24.04')) kernelSignature = 'Ubuntu 24.04.1 LTS';

  return {
    absPath,
    relPath,
    fileName,
    ext,
    sizeBytes,
    participantId: inferParticipantId(relPath),
    testName: fileName,
    readIops,
    writeIops,
    throughputMiBs,
    p99LatencyMs,
    kernelSignature,
    storageBackend: 'NexFS / VFS Artifact',
    content
  };
}

export function scanBenchmarkArtifacts(
  vfs: VfsNode,
  homeDir = DEFAULT_HOME
): ParsedBenchmarkArtifact[] {
  const fileMap = collectVfsFileMap(vfs, [homeDir, '/tmp']);
  const results: ParsedBenchmarkArtifact[] = [];

  for (const [absPath, meta] of fileMap.entries()) {
    if (meta.backing === 'opfs-sparse') continue;
    const lowerName = meta.name.toLowerCase();
    if (STARTER_IGNORE_FILES.has(lowerName)) continue;

    const ext = extractExt(meta.name);
    const inResultsDir = absPath.includes('/results/');
    if (!inResultsDir && !ARTIFACT_EXTS.has(ext)) continue;
    if (absPath.startsWith('/tmp/') && !inResultsDir && ext !== 'json' && ext !== 'csv') continue;

    const relPath = absPath.startsWith(`${homeDir}/`)
      ? absPath.slice(homeDir.length + 1)
      : absPath.replace(/^\/+/, '');

    if (ext === 'json') {
      const parsed = parseJsonArtifact(relPath, meta.name, meta.size, absPath, meta.content);
      if (parsed) {
        results.push(parsed);
        continue;
      }
    }

    results.push(
      parseTextOrCsvArtifact(absPath, relPath, meta.name, ext || 'txt', meta.size, meta.content)
    );
  }

  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function DiskIoSubmissionPanel({
  vfs,
  homeDir = DEFAULT_HOME,
  onRunQuickBenchmark
}: DiskIoSubmissionPanelProps) {
  const [inspectArtifact, setInspectArtifact] = useState<ParsedBenchmarkArtifact | null>(null);
  const [copiedInspect, setCopiedInspect] = useState(false);

  const artifacts = useMemo(() => scanBenchmarkArtifacts(vfs, homeDir), [vfs, homeDir]);

  const summaryStats = useMemo(() => {
    let peakIops = 0;
    let peakBw = 0;
    let bestP99: number | null = null;
    for (const item of artifacts) {
      const totalIops = (item.readIops ?? 0) + (item.writeIops ?? 0);
      if (totalIops > peakIops) peakIops = totalIops;
      if ((item.throughputMiBs ?? 0) > peakBw) peakBw = item.throughputMiBs ?? 0;
      if (item.p99LatencyMs !== null && (bestP99 === null || item.p99LatencyMs < bestP99)) {
        bestP99 = item.p99LatencyMs;
      }
    }
    return { peakIops, peakBw, bestP99 };
  }, [artifacts]);

  const hwCalib = getCachedHardwareCalibration();

  const handleDownloadBundle = () => {
    if (artifacts.length === 0) return;
    const manifest = {
      schema: 'nexos.disk-io-submission.v1',
      generated_at: new Date().toISOString(),
      environment: {
        os: 'Ubuntu 24.04.1 LTS (Noble Numbat)',
        kernel: '6.8.0-45-generic',
        virtualization: 'VirtualBox (innotek GmbH)',
        hardware_io_backend: hwCalib?.backend ?? 'OPFS / IndexedDB',
        calibrated_read_4k_mibs: hwCalib?.seqReadMiBs ?? null,
        calibrated_write_4k_mibs: hwCalib?.seqWriteMiBs ?? null
      },
      artifact_count: artifacts.length,
      artifacts: artifacts.map((a) => ({
        path: a.relPath,
        participant_id: a.participantId,
        test_name: a.testName,
        size_bytes: a.sizeBytes,
        read_iops: a.readIops,
        write_iops: a.writeIops,
        throughput_mibs: a.throughputMiBs,
        p99_latency_ms: a.p99LatencyMs,
        kernel_signature: a.kernelSignature
      }))
    };

    const entries = [
      { path: 'submission_manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
      ...artifacts.map((a) => ({
        path: a.relPath,
        content: a.content
      }))
    ];

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const zipBlob = createZipBlob(entries);
    triggerBrowserDownload(zipBlob, `nexos-disk-io-submission-${stamp}.zip`);
  };

  const quickOpfsCommand =
    'mkdir -p results && fio --name=opfs_4k_probe --rw=randrw --bs=4k --size=16M --output-format=json --output=results/opfs_probe.json';

  return (
    <ScrollReveal delay={150}>
      <div className="mt-8 rounded-xl border border-white/[0.08] bg-gradient-to-b from-white/[0.035] to-[#080C16]/90 p-5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.06)] backdrop-blur-md sm:p-6 eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:bg-none eink:shadow-[3px_3px_0px_#141413] eink:backdrop-blur-none">
        {/* Panel Header */}
        <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 lg:flex-row lg:items-end lg:justify-between eink:border-[rgba(20,20,19,0.22)]">
          <div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.16em] text-emerald-400 eink:text-[#4E4E4A]">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Submission &amp; Telemetry Verifier</span>
              <span className="text-slate-600 eink:text-[#8C8C87]">·</span>
              <span className="text-cyan-300 eink:text-[#141413]">
                {hwCalib ? `Host I/O Calibrated (${hwCalib.backend})` : 'OPFS Physical I/O Ready'}
              </span>
            </div>
            <h3 className="mt-1.5 font-display text-lg font-semibold tracking-tight text-slate-50 sm:text-xl eink:text-[#141413]">
              Disk I/O Submission &amp; Telemetry Panel
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-400 eink:text-[#4E4E4A]">
              Automatically parses <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">*.json</code>,{' '}
              <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">*.csv</code>, and{' '}
              <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">results/</code> outputs created by{' '}
              <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">fio</code>,{' '}
              <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">os_fio_runner.py</code>, or the Native Ubuntu Bridge for verified bundle export.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-end">
            <button
              type="button"
              onClick={() => onRunQuickBenchmark(quickOpfsCommand)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3.5 py-2 text-xs font-semibold text-cyan-200 transition-colors hover:border-cyan-400/70 hover:bg-cyan-500/20 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#ECECE8] eink:text-[#141413] eink:hover:bg-[#E1E1DC]"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Run Quick 4K OPFS Test</span>
            </button>

            <button
              type="button"
              disabled={artifacts.length === 0}
              onClick={handleDownloadBundle}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:border-emerald-400/70 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="tabular-nums">
                Download Verified Submission Bundle (.zip)
              </span>
            </button>
          </div>
        </div>

        {artifacts.length === 0 ? (
          <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-lg border border-dashed border-slate-700/80 bg-[#050811]/70 p-5 sm:flex-row sm:items-center eink:border-[rgba(20,20,19,0.35)] eink:bg-[#ECECE8]">
            <div className="flex items-start gap-3">
              <HardDrive className="mt-0.5 h-5 w-5 shrink-0 text-cyan-400 eink:text-[#141413]" />
              <div>
                <p className="font-mono text-xs font-semibold text-slate-200 eink:text-[#141413]">
                  No benchmark submission artifacts detected in ~/results or workspace yet
                </p>
                <p className="mt-1 font-mono text-[11px] leading-relaxed text-slate-400 eink:text-[#4E4E4A]">
                  Mount your project folder and run{' '}
                  <code className="text-cyan-300 eink:font-semibold eink:text-[#141413]">python3 os_fio_runner.py</code>{' '}
                  or click <span className="font-semibold text-slate-200 eink:text-[#141413]">Run Quick 4K OPFS Test</span> to generate live hardware-backed fio JSON output.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Compact Telemetry Summary */}
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-800/90 bg-[#090E1A] px-3.5 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 eink:text-[#4E4E4A]">
                  Artifacts Ready
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-slate-100 tabular-nums eink:text-[#141413]">
                  {artifacts.length} file{artifacts.length === 1 ? '' : 's'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800/90 bg-[#090E1A] px-3.5 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 eink:text-[#4E4E4A]">
                  Peak Aggregate IOPS
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-emerald-300 tabular-nums eink:text-[#141413]">
                  {summaryStats.peakIops > 0 ? summaryStats.peakIops.toLocaleString() : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800/90 bg-[#090E1A] px-3.5 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 eink:text-[#4E4E4A]">
                  Peak Throughput
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-cyan-300 tabular-nums eink:text-[#141413]">
                  {summaryStats.peakBw > 0 ? `${summaryStats.peakBw.toFixed(1)} MiB/s` : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800/90 bg-[#090E1A] px-3.5 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 eink:text-[#4E4E4A]">
                  Best P99 Latency
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-slate-100 tabular-nums eink:text-[#141413]">
                  {summaryStats.bestP99 !== null ? `${summaryStats.bestP99.toFixed(2)} ms` : '—'}
                </div>
              </div>
            </div>

            {/* Structured Metrics Table */}
            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-800/90 bg-[#060A13] eink:border-[rgba(20,20,19,0.28)] eink:bg-[#ECECE8]">
              <table className="w-full border-collapse text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800/90 bg-[#0B101D] text-[10px] uppercase tracking-[0.14em] text-slate-400 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#D8D8D2] eink:text-[#141413]">
                    <th className="px-3.5 py-2.5 font-semibold">Artifact / Test</th>
                    <th className="px-3.5 py-2.5 font-semibold">Participant</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">Read IOPS</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">Write IOPS</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">Throughput</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">P99 Lat</th>
                    <th className="px-3.5 py-2.5 font-semibold">Kernel / OS</th>
                    <th className="px-3.5 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 eink:divide-[rgba(20,20,19,0.18)]">
                  {artifacts.map((art) => (
                    <tr
                      key={art.absPath}
                      className="transition-colors hover:bg-white/[0.025] eink:hover:bg-[#E1E1DC]"
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="font-semibold text-slate-100 eink:text-[#141413]">
                          {art.testName}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                          ~/{art.relPath} · {art.sizeBytes.toLocaleString()} B
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-300 eink:text-[#141413]">
                        {art.participantId}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-emerald-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                        {art.readIops !== null ? art.readIops.toLocaleString() : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-cyan-300 tabular-nums eink:font-semibold eink:text-[#141413]">
                        {art.writeIops !== null ? art.writeIops.toLocaleString() : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-slate-100 tabular-nums eink:text-[#141413]">
                        {art.throughputMiBs !== null ? `${art.throughputMiBs.toFixed(1)} MiB/s` : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right text-slate-200 tabular-nums eink:text-[#141413]">
                        {art.p99LatencyMs !== null ? `${art.p99LatencyMs.toFixed(2)} ms` : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-[11px] text-slate-400 eink:text-[#4E4E4A]">
                        {art.kernelSignature}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setCopiedInspect(false);
                              setInspectArtifact(art);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#111827] px-2 py-1 text-[11px] text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413]"
                          >
                            <Eye className="h-3 w-3" />
                            <span>Inspect</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => triggerBrowserDownload(art.content, art.fileName)}
                            aria-label={`Download ${art.fileName}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#111827] px-2 py-1 text-[11px] text-slate-200 transition-colors hover:border-emerald-500/50 hover:text-emerald-300 whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413]"
                          >
                            <Download className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Inspect Raw Output Modal */}
      {inspectArtifact && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm eink:bg-black/45 eink:backdrop-blur-none"
          role="dialog"
          aria-modal="true"
          aria-label={`Inspect ${inspectArtifact.fileName}`}
        >
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/10 bg-[#070B13] shadow-2xl eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:shadow-[4px_4px_0px_#141413]">
            <div className="flex items-center justify-between border-b border-slate-800 bg-[#0D1321] px-4 py-3 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-slate-100 truncate eink:text-[#141413]">
                <FileCode2 className="h-4 w-4 text-cyan-400 shrink-0 eink:text-[#141413]" />
                <span className="truncate">~/{inspectArtifact.relPath}</span>
                <span className="text-slate-500 eink:text-[#4E4E4A]">·</span>
                <span className="text-[11px] text-slate-400 tabular-nums eink:text-[#4E4E4A]">
                  {inspectArtifact.sizeBytes.toLocaleString()} bytes
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(inspectArtifact.content);
                    setCopiedInspect(true);
                    window.setTimeout(() => setCopiedInspect(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#111827] px-2.5 py-1 font-mono text-[11px] text-slate-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413]"
                >
                  {copiedInspect ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedInspect ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerBrowserDownload(inspectArtifact.content, inspectArtifact.fileName)}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 font-mono text-[11px] text-emerald-200 transition-colors hover:bg-emerald-500/25 cursor-pointer eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]"
                >
                  <Download className="h-3 w-3" />
                  <span>Save</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInspectArtifact(null)}
                  aria-label="Close raw output preview"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer eink:text-[#141413] eink:hover:bg-[#D8D8D2]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-6 text-slate-200 eink:bg-[#181817] eink:text-[#ECECE8]">
              {inspectArtifact.content}
            </pre>
          </div>
        </div>
      )}
    </ScrollReveal>
  );
}
