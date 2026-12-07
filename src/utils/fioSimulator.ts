import { DEFAULT_HOME, VfsNode } from '../types/osState';
import {
  getCachedHardwareCalibration,
  OpfsBenchmarkResult,
  runRealHardwareFioBenchmark
} from './opfsDiskEngine';
import {
  bumpProcDiskstats,
  cloneVfs,
  getNodeAt,
  getParentAndName,
  resolveAbsPath
} from './posixShell';

export interface FioJobConfig {
  name: string;
  rw: 'read' | 'write' | 'randread' | 'randwrite' | 'randrw';
  bs: string;
  bsBytes: number;
  sizeLabel: string;
  sizeMiB: number;
  ioengine: string;
  iodepth: number;
  numjobs: number;
  directory: string;
  filename?: string;
  runtimeSec?: number;
  rwmixread: number;
  outputFile?: string;
  outputFormat: 'normal' | 'json' | 'json+';
  writeBwLog?: string;
  sourceConfigFile?: string;
  readonly?: boolean;
  allowFileCreate?: boolean;
}

function parseByteSize(raw: string, fallbackBytes: number): number {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmMgG]?)[iI]?[bB]?$/);
  if (!m) return fallbackBytes;
  const num = parseFloat(m[1]);
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'k') return Math.max(512, Math.round(num * 1024));
  if (unit === 'm') return Math.max(4096, Math.round(num * 1024 * 1024));
  if (unit === 'g') return Math.max(4096, Math.round(num * 1024 * 1024 * 1024));
  return Math.max(512, Math.round(num));
}

function parseDurationSec(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([smh]?)$/i);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const u = (m[2] || 's').toLowerCase();
  if (u === 'm') return Math.round(n * 60);
  if (u === 'h') return Math.round(n * 3600);
  return Math.max(1, Math.round(n));
}

function normalizeRw(val: string): FioJobConfig['rw'] | null {
  const v = val.trim().toLowerCase();
  if (v === 'read' || v === 'seqread') return 'read';
  if (v === 'write' || v === 'seqwrite') return 'write';
  if (v === 'randread') return 'randread';
  if (v === 'randwrite') return 'randwrite';
  if (v === 'randrw' || v === 'rw' || v === 'readwrite') return 'randrw';
  return null;
}

