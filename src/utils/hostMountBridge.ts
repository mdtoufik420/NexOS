import {
  DEFAULT_HOME,
  LARGE_FILE_LOCALSTORAGE_LIMIT,
  VfsNode
} from '../types/osState';
import {
  cacheSparseSampleBytes,
  getSparseSampleBytes,
  hashPathToOpfsKey
} from './opfsDiskEngine';
import { cloneVfs, getNodeAt } from './posixShell';

export interface HostFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable?: () => Promise<{
    write: (data: string | ArrayBuffer | Uint8Array | Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

export interface HostDirectoryHandle {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<HostFileHandle | HostDirectoryHandle>;
  getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<HostDirectoryHandle>;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<HostFileHandle>;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface MountedVolumeMeta {
  id: string;
  folderName: string;
  mountPath: string;
  fileCount: number;
  totalBytes: number;
  hasWriteHandle: boolean;
  mountedAt: string;
}

export interface ModifiedOutputEntry {
  absPath: string;
  name: string;
  relPath: string;
  content: string;
  size: number;
  updatedAt: string;
}

const SKIPPED_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv']);

const TEXT_EXTENSIONS = new Set([
  'py', 'fio', 'ini', 'sh', 'bash', 'zsh', 'c', 'h', 'cpp', 'hpp', 'cc',
  'txt', 'csv', 'tsv', 'json', 'log', 'md', 'yml', 'yaml', 'toml', 'xml',
  'cfg', 'conf', 'env', 'mk', 'js', 'ts', 'tsx', 'jsx', 'html', 'css', 'sql', 'asm', 's'
]);

const MAX_TEXT_READ_BYTES = 1024 * 1024; // 1 MiB safe text cap for in-browser VFS

function getExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx + 1).toLowerCase() : '';
}

function formatMtimeNow(): string {
  const d = new Date();
  const month = d.toLocaleString('en-US', { month: 'short' });
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${month} ${day} ${hh}:${mm}`;
}

export function ensureVfsDirectory(root: VfsNode, absPath: string, owner = 'nexos'): VfsNode | null {
  const parts = absPath.split('/').filter(Boolean);
  let cur: VfsNode = root;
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
        mtime: formatMtimeNow(),
        children: {}
      };
    } else if (cur.children[part].type !== 'dir') {
      return null;
    }
    cur = cur.children[part];
  }
  return cur;
}

export async function readBrowserFileForVfs(file: File, owner = 'nexos'): Promise<VfsNode> {
  const ext = getExt(file.name);
  const mtime = formatMtimeNow();

  let content = '';
  const isKnownText = TEXT_EXTENSIONS.has(ext) || file.name === 'Makefile' || file.name === 'README';

  if (file.size <= MAX_TEXT_READ_BYTES) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let hasNull = false;
    const probeLen = Math.min(bytes.length, 4096);
    for (let i = 0; i < probeLen; i++) {
      if (bytes[i] === 0) {
        hasNull = true;
        break;
      }
    }

    if (!hasNull || isKnownText) {
      content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } else {
      content = `[Binary host file: ${file.name} (${file.size.toLocaleString()} bytes)]`;
    }
  } else if (isKnownText) {
    const headBlob = file.slice(0, MAX_TEXT_READ_BYTES);
    content = `${await headBlob.text()}\n... [truncated after 1 MiB; total size ${file.size.toLocaleString()} bytes]`;
  } else {
    content = `[Binary host file: ${file.name} (${file.size.toLocaleString()} bytes)]`;
  }

  const isLargeBinary = !isKnownText && file.size > LARGE_FILE_LOCALSTORAGE_LIMIT;
  let opfsKey: string | undefined;
  if (isLargeBinary) {
    opfsKey = hashPathToOpfsKey(`${file.name}_${file.size}`);
    try {
      const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      if (head.byteLength > 0) {
        cacheSparseSampleBytes(opfsKey, head);
      }
    } catch {
      // Ignore sample read edge cases
    }
  }

  const isExec = ext === 'sh' || ext === 'bash' || content.startsWith('#!');
  return {
    name: file.name,
    type: 'file',
    perms: isExec ? '-rwxr-xr-x' : '-rw-r--r--',
    owner,
    group: owner,
    size: file.size,
    mtime,
    ...(isLargeBinary ? { backing: 'opfs-sparse' as const, opfsKey } : {}),
    content
  };
}

function insertVfsFileAtRelPath(
  mountRootNode: VfsNode,
  relParts: string[],
  fileNode: VfsNode,
  owner = 'nexos'
) {
  let cur = mountRootNode;
  for (let i = 0; i < relParts.length - 1; i++) {
    const dirName = relParts[i];
    if (!cur.children) cur.children = {};
    if (!cur.children[dirName] || cur.children[dirName].type !== 'dir') {
      cur.children[dirName] = {
        name: dirName,
        type: 'dir',
        perms: 'drwxr-xr-x',
        owner,
        group: owner,
        size: 4096,
        mtime: formatMtimeNow(),
        children: {}
      };
    }
    cur = cur.children[dirName];
  }
  if (!cur.children) cur.children = {};
  const fileName = relParts[relParts.length - 1];
  cur.children[fileName] = { ...fileNode, name: fileName };
}

export async function mountFromDirectoryHandle(
  dirHandle: HostDirectoryHandle,
  vfs: VfsNode,
  baseHomeDir = DEFAULT_HOME,
  owner = 'nexos'
): Promise<{
  nextVfs: VfsNode;
  volumeMeta: MountedVolumeMeta;
  hasWriteHandle: boolean;
}> {
  let hasWriteHandle = false;
  try {
    if (dirHandle.queryPermission) {
      const q = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (q === 'granted') {
        hasWriteHandle = true;
      } else if (dirHandle.requestPermission) {
        const req = await dirHandle.requestPermission({ mode: 'readwrite' });
        hasWriteHandle = req === 'granted';
      }
    }
  } catch {
    hasWriteHandle = false;
  }

  const nextVfs = cloneVfs(vfs);
  const mountPath = `${baseHomeDir.replace(/\/$/, '')}/${dirHandle.name}`;
  const homeNode = ensureVfsDirectory(nextVfs, baseHomeDir, owner);
  if (!homeNode || !homeNode.children) {
    throw new Error(`Unable to access mount parent '${baseHomeDir}'`);
  }

  const mountRoot: VfsNode = {
    name: dirHandle.name,
    type: 'dir',
    perms: 'drwxr-xr-x',
    owner,
    group: owner,
    size: 4096,
    mtime: formatMtimeNow(),
    children: {}
  };

  let fileCount = 0;
  let totalBytes = 0;

  const walkHandle = async (handle: HostDirectoryHandle, prefixParts: string[]) => {
    for await (const entry of handle.values()) {
      if (entry.kind === 'directory') {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walkHandle(entry, [...prefixParts, entry.name]);
      } else {
        if (entry.name === '.DS_Store') continue;
        const file = await entry.getFile();
        const node = await readBrowserFileForVfs(file, owner);
        insertVfsFileAtRelPath(mountRoot, [...prefixParts, entry.name], node, owner);
        fileCount++;
        totalBytes += file.size;
      }
    }
  };

  await walkHandle(dirHandle, []);
  homeNode.children[dirHandle.name] = mountRoot;

  return {
    nextVfs,
    hasWriteHandle,
    volumeMeta: {
      id: `${mountPath}::${Date.now()}`,
      folderName: dirHandle.name,
      mountPath,
      fileCount,
      totalBytes,
      hasWriteHandle,
      mountedAt: new Date().toISOString()
    }
  };
}

export async function mountFromWebkitDirectoryFiles(
  files: File[],
  vfs: VfsNode,
  baseHomeDir = DEFAULT_HOME,
  owner = 'nexos'
): Promise<{ nextVfs: VfsNode; volumeMeta: MountedVolumeMeta } | null> {
  if (files.length === 0) return null;
  const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0].name;
  const rootFolderName = firstRel.split('/')[0] || `Mounted_${Date.now()}`;

  const nextVfs = cloneVfs(vfs);
  const homeNode = ensureVfsDirectory(nextVfs, baseHomeDir, owner);
  if (!homeNode || !homeNode.children) return null;

  const mountPath = `${baseHomeDir.replace(/\/$/, '')}/${rootFolderName}`;
  const mountRoot: VfsNode = {
    name: rootFolderName,
    type: 'dir',
    perms: 'drwxr-xr-x',
    owner,
    group: owner,
    size: 4096,
    mtime: formatMtimeNow(),
    children: {}
  };

  let fileCount = 0;
  let totalBytes = 0;

  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || `${rootFolderName}/${file.name}`;
    const parts = rel.split('/').filter(Boolean);
    if (parts.some((p) => SKIPPED_DIRS.has(p))) continue;
    if (file.name === '.DS_Store') continue;

    const innerParts = parts.length > 1 ? parts.slice(1) : [file.name];
    const node = await readBrowserFileForVfs(file, owner);
    insertVfsFileAtRelPath(mountRoot, innerParts, node, owner);
    fileCount++;
    totalBytes += file.size;
  }

  homeNode.children[rootFolderName] = mountRoot;

  return {
    nextVfs,
    volumeMeta: {
      id: `${mountPath}::${Date.now()}`,
      folderName: rootFolderName,
      mountPath,
      fileCount,
      totalBytes,
      hasWriteHandle: false,
      mountedAt: new Date().toISOString()
    }
  };
}

export async function importFilesIntoVfsDir(
  files: File[],
  targetDirAbs: string,
  vfs: VfsNode,
  owner = 'nexos'
): Promise<{ nextVfs: VfsNode; importedNames: string[]; totalBytes: number }> {
  const nextVfs = cloneVfs(vfs);
  const dirNode = ensureVfsDirectory(nextVfs, targetDirAbs, owner);
  if (!dirNode || !dirNode.children) {
    throw new Error(`Target path '${targetDirAbs}' is not a directory`);
  }

  const importedNames: string[] = [];
  let totalBytes = 0;

  for (const file of files) {
    if (file.name === '.DS_Store') continue;
    const node = await readBrowserFileForVfs(file, owner);
    dirNode.children[file.name] = node;
    importedNames.push(file.name);
    totalBytes += file.size;
  }

  return { nextVfs, importedNames, totalBytes };
}

interface WebkitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitFileSystemEntry[]) => void, err?: (e: unknown) => void) => void;
  };
}

function readAllDirectoryEntries(entry: WebkitFileSystemEntry): Promise<WebkitFileSystemEntry[]> {
  return new Promise((resolve) => {
    if (!entry.createReader) {
      resolve([]);
      return;
    }
    const reader = entry.createReader();
    const collected: WebkitFileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(collected);
          } else {
            collected.push(...batch);
            readBatch();
          }
        },
        () => resolve(collected)
      );
    };
    readBatch();
  });
}

function readEntryFile(entry: WebkitFileSystemEntry): Promise<File | null> {
  return new Promise((resolve) => {
    if (!entry.file) {
      resolve(null);
      return;
    }
    entry.file(
      (f) => resolve(f),
      () => resolve(null)
    );
  });
}

export async function processDroppedDataTransfer(
  dataTransfer: DataTransfer,
  cwd: string,
  vfs: VfsNode,
  baseHomeDir = DEFAULT_HOME,
  owner = 'nexos'
): Promise<{
  nextVfs: VfsNode;
  mountedVolumes: MountedVolumeMeta[];
  importedFiles: string[];
}> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitFileSystemEntry[] = [];
  for (const item of items) {
    const getter = (
      item as unknown as { webkitGetAsEntry?: () => WebkitFileSystemEntry | null }
    ).webkitGetAsEntry;
    const entry = getter ? getter.call(item) : null;
    if (entry) entries.push(entry);
  }

  let curVfs = cloneVfs(vfs);
  const mountedVolumes: MountedVolumeMeta[] = [];
  const importedFiles: string[] = [];

  if (entries.length > 0 && entries.some((e) => e.isDirectory)) {
    const looseFiles: File[] = [];

    for (const entry of entries) {
      if (entry.isDirectory) {
        const homeNode = ensureVfsDirectory(curVfs, baseHomeDir, owner);
        if (!homeNode || !homeNode.children) continue;
        const mountPath = `${baseHomeDir.replace(/\/$/, '')}/${entry.name}`;
        const mountRoot: VfsNode = {
          name: entry.name,
          type: 'dir',
          perms: 'drwxr-xr-x',
          owner,
          group: owner,
          size: 4096,
          mtime: formatMtimeNow(),
          children: {}
        };
        let fileCount = 0;
        let totalBytes = 0;

        const walk = async (dirEntry: WebkitFileSystemEntry, prefixParts: string[]) => {
          const children = await readAllDirectoryEntries(dirEntry);
          for (const child of children) {
            if (child.isDirectory) {
              if (SKIPPED_DIRS.has(child.name)) continue;
              await walk(child, [...prefixParts, child.name]);
            } else if (child.isFile) {
              if (child.name === '.DS_Store') continue;
              const f = await readEntryFile(child);
              if (!f) continue;
              const node = await readBrowserFileForVfs(f, owner);
              insertVfsFileAtRelPath(mountRoot, [...prefixParts, child.name], node, owner);
              fileCount++;
              totalBytes += f.size;
            }
          }
        };

        await walk(entry, []);
        homeNode.children[entry.name] = mountRoot;
        mountedVolumes.push({
          id: `${mountPath}::${Date.now()}`,
          folderName: entry.name,
          mountPath,
          fileCount,
          totalBytes,
          hasWriteHandle: false,
          mountedAt: new Date().toISOString()
        });
      } else if (entry.isFile) {
        const f = await readEntryFile(entry);
        if (f) looseFiles.push(f);
      }
    }

    if (looseFiles.length > 0) {
      const imp = await importFilesIntoVfsDir(looseFiles, cwd, curVfs, owner);
      curVfs = imp.nextVfs;
      importedFiles.push(...imp.importedNames);
    }

    return { nextVfs: curVfs, mountedVolumes, importedFiles };
  }

  const droppedFiles = Array.from(dataTransfer.files ?? []);
  if (droppedFiles.length > 0) {
    const imp = await importFilesIntoVfsDir(droppedFiles, cwd, curVfs, owner);
    curVfs = imp.nextVfs;
    importedFiles.push(...imp.importedNames);
  }

  return { nextVfs: curVfs, mountedVolumes, importedFiles };
}

export async function writeFileToDirectoryHandle(
  rootHandle: HostDirectoryHandle,
  relativeParts: string[],
  content: string
): Promise<boolean> {
  if (relativeParts.length === 0) return false;
  try {
    let dir = rootHandle;
    for (let i = 0; i < relativeParts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(relativeParts[i], { create: true });
    }
    const fileHandle = await dir.getFileHandle(relativeParts[relativeParts.length - 1], {
      create: true
    });
    if (!fileHandle.createWritable) return false;
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

export async function streamBinaryFileToDirectoryHandle(
  rootHandle: HostDirectoryHandle,
  relativeParts: string[],
  totalBytes: number,
  opfsKey?: string,
  onProgress?: (writtenBytes: number, totalBytes: number) => void
): Promise<boolean> {
  if (relativeParts.length === 0 || totalBytes < 0) return false;
  try {
    let dir = rootHandle;
    for (let i = 0; i < relativeParts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(relativeParts[i], { create: true });
    }
    const fileHandle = await dir.getFileHandle(relativeParts[relativeParts.length - 1], {
      create: true
    });
    if (!fileHandle.createWritable) return false;
    const writable = await fileHandle.createWritable();

    const CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB streaming chunks
    const firstChunkLen = Math.min(CHUNK_BYTES, Math.max(1, totalBytes));
    const chunkBuf = new Uint8Array(firstChunkLen);
    const seedSample = await getSparseSampleBytes(opfsKey);
    if (seedSample && seedSample.byteLength > 0) {
      for (let pos = 0; pos < chunkBuf.byteLength; pos += seedSample.byteLength) {
        const sliceLen = Math.min(seedSample.byteLength, chunkBuf.byteLength - pos);
        chunkBuf.set(seedSample.subarray(0, sliceLen), pos);
      }
    }

    let written = 0;
    try {
      while (written < totalBytes) {
        const remaining = totalBytes - written;
        const toWrite = Math.min(chunkBuf.byteLength, remaining);
        const slicePayload = chunkBuf.buffer.slice(0, toWrite) as ArrayBuffer;
        await writable.write(slicePayload);
        written += toWrite;
        onProgress?.(written, totalBytes);
        // Yield to event loop between chunks so UI and Python execution stay completely unblocked
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
      await writable.close();
      return true;
    } catch (err) {
      try {
        await writable.close();
      } catch {
        // Ignore close error on abort
      }
      throw err;
    }
  } catch {
    return false;
  }
}

export function collectVfsFileMap(
  vfs: VfsNode,
  roots: string[] = [DEFAULT_HOME, '/tmp']
): Map<
  string,
  {
    name: string;
    content: string;
    size: number;
    mtime: string;
    backing?: 'opfs-sparse';
    opfsKey?: string;
  }
> {
  const map = new Map<
    string,
    {
      name: string;
      content: string;
      size: number;
      mtime: string;
      backing?: 'opfs-sparse';
      opfsKey?: string;
    }
  >();

  const walk = (node: VfsNode, curPath: string) => {
    if (node.type === 'file') {
      map.set(curPath, {
        name: node.name,
        content: node.content ?? '',
        size: node.size,
        mtime: node.mtime,
        backing: node.backing,
        opfsKey: node.opfsKey
      });
      return;
    }
    if (node.children) {
      for (const child of Object.values(node.children)) {
        const nextPath = curPath === '/' ? `/${child.name}` : `${curPath}/${child.name}`;
        walk(child, nextPath);
      }
    }
  };

  for (const r of roots) {
    const node = getNodeAt(vfs, r);
    if (node) walk(node, r);
  }
  return map;
}

export function diffModifiedOutputs(
  before: Map<string, { name: string; content: string; size: number; backing?: 'opfs-sparse' }>,
  after: Map<string, { name: string; content: string; size: number; backing?: 'opfs-sparse' }>,
  homeDir = DEFAULT_HOME
): ModifiedOutputEntry[] {
  const modified: ModifiedOutputEntry[] = [];
  const now = new Date().toISOString();
  for (const [absPath, info] of after.entries()) {
    if (info.backing === 'opfs-sparse') continue;
    const prev = before.get(absPath);
    if (!prev || prev.content !== info.content || prev.size !== info.size) {
      const relPath = absPath.startsWith(`${homeDir}/`)
        ? absPath.slice(homeDir.length + 1)
        : absPath.replace(/^\/+/, '');
      modified.push({
        absPath,
        name: info.name,
        relPath,
        content: info.content,
        size: info.size,
        updatedAt: now
      });
    }
  }
  return modified;
}

// Standard CRC-32 table for PKZIP creation (zero external dependencies)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipBlob(entries: { path: string; content: string }[]): Blob {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path.replace(/^\/+/, ''));
    const dataBytes = encoder.encode(entry.content);
    const checksum = crc32(dataBytes);

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true); // Signature
    lfhView.setUint16(4, 20, true); // Version needed
    lfhView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lfhView.setUint16(8, 0, true); // Store (no compression)
    lfhView.setUint16(10, 0, true); // Mod time
    lfhView.setUint16(12, 0x5421, true); // Mod date
    lfhView.setUint32(14, checksum, true); // CRC-32
    lfhView.setUint32(18, dataBytes.length, true); // Compressed size
    lfhView.setUint32(22, dataBytes.length, true); // Uncompressed size
    lfhView.setUint16(26, nameBytes.length, true); // Name len
    lfhView.setUint16(28, 0, true); // Extra len
    lfh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true);
    cdhView.setUint16(4, 20, true);
    cdhView.setUint16(6, 20, true);
    cdhView.setUint16(8, 0x0800, true);
    cdhView.setUint16(10, 0, true);
    cdhView.setUint16(12, 0, true);
    cdhView.setUint16(14, 0x5421, true);
    cdhView.setUint32(16, checksum, true);
    cdhView.setUint32(20, dataBytes.length, true);
    cdhView.setUint32(24, dataBytes.length, true);
    cdhView.setUint16(28, nameBytes.length, true);
    cdhView.setUint16(30, 0, true);
    cdhView.setUint16(32, 0, true);
    cdhView.setUint16(34, 0, true);
    cdhView.setUint16(36, 0, true);
    cdhView.setUint32(38, 0, true);
    cdhView.setUint32(42, offset, true); // Relative offset
    cdh.set(nameBytes, 46);

    localChunks.push(lfh, dataBytes);
    centralChunks.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  let centralSize = 0;
  for (const c of centralChunks) centralSize += c.length;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [...localChunks, ...centralChunks, eocd].map(
    (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
  );
  return new Blob(blobParts, { type: 'application/zip' });
}

export function triggerBrowserDownload(data: Blob | string, filename: string) {
  const blob =
    typeof data === 'string'
      ? new Blob([data], { type: 'text/plain;charset=utf-8' })
      : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