function parseIniJobFile(content: string): {
  jobs: { sectionName: string; params: Record<string, string> }[];
} {
  const globalParams: Record<string, string> = {};
  const sections: { name: string; params: Record<string, string> }[] = [];
  let currentSection = 'global';
  let currentMap: Record<string, string> = globalParams;

  for (const rawLine of content.replace(/\r\n/g, '\n').split('\n')) {
    const clean = rawLine.split(/[;#]/)[0].trim();
    if (!clean) continue;

    const secMatch = clean.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      if (currentSection.toLowerCase() === 'global') {
        currentMap = globalParams;
      } else {
        currentMap = {};
        sections.push({ name: currentSection, params: currentMap });
      }
      continue;
    }

    const eqIdx = clean.indexOf('=');
    if (eqIdx > 0) {
      const k = clean.slice(0, eqIdx).trim().toLowerCase();
      const v = clean.slice(eqIdx + 1).trim();
      currentMap[k] = v;
    } else {
      // Bare boolean flag inside .fio file (e.g. direct=1 or time_based)
      currentMap[clean.toLowerCase()] = '1';
    }
  }

  if (sections.length === 0) {
    return {
      jobs: [{ sectionName: 'fio-job', params: { ...globalParams } }]
    };
  }

  return {
    jobs: sections.map((s) => ({
      sectionName: s.name,
      params: { ...globalParams, ...s.params }
    }))
  };
}

function applyParamMap(base: FioJobConfig, params: Record<string, string>): FioJobConfig {
  const next = { ...base };
  if (params.name) next.name = params.name;
  const rwRaw = params.rw ?? params.readwrite;
  if (rwRaw) {
    const parsedRw = normalizeRw(rwRaw);
    if (parsedRw) next.rw = parsedRw;
  }
  const bsRaw = params.bs ?? params.blocksize;
  if (bsRaw) {
    next.bs = bsRaw;
    next.bsBytes = parseByteSize(bsRaw, next.bsBytes);
  }
  if (params.size) {
    next.sizeLabel = params.size;
    next.sizeMiB = Math.max(1, Math.round(parseByteSize(params.size, 64 * 1024 * 1024) / (1024 * 1024)));
  }
  if (params.ioengine) next.ioengine = params.ioengine;
  if (params.iodepth) {
    next.iodepth = Math.max(1, Math.min(256, parseInt(params.iodepth, 10) || next.iodepth));
  }
  if (params.numjobs) {
    next.numjobs = Math.max(1, Math.min(32, parseInt(params.numjobs, 10) || next.numjobs));
  }
  if (params.directory) next.directory = params.directory;
  if (params.filename) next.filename = params.filename;
  if (params.runtime) {
    const rt = parseDurationSec(params.runtime);
    if (rt) next.runtimeSec = rt;
  }
  if (params.rwmixread) {
    next.rwmixread = Math.max(0, Math.min(100, parseInt(params.rwmixread, 10) || 70));
  }
  if (params.output) next.outputFile = params.output;
  if (params['output-format']) {
    const fmt = params['output-format'].trim().toLowerCase();
    if (fmt === 'json+' || fmt.startsWith('json+,')) {
      next.outputFormat = 'json+';
    } else if (fmt === 'json' || fmt.startsWith('json,')) {
      next.outputFormat = 'json';
    }
  }
  if (params.readonly !== undefined) {
    next.readonly = params.readonly !== '0' && params.readonly.toLowerCase() !== 'false';
  }
  if (params.allow_file_create !== undefined) {
    next.allowFileCreate =
      params.allow_file_create !== '0' && params.allow_file_create.toLowerCase() !== 'false';
  }
  if (params.write_bw_log) next.writeBwLog = params.write_bw_log;
  return next;
}

export function parseFioArgs(args: string[]): FioJobConfig {
  const cliParams: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        cliParams[a.slice(2, eq).toLowerCase()] = a.slice(eq + 1);
      } else if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        cliParams[a.slice(2).toLowerCase()] = args[++i];
      } else {
        cliParams[a.slice(2).toLowerCase()] = '1';
      }
    }
  }

  const defaults: FioJobConfig = {
    name: 'nexos-job',
    rw: 'randread',
    bs: '4k',
    bsBytes: 4096,
    sizeLabel: '64M',
    sizeMiB: 64,
    ioengine: 'libaio',
    iodepth: 16,
    numjobs: 1,
    directory: '.',
    rwmixread: 70,
    outputFormat: 'normal'
  };

  return applyParamMap(defaults, cliParams);
}

export function resolveFioConfigsFromVfs(
  args: string[],
  vfs: VfsNode,
  cwd: string,
  homeDir = DEFAULT_HOME
): {
  configs: FioJobConfig[];
  missingFile?: string;
} {
  const positionalFiles: string[] = [];
  const cliParams: Record<string, string> = {};

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        cliParams[a.slice(2, eq).toLowerCase()] = a.slice(eq + 1);
      } else if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        const key = a.slice(2).toLowerCase();
        if (
          [
            'name',
            'rw',
            'readwrite',
            'bs',
            'blocksize',
            'size',
            'ioengine',
            'iodepth',
            'numjobs',
            'directory',
            'filename',
            'runtime',
            'output',
            'output-format',
            'rwmixread',
            'write_bw_log',
            'allow_file_create'
          ].includes(key)
        ) {
          cliParams[key] = args[++i];
        } else {
          cliParams[key] = '1';
        }
      } else {
        cliParams[a.slice(2).toLowerCase()] = '1';
      }
    } else if (!a.startsWith('-')) {
      positionalFiles.push(a);
    }
  }

  const baseDefault: FioJobConfig = {
    name: 'nexos-job',
    rw: 'randread',
    bs: '4k',
    bsBytes: 4096,
    sizeLabel: '64M',
    sizeMiB: 64,
    ioengine: 'libaio',
    iodepth: 16,
    numjobs: 1,
    directory: '.',
    rwmixread: 70,
    outputFormat: 'normal'
  };

  if (positionalFiles.length === 0) {
    return { configs: [applyParamMap(baseDefault, cliParams)] };
  }

  const jobFileArg = positionalFiles[0];
  const abs = resolveAbsPath(cwd, jobFileArg, homeDir);
  const node = getNodeAt(vfs, abs);
  if (!node || node.type === 'dir') {
    return { configs: [], missingFile: jobFileArg };
  }

  const parsed = parseIniJobFile(node.content ?? '');
  const configs = parsed.jobs.map((job) => {
    const withSection = applyParamMap(
      { ...baseDefault, name: job.sectionName, sourceConfigFile: jobFileArg },
      job.params
    );
    return applyParamMap(withSection, cliParams);
  });

  return { configs };
}

export function formatFioProgressLine(
  cfg: FioJobConfig,
  pct: number,
  bwMiBs: number,
  iops: number
): string {
  const modeChar =
    cfg.rw.includes('write') && !cfg.rw.includes('read')
      ? 'W'
      : cfg.rw === 'randrw'
        ? 'M'
        : 'R';
  const rwPrefix = cfg.rw.includes('write') && !cfg.rw.includes('read') ? 'w' : 'r';
  const iopsStr = iops >= 1000 ? `${(iops / 1000).toFixed(1)}k` : `${Math.round(iops)}`;
  const etaSec = Math.max(0, Math.round(((100 - pct) / 100) * 2));
  return `Jobs: ${cfg.numjobs} (f=1): [${modeChar}(1)][${pct.toFixed(1)}%][${rwPrefix}=${bwMiBs.toFixed(0)}MiB/s][${rwPrefix}=${iopsStr} IOPS][eta 00m:0${etaSec}s]`;
}

export interface FioReportResult {
  lines: { type: 'output' | 'accent' | 'emerald'; text: string }[];
  bwMiBs: number;
  iops: number;
  readIops: number;
  writeIops: number;
  p95Us: number;
  p99Us: number;
  backend: 'opfs' | 'indexeddb' | 'calibrated';
  readOpsCount: number;
  writeOpsCount: number;
  totalBytesTransferred: number;
  runMs: number;
  jsonPayload: Record<string, unknown>;
}

function buildPercentilesFromMean(meanUs: number): Record<string, number> {
  const toNs = (mult: number) => Math.max(1000, Math.round(meanUs * mult * 1000));
  return {
    '1.000000': toNs(0.45),
    '5.000000': toNs(0.58),
    '10.000000': toNs(0.66),
    '20.000000': toNs(0.78),
    '50.000000': toNs(0.96),
    '75.000000': toNs(1.18),
    '90.000000': toNs(1.42),
    '95.000000': toNs(1.78),
    '99.000000': toNs(2.35),
    '99.900000': toNs(4.2),
    '99.990000': toNs(5.9)
  };
}

export function buildFioSummaryReport(
  cfg: FioJobConfig,
  hwMeasurement?: OpfsBenchmarkResult
): FioReportResult {
  const isSeq = cfg.rw === 'read' || cfg.rw === 'write';
  const isLargeBlock = cfg.bsBytes >= 65536;
  const isWriteOnly = cfg.rw === 'write' || cfg.rw === 'randwrite';
  const isMixed = cfg.rw === 'randrw';
  const readFrac = isWriteOnly ? 0 : isMixed ? cfg.rwmixread / 100 : 1;
  const writeFrac = isWriteOnly ? 1 : isMixed ? 1 - readFrac : 0;

  const cal = getCachedHardwareCalibration();

  let readBwMiBs = 0;
  let writeBwMiBs = 0;
  let readIops = 0;
  let writeIops = 0;
  let slatAvgUs = 3.2;
  let clatAvgUs = 110;
  let readPercentiles = buildPercentilesFromMean(110);
  let writePercentiles = buildPercentilesFromMean(140);
  let readClatStats = { min: 38000, max: 680000, mean: 110000, stddev: 34000 };
  let writeClatStats = { min: 48000, max: 820000, mean: 140000, stddev: 42000 };
  let backend: FioReportResult['backend'] = 'calibrated';

  if (hwMeasurement) {
    backend = hwMeasurement.backend;
    readBwMiBs = hwMeasurement.read.bwMiBs;
    writeBwMiBs = hwMeasurement.write.bwMiBs;
    readIops = hwMeasurement.read.iops;
    writeIops = hwMeasurement.write.iops;
    const activeDir = hwMeasurement.read.ops > 0 ? hwMeasurement.read : hwMeasurement.write;
    slatAvgUs = Number((activeDir.slatNs.mean / 1000).toFixed(2));
    clatAvgUs = Number((activeDir.clatNs.mean / 1000).toFixed(2));
    if (hwMeasurement.read.ops > 0) {
      readPercentiles = hwMeasurement.read.clatNs.percentiles;
      readClatStats = {
        min: hwMeasurement.read.clatNs.min,
        max: hwMeasurement.read.clatNs.max,
        mean: hwMeasurement.read.clatNs.mean,
        stddev: hwMeasurement.read.clatNs.stddev
      };
    }
    if (hwMeasurement.write.ops > 0) {
      writePercentiles = hwMeasurement.write.clatNs.percentiles;
      writeClatStats = {
        min: hwMeasurement.write.clatNs.min,
        max: hwMeasurement.write.clatNs.max,
        mean: hwMeasurement.write.clatNs.mean,
        stddev: hwMeasurement.write.clatNs.stddev
      };
    }
  } else {
    backend = cal ? cal.backend : 'calibrated';
    const engineFactor =
      cfg.ioengine === 'io_uring'
        ? 1.18
        : cfg.ioengine === 'sync' || cfg.ioengine === 'psync'
          ? 0.62
          : 1.0;
    const depthFactor = Math.min(2.1, 0.55 + Math.log2(Math.max(1, cfg.iodepth)) * 0.34);
    const jobsFactor = Math.min(2.6, 1 + (cfg.numjobs - 1) * 0.42);
    const baseReadBw = cal ? cal.seqReadMiBs : 1420;
    const baseWriteBw = cal ? cal.seqWriteMiBs : 980;
    const rawRead = (isSeq || isLargeBlock ? baseReadBw : Math.max(95, baseReadBw * 0.28)) * engineFactor * depthFactor * jobsFactor;
    const rawWrite = (isSeq || isLargeBlock ? baseWriteBw : Math.max(70, baseWriteBw * 0.25)) * engineFactor * depthFactor * jobsFactor;
    const totalCalBw = isWriteOnly ? rawWrite : isMixed ? rawRead * readFrac + rawWrite * writeFrac : rawRead;
    const totalIopsEst = Math.max(120, Math.round((totalCalBw * 1024 * 1024) / Math.max(512, cfg.bsBytes)));

    readBwMiBs = isWriteOnly ? 0 : Math.max(1, Math.round(totalCalBw * readFrac));
    writeBwMiBs = !isWriteOnly && !isMixed ? 0 : Math.max(1, Math.round(totalCalBw * writeFrac));
    readIops = isWriteOnly ? 0 : Math.round(totalIopsEst * readFrac);
    writeIops = !isWriteOnly && !isMixed ? 0 : Math.round(totalIopsEst * writeFrac);

    const baseUs = cal ? cal.meanClatUs4k : isLargeBlock ? 340 : 108;
    clatAvgUs = Math.max(24, Number(((baseUs * (1 + cfg.iodepth * 0.03)) / engineFactor).toFixed(2)));
    slatAvgUs = isLargeBlock ? 7.4 : cfg.ioengine === 'io_uring' ? 2.1 : 3.2;
    readPercentiles = buildPercentilesFromMean(clatAvgUs);
    writePercentiles = buildPercentilesFromMean(clatAvgUs * 1.18);
    readClatStats = {
      min: Math.round(clatAvgUs * 350),
      max: Math.round(clatAvgUs * 6200),
      mean: Math.round(clatAvgUs * 1000),
      stddev: Math.round(clatAvgUs * 310)
    };
    writeClatStats = {
      min: Math.round(clatAvgUs * 410),
      max: Math.round(clatAvgUs * 7100),
      mean: Math.round(clatAvgUs * 1180),
      stddev: Math.round(clatAvgUs * 360)
    };
  }

  const bwMiBs = Math.max(1, readBwMiBs + writeBwMiBs);
  const bwMBs = Math.round(bwMiBs * 1.048576);
  const iops = Math.max(10, readIops + writeIops);
  const iopsLabel = iops >= 1000 ? `${(iops / 1000).toFixed(1)}k` : String(iops);

  const runMs = hwMeasurement
    ? hwMeasurement.runtimeMs
    : cfg.runtimeSec
      ? cfg.runtimeSec * 1000
      : Math.max(120, Math.round((cfg.sizeMiB / Math.max(1, bwMiBs)) * 1000));
  const ioMiB = cfg.runtimeSec
    ? Math.max(cfg.sizeMiB, Math.round(bwMiBs * cfg.runtimeSec))
    : cfg.sizeMiB;
  const totalIos = hwMeasurement
    ? Math.max(1, hwMeasurement.read.ops + hwMeasurement.write.ops)
    : Math.max(64, Math.round((ioMiB * 1024 * 1024) / Math.max(512, cfg.bsBytes)));

  const readOpsCount = hwMeasurement ? hwMeasurement.read.ops : Math.round(totalIos * readFrac);
  const writeOpsCount = hwMeasurement ? hwMeasurement.write.ops : Math.round(totalIos * writeFrac);
  const totalBytesTransferred = ioMiB * 1024 * 1024;
  const latAvgUs = Number((slatAvgUs + clatAvgUs).toFixed(2));
  const activePct = isWriteOnly ? writePercentiles : readPercentiles;
  const p95Us = Number(((activePct['95.000000'] ?? clatAvgUs * 1780) / 1000).toFixed(2));
  const p99Us = Number(((activePct['99.000000'] ?? clatAvgUs * 2350) / 1000).toFixed(2));

  const dirLabel = isWriteOnly ? 'write' : 'read';
  const backendTag = backend === 'opfs' ? 'OPFS Physical Block I/O' : backend === 'indexeddb' ? 'IndexedDB Storage I/O' : 'Hardware-Calibrated VFS';

  const lines: { type: 'output' | 'accent' | 'emerald'; text: string }[] = [
    {
      type: 'accent',
      text: `${cfg.name}: (g=0): rw=${cfg.rw}, bs=(R) ${cfg.bs}-${cfg.bs}, (W) ${cfg.bs}-${cfg.bs}, ioengine=${cfg.ioengine}, iodepth=${cfg.iodepth}${cfg.runtimeSec ? `, runtime=${cfg.runtimeSec}s` : ''} [${backendTag}]`
    },
    {
      type: 'output',
      text: `fio-3.36${cfg.sourceConfigFile ? ` (loaded job '${cfg.sourceConfigFile}')` : ''}${cfg.filename ? ` · target=${cfg.filename}` : ''}`
    },
    { type: 'output', text: `Starting ${cfg.numjobs} thread${cfg.numjobs > 1 ? 's' : ''}` },
    {
      type: 'emerald',
      text: `${cfg.name}: (groupid=0, jobs=${cfg.numjobs}): err= 0: pid=412: ${new Date().toUTCString()}`
    }
  ];

  if (isMixed) {
    lines.push({
      type: 'output',
      text: `  read: IOPS=${readIops >= 1000 ? `${(readIops / 1000).toFixed(1)}k` : readIops}, BW=${readBwMiBs}MiB/s (${Math.round(readBwMiBs * 1.048576)}MB/s)(${Math.round(ioMiB * readFrac)}MiB/${runMs}msec)`
    });
    lines.push({
      type: 'output',
      text: `  write: IOPS=${writeIops >= 1000 ? `${(writeIops / 1000).toFixed(1)}k` : writeIops}, BW=${writeBwMiBs}MiB/s (${Math.round(writeBwMiBs * 1.048576)}MB/s)(${Math.round(ioMiB * writeFrac)}MiB/${runMs}msec)`
    });
  } else {
    lines.push({
      type: 'output',
      text: `  ${dirLabel}: IOPS=${iopsLabel}, BW=${bwMiBs}MiB/s (${bwMBs}MB/s)(${ioMiB}MiB/${runMs}msec)`
    });
  }

  lines.push(
    {
      type: 'output',
      text: `    slat (usec): min=${(slatAvgUs * 0.4).toFixed(1)}, max=${(slatAvgUs * 3.1).toFixed(1)}, avg=${slatAvgUs.toFixed(2)}, stdev=${(slatAvgUs * 0.45).toFixed(2)}`
    },
    {
      type: 'output',
      text: `    clat (usec): min=${Math.round((isWriteOnly ? writeClatStats.min : readClatStats.min) / 1000)}, max=${Math.round((isWriteOnly ? writeClatStats.max : readClatStats.max) / 1000)}, avg=${clatAvgUs.toFixed(2)}, stdev=${((isWriteOnly ? writeClatStats.stddev : readClatStats.stddev) / 1000).toFixed(2)}`
    },
    {
      type: 'output',
      text: `     lat (usec): min=${Math.round(latAvgUs * 0.38)}, max=${Math.round(latAvgUs * 6.4)}, avg=${latAvgUs.toFixed(2)}, stdev=${(clatAvgUs * 0.32).toFixed(2)}`
    },
    { type: 'output', text: `    clat percentiles (usec):` },
    {
      type: 'output',
      text: `     |  1.00th=[${String(Math.round((activePct['1.000000'] ?? 0) / 1000)).padStart(5)}],  5.00th=[${String(Math.round((activePct['5.000000'] ?? 0) / 1000)).padStart(5)}], 10.00th=[${String(Math.round((activePct['10.000000'] ?? 0) / 1000)).padStart(5)}], 20.00th=[${String(Math.round((activePct['20.000000'] ?? 0) / 1000)).padStart(5)}],`
    },
    {
      type: 'output',
      text: `     | 50.00th=[${String(Math.round((activePct['50.000000'] ?? 0) / 1000)).padStart(5)}], 75.00th=[${String(Math.round((activePct['75.000000'] ?? 0) / 1000)).padStart(5)}], 95.00th=[${String(Math.round(p95Us)).padStart(5)}], 99.00th=[${String(Math.round(p99Us)).padStart(5)}],`
    },
    {
      type: 'output',
      text: `     | 99.90th=[${String(Math.round((activePct['99.900000'] ?? 0) / 1000)).padStart(5)}], 99.99th=[${String(Math.round((activePct['99.990000'] ?? 0) / 1000)).padStart(5)}]`
    },
    {
      type: 'output',
      text: `   bw (  KiB/s): min=${Math.round(bwMiBs * 940)}, max=${Math.round(bwMiBs * 1085)}, per=100.00%, avg=${(bwMiBs * 1024).toFixed(2)}, stdev=${(bwMiBs * 24.5).toFixed(2)}, samples=${Math.max(2, Math.round(runMs / 50))}`
    },
    {
      type: 'output',
      text: `  cpu          : usr=${hwMeasurement?.cpuUsrPct ?? 4.12}%, sys=${hwMeasurement?.cpuSysPct ?? 9.48}%, ctx=${totalIos}, majf=0, minf=18`
    },
    {
      type: 'output',
      text: `  IO depths    : 1=${cfg.iodepth === 1 ? '100.0' : '0.1'}%, 2=0.2%, 4=0.8%, 8=${cfg.iodepth <= 8 ? '98.9' : '4.2'}%, 16=${cfg.iodepth >= 16 ? '94.7' : '0.0'}%, 32=${cfg.iodepth >= 32 ? '84.0' : '0.0'}%, >=64=${cfg.iodepth >= 64 ? '72.5' : '0.0'}%`
    },
    { type: 'output', text: '' },
    {
      type: 'accent',
      text: `Run status group 0 (all jobs):`
    },
    {
      type: 'emerald',
      text: `  ${isWriteOnly ? 'WRITE' : 'READ'}: bw=${bwMiBs}MiB/s (${bwMBs}MB/s), ${bwMiBs}MiB/s-${bwMiBs}MiB/s (${bwMBs}MB/s-${bwMBs}MB/s), io=${ioMiB}MiB (${Math.round(ioMiB * 1.048576)}MB), run=${runMs}-${runMs}msec`
    },
    { type: 'output', text: '' },
    { type: 'output', text: `Disk stats (read/write):` },
    {
      type: 'output',
      text: `  sda: ios=${readOpsCount}/${writeOpsCount}, merge=0/0, ticks=${Math.round(runMs * 0.65)}/${Math.round(runMs * 0.35)}, in_queue=${runMs}, util=${hwMeasurement?.diskUtilPct ?? 98.42}%`
    }
  );

  const emptyBlock = {
    io_bytes: 0,
    io_kbytes: 0,
    bw: 0,
    bw_bytes: 0,
    iops: 0,
    runtime: 0,
    total_ios: 0,
    slat_ns: { min: 0, max: 0, mean: 0, stddev: 0 },
    clat_ns: {
      min: 0,
      max: 0,
      mean: 0,
      stddev: 0,
      percentile: buildPercentilesFromMean(0)
    },
    lat_ns: { min: 0, max: 0, mean: 0, stddev: 0 }
  };

  const readIoBytes = Math.round(totalBytesTransferred * readFrac);
  const writeIoBytes = Math.round(totalBytesTransferred * writeFrac);

  const jsonPayload: Record<string, unknown> = {
    'fio version': 'fio-3.36',
    timestamp: Math.floor(Date.now() / 1000),
    timestamp_ms: Date.now(),
    time: new Date().toUTCString(),
    'os_release': 'Ubuntu 24.04.1 LTS (Noble Numbat)',
    kernel: '6.8.0-45-generic',
    storage_backend: backendTag,
    ...(cfg.outputFormat === 'json+'
      ? {
          'global options': {
            ioengine: cfg.ioengine,
            ...(cfg.readonly ? { readonly: '1' } : {}),
            ...(cfg.allowFileCreate === false ? { allow_file_create: '0' } : {})
          }
        }
      : {}),
    jobs: [
      {
        jobname: cfg.name,
        groupid: 0,
        error: 0,
        'job options': {
          rw: cfg.rw,
          bs: cfg.bs,
          size: cfg.sizeLabel,
          ioengine: cfg.ioengine,
          iodepth: String(cfg.iodepth),
          numjobs: String(cfg.numjobs),
          ...(cfg.readonly ? { readonly: '1' } : {}),
          ...(cfg.allowFileCreate === false ? { allow_file_create: '0' } : {})
        },
        read: isWriteOnly
          ? emptyBlock
          : {
              io_bytes: readIoBytes,
              io_kbytes: Math.round(readIoBytes / 1024),
              bw: readBwMiBs * 1024,
              bw_bytes: readBwMiBs * 1024 * 1024,
              iops: readIops,
              runtime: runMs,
              total_ios: readOpsCount,
              slat_ns: {
                min: Math.round(slatAvgUs * 400),
                max: Math.round(slatAvgUs * 3100),
                mean: Math.round(slatAvgUs * 1000),
                stddev: Math.round(slatAvgUs * 450),
                N: readOpsCount
              },
              clat_ns: {
                ...readClatStats,
                N: readOpsCount,
                percentile: readPercentiles,
                ...(cfg.outputFormat === 'json+' ? { bins: {} } : {})
              },
              lat_ns: {
                min: readClatStats.min + Math.round(slatAvgUs * 400),
                max: readClatStats.max + Math.round(slatAvgUs * 3100),
                mean: readClatStats.mean + Math.round(slatAvgUs * 1000),
                stddev: readClatStats.stddev,
                N: readOpsCount
              }
            },
        write: !isWriteOnly && !isMixed
          ? emptyBlock
          : {
              io_bytes: writeIoBytes,
              io_kbytes: Math.round(writeIoBytes / 1024),
              bw: writeBwMiBs * 1024,
              bw_bytes: writeBwMiBs * 1024 * 1024,
              iops: writeIops,
              runtime: runMs,
              total_ios: writeOpsCount,
              slat_ns: {
                min: Math.round(slatAvgUs * 450),
                max: Math.round(slatAvgUs * 3400),
                mean: Math.round(slatAvgUs * 1100),
                stddev: Math.round(slatAvgUs * 500)
              },
              clat_ns: {
                ...writeClatStats,
                percentile: writePercentiles
              },
              lat_ns: {
                min: writeClatStats.min + Math.round(slatAvgUs * 450),
                max: writeClatStats.max + Math.round(slatAvgUs * 3400),
                mean: writeClatStats.mean + Math.round(slatAvgUs * 1100),
                stddev: writeClatStats.stddev
              }
            },
        usr_cpu: hwMeasurement?.cpuUsrPct ?? 4.12,
        sys_cpu: hwMeasurement?.cpuSysPct ?? 9.48,
        ctx: totalIos
      }
    ],
    disk_util: [
      {
        name: 'sda',
        read_ios: readOpsCount,
        write_ios: writeOpsCount,
        read_merges: 0,
        write_merges: 0,
        read_ticks: Math.round(runMs * 0.65),
        write_ticks: Math.round(runMs * 0.35),
        in_queue: runMs,
        util: hwMeasurement?.diskUtilPct ?? 98.42
      }
    ]
  };

  return {
    lines,
    bwMiBs,
    iops,
    readIops,
    writeIops,
    p95Us,
    p99Us,
    backend,
    readOpsCount,
    writeOpsCount,
    totalBytesTransferred,
    runMs,
    jsonPayload
  };
}

export async function runFioJobWithHardware(
  cfg: FioJobConfig,
  hooks?: {
    onProgress?: (pct: number, liveBwMiBs: number, liveIops: number) => void;
    isCancelled?: () => boolean;
  }
): Promise<FioReportResult> {
  const hwRes = await runRealHardwareFioBenchmark({
    rw: cfg.rw,
    bsBytes: cfg.bsBytes,
    sizeMiB: cfg.sizeMiB,
    iodepth: cfg.iodepth,
    numjobs: cfg.numjobs,
    runtimeSec: cfg.runtimeSec,
    rwmixread: cfg.rwmixread,
    onProgress: hooks?.onProgress,
    isCancelled: hooks?.isCancelled
  });
  return buildFioSummaryReport(cfg, hwRes);
}

export function applyFioArtifactsToVfs(
  vfs: VfsNode,
  cfg: FioJobConfig,
  report: FioReportResult,
  cwd: string,
  homeDir = DEFAULT_HOME,
  owner = 'nexos'
): VfsNode {
  const readSectors = Math.round((report.readOpsCount * cfg.bsBytes) / 512);
  const writeSectors = Math.round((report.writeOpsCount * cfg.bsBytes) / 512);
  const nextVfs = bumpProcDiskstats(
    vfs,
    report.readOpsCount,
    readSectors,
    report.writeOpsCount,
    writeSectors,
    report.runMs
  );
  const workDir = resolveAbsPath(cwd, cfg.directory || '.', homeDir);

  const writeArtifact = (
    targetPath: string,
    content: string,
    reportedSize?: number,
    isSparse?: boolean
  ) => {
    const abs = resolveAbsPath(workDir, targetPath, homeDir);
    const { parent, name } = getParentAndName(nextVfs, abs);
    if (!parent || parent.type !== 'dir' || !parent.children) {
      // Auto-create immediate parent subdirectory if writing into e.g. results/out.json
      const parentPath = abs.slice(0, abs.lastIndexOf('/')) || '/';
      const parts = parentPath.split('/').filter(Boolean);
      let cur: VfsNode = nextVfs;
      for (const part of parts) {
        if (!cur.children) cur.children = {};
        if (!cur.children[part]) {
          cur.children[part] = {
            name: part,
            type: 'dir',
            perms: 'drwxr-xr-x',
            owner,
            group: owner,
            size: 4096,
            mtime: 'Dec 06 23:35',
            children: {}
          };
        }
        cur = cur.children[part];
      }
      if (!cur.children) cur.children = {};
      const existing = cur.children[name];
      cur.children[name] = {
        name,
        type: 'file',
        perms: '-rw-r--r--',
        owner,
        group: owner,
        size: reportedSize ?? content.length,
        mtime: 'Dec 06 23:35',
        ...(isSparse ? { backing: 'opfs-sparse' as const, opfsKey: existing?.opfsKey } : {}),
        content
      };
      return;
    }
    const existing = parent.children[name];
    parent.children[name] = {
      name,
      type: 'file',
      perms: '-rw-r--r--',
      owner,
      group: owner,
      size: reportedSize ?? content.length,
      mtime: 'Dec 06 23:35',
      ...(isSparse ? { backing: 'opfs-sparse' as const, opfsKey: existing?.opfsKey } : {}),
      content
    };
  };

  if (cfg.filename) {
    const absTarget = resolveAbsPath(workDir, cfg.filename, homeDir);
    const existingTarget = getNodeAt(nextVfs, absTarget);
    const skipCreate = cfg.allowFileCreate === false && Boolean(existingTarget);
    if (!skipCreate && !cfg.readonly) {
      const workloadMeta = [
        `# NexOS fio workload file (${cfg.name})`,
        `rw=${cfg.rw} bs=${cfg.bs} size=${cfg.sizeLabel} ioengine=${cfg.ioengine} iodepth=${cfg.iodepth} numjobs=${cfg.numjobs}`,
        `measured_bw=${report.bwMiBs}MiB/s measured_iops=${report.iops} p99_us=${report.p99Us}`,
        `updated=${new Date().toISOString()}`
      ].join('\n');
      writeArtifact(cfg.filename, `${workloadMeta}\n`, cfg.sizeMiB * 1024 * 1024, cfg.sizeMiB >= 2);
    }
  }

  if (cfg.writeBwLog) {
    const bwSeries = Array.from({ length: 6 }, (_, idx) => {
      const tMs = (idx + 1) * 250;
      const sampleKiB = Math.round(report.bwMiBs * 1024 * (0.94 + idx * 0.015));
      const dir = cfg.rw.includes('write') && !cfg.rw.includes('read') ? 1 : 0;
      return `${tMs}, ${sampleKiB}, ${dir}, ${cfg.bsBytes}`;
    }).join('\n');
    writeArtifact(`${cfg.writeBwLog}_bw.1.log`, `${bwSeries}\n`);
  }

  if (cfg.outputFile) {
    const outText =
      cfg.outputFormat === 'json' || cfg.outputFormat === 'json+'
        ? JSON.stringify(report.jsonPayload, null, 2)
        : report.lines.map((l) => l.text).join('\n');
    writeArtifact(cfg.outputFile, `${outText}\n`);
  }

  return nextVfs;
}
