import {
  BASE_INSTALLED_PACKAGES,
  DEFAULT_HOME,
  INITIAL_ENV,
  INITIAL_PROCESSES,
  InstalledPackageState,
  ProcessRow,
  VfsNode
} from '../types/osState';
import {
  applyFioArtifactsToVfs,
  buildFioSummaryReport,
  resolveFioConfigsFromVfs
} from './fioSimulator';
import {
  ensureHardwareCalibration,
  writeLargeSparseFileToOpfs
} from './opfsDiskEngine';
import {
  cloneVfs,
  executeTier1Command,
  getNodeAt,
  getParentAndName,
  resolveAbsPath,
  splitPipelineAndRedirect,
  tokenizeArgs
} from './posixShell';

export const PYODIDE_SCRIPT_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js';
export const PYODIDE_MJS_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.mjs';
export const PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.2/full/';

const DEFAULT_UBUNTU_OS_RELEASE = [
  'PRETTY_NAME="Ubuntu 24.04.1 LTS (NexOS VirtualBox Guest)"',
  'NAME="Ubuntu"',
  'VERSION_ID="24.04"',
  'VERSION="24.04.1 LTS (Noble Numbat)"',
  'VERSION_CODENAME=noble',
  'ID=ubuntu',
  'ID_LIKE=debian',
  'HOME_URL="https://nexos.dev/"',
  'SUPPORT_URL="https://nexos.dev/docs"',
  'UBUNTU_CODENAME=noble'
].join('\n') + '\n';

const DEFAULT_PROC_VERSION =
  'Linux version 6.8.0-45-generic (buildd@lcy02-amd64-044) (x86_64-linux-gnu-gcc-13 (Ubuntu 13.2.0-23ubuntu4) 13.2.0, GNU ld (GNU Binutils for Ubuntu) 2.42) #45-Ubuntu SMP PREEMPT_DYNAMIC Thu Aug 29 14:18:22 UTC 2026\n';

export const PYTHON_LINUX_BOOTSTRAP = `
import sys, os, io, time, builtins, collections, platform, subprocess, shlex, shutil

sys.platform = 'linux'
os.name = 'posix'
platform.system = lambda: 'Linux'
platform.release = lambda: '6.8.0-45-generic'
platform.version = lambda: '#45-Ubuntu SMP PREEMPT_DYNAMIC'
platform.machine = lambda: 'x86_64'
platform.processor = lambda: 'x86_64'
platform.node = lambda: 'nexos-vbox'
platform.platform = lambda *args, **kwargs: 'Linux-6.8.0-45-generic-x86_64-with-glibc2.39'

try:
    _nexos_uname = platform.uname_result(
        system='Linux',
        node='nexos-vbox',
        release='6.8.0-45-generic',
        version='#45-Ubuntu SMP PREEMPT_DYNAMIC',
        machine='x86_64',
    )
    platform.uname = lambda: _nexos_uname
except Exception:
    pass

try:
    _nexos_os_uname = os.uname_result(('Linux', 'nexos-vbox', '6.8.0-45-generic', '#45-Ubuntu SMP PREEMPT_DYNAMIC', 'x86_64'))
    os.uname = lambda: _nexos_os_uname
except Exception:
    pass

# VirtualBox 48 GiB /dev/sda1 disk capacity (12 GiB used, 36 GiB free)
_NexosDiskUsage = getattr(shutil, '_ntuple_diskusage', collections.namedtuple('usage', 'total used free'))
def _nexos_disk_usage(path='.'):
    return _NexosDiskUsage(51539607552, 12884901888, 38654705664)
shutil.disk_usage = _nexos_disk_usage

_NEXOS_STATVFS_TUPLE = (4096, 4096, 12582912, 9437184, 9437184, 3145728, 2890000, 2890000, 0, 255)
def _nexos_statvfs(path='.'):
    return os.statvfs_result(_NEXOS_STATVFS_TUPLE)
os.statvfs = _nexos_statvfs

# Sync pre-existing sparse/OPFS large-file metadata from NexFS VFS
_NEXOS_SPARSE_FILES = globals().setdefault('_NEXOS_SPARSE_FILES', {})
_NEXOS_FD_PATHS = globals().setdefault('_NEXOS_FD_PATHS', {})
_NEXOS_RAW_FDS = globals().setdefault('_NEXOS_RAW_FDS', {})
_NEXOS_SPARSE_THRESHOLD = 4 * 1024 * 1024  # 4 MiB threshold matching localStorage exclusion limit
_NEXOS_VIRTUAL_SLEEP_OFFSET = globals().setdefault('_NEXOS_VIRTUAL_SLEEP_OFFSET', 0.0)

try:
    _init_sparse_raw = globals().get('_nexos_initial_sparse', {})
    _init_sparse = _init_sparse_raw.to_py() if hasattr(_init_sparse_raw, 'to_py') else dict(_init_sparse_raw)
    _NEXOS_SPARSE_FILES.clear()
    for _sp_path, _sp_size in _init_sparse.items():
        _NEXOS_SPARSE_FILES[str(_sp_path)] = {'size': int(_sp_size), 'sample': b''}
except Exception:
    pass

def _nexos_export_sparse():
    out = []
    for _p, _meta in list(_NEXOS_SPARSE_FILES.items()):
        _sample = _meta.get('sample', b'')
        out.append([str(_p), int(_meta.get('size', 0)), list(_sample[:65536])])
    return out

class _NexosLiveLineStream:
    def __init__(self, emit_cb, sink_list):
        self._emit = emit_cb
        self._sink = sink_list
        self._buf = ''
        self.encoding = 'utf-8'
        self.errors = 'replace'

    def writable(self):
        return True

    def isatty(self):
        return False

    def write(self, s):
        if not isinstance(s, str):
            s = str(s)
        if not s:
            return 0
        self._buf += s
        while '\\n' in self._buf:
            line, self._buf = self._buf.split('\\n', 1)
            if line.endswith('\\r'):
                line = line[:-1]
            self._sink.append(line)
            if self._emit is not None:
                try:
                    self._emit(line)
                except Exception:
                    pass
        return len(s)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def flush(self):
        pass

    def finish(self):
        if self._buf:
            tail = self._buf[:-1] if self._buf.endswith('\\r') else self._buf
            self._buf = ''
            self._sink.append(tail)
            if self._emit is not None:
                try:
                    self._emit(tail)
                except Exception:
                    pass

_NEXOS_VIRTUAL_BINS = {
    'fio': '/usr/bin/fio',
    'lsblk': '/usr/bin/lsblk',
    'lscpu': '/usr/bin/lscpu',
    'fdisk': '/usr/bin/fdisk',
    'findmnt': '/usr/bin/findmnt',
    'lsmem': '/usr/bin/lsmem',
    'dmesg': '/usr/bin/dmesg',
    'uname': '/usr/bin/uname',
    'free': '/usr/bin/free',
    'df': '/usr/bin/df',
    'uptime': '/usr/bin/uptime',
}

if not globals().get('_nexos_bootstrap_installed'):
    globals()['_nexos_bootstrap_installed'] = True
    _orig_which = shutil.which
    _orig_sub_run = subprocess.run
    _orig_sub_check_output = subprocess.check_output
    _orig_sub_check_call = subprocess.check_call
    _orig_sub_popen = subprocess.Popen
    _orig_os_system = os.system
    _orig_open = builtins.open
    _orig_io_open = io.open
    _orig_stat = os.stat
    _orig_lstat = os.lstat
    _orig_fstat = os.fstat
    _orig_os_open = os.open
    _orig_os_write = os.write
    _orig_os_read = os.read
    _orig_os_lseek = os.lseek
    _orig_os_close = os.close
    _orig_os_fsync = getattr(os, 'fsync', None)
    _orig_os_fdatasync = getattr(os, 'fdatasync', None)
    _orig_truncate = getattr(os, 'truncate', None)
    _orig_ftruncate = getattr(os, 'ftruncate', None)
    _orig_unlink = os.unlink
    _orig_remove = os.remove
    _orig_rename = os.rename
    _orig_time_time = time.time
    _orig_time_monotonic = time.monotonic
    _orig_time_perf_counter = time.perf_counter
    _orig_time_sleep = time.sleep

    def _nexos_sleep(secs):
        global _NEXOS_VIRTUAL_SLEEP_OFFSET
        dur = float(secs)
        if dur <= 0:
            return
        host_sleep_fn = globals().get('_nexos_host_sleep_ms')
        if callable(host_sleep_fn):
            actual_ms = float(host_sleep_fn(dur * 1000.0))
            _NEXOS_VIRTUAL_SLEEP_OFFSET += max(0.0, dur - (actual_ms / 1000.0))
        else:
            _NEXOS_VIRTUAL_SLEEP_OFFSET += dur

    def _nexos_time():
        return _orig_time_time() + _NEXOS_VIRTUAL_SLEEP_OFFSET

    def _nexos_monotonic():
        return _orig_time_monotonic() + _NEXOS_VIRTUAL_SLEEP_OFFSET

    def _nexos_perf_counter():
        return _orig_time_perf_counter() + _NEXOS_VIRTUAL_SLEEP_OFFSET

    time.sleep = _nexos_sleep
    time.time = _nexos_time
    time.monotonic = _nexos_monotonic
    time.perf_counter = _nexos_perf_counter

    def _nexos_resolve_path(path_arg):
        if isinstance(path_arg, int):
            return _NEXOS_FD_PATHS.get(path_arg)
        try:
            raw = os.fspath(path_arg)
            if isinstance(raw, bytes):
                raw = raw.decode('utf-8', 'replace')
            return os.path.abspath(raw)
        except Exception:
            return None

    def _nexos_wrap_stat_result(st, logical_size):
        return os.stat_result((
            st.st_mode,
            st.st_ino,
            st.st_dev,
            st.st_nlink,
            st.st_uid,
            st.st_gid,
            int(logical_size),
            st.st_atime,
            st.st_mtime,
            st.st_ctime,
        ))

    def _nexos_stat(path, *args, **kwargs):
        st = _orig_stat(path, *args, **kwargs)
        abs_p = _nexos_resolve_path(path)
        if abs_p and abs_p in _NEXOS_SPARSE_FILES:
            return _nexos_wrap_stat_result(st, _NEXOS_SPARSE_FILES[abs_p]['size'])
        return st

    def _nexos_lstat(path, *args, **kwargs):
        st = _orig_lstat(path, *args, **kwargs)
        abs_p = _nexos_resolve_path(path)
        if abs_p and abs_p in _NEXOS_SPARSE_FILES:
            return _nexos_wrap_stat_result(st, _NEXOS_SPARSE_FILES[abs_p]['size'])
        return st

    def _nexos_fstat(fd):
        st = _orig_fstat(fd)
        abs_p = _NEXOS_FD_PATHS.get(fd)
        if abs_p and abs_p in _NEXOS_SPARSE_FILES:
            return _nexos_wrap_stat_result(st, _NEXOS_SPARSE_FILES[abs_p]['size'])
        return st

    def _nexos_getsize(filename):
        return _nexos_stat(filename).st_size

    def _nexos_os_truncate(path, length):
        abs_p = _nexos_resolve_path(path)
        target_len = int(length)
        if abs_p and not abs_p.startswith(('/lib/', '/usr/', '/proc/', '/sys/', '/etc/', '/dev/')):
            if target_len > _NEXOS_SPARSE_THRESHOLD:
                if not os.path.exists(abs_p):
                    with _orig_open(abs_p, 'wb') as _tmp_f:
                        _tmp_f.write(b'\\x00' * 4096)
                elif _orig_truncate is not None:
                    try:
                        cur_sz = _orig_stat(abs_p).st_size
                        if cur_sz > 4096:
                            _orig_truncate(abs_p, 4096)
                    except Exception:
                        pass
                prev_sample = _NEXOS_SPARSE_FILES.get(abs_p, {}).get('sample', b'')
                _NEXOS_SPARSE_FILES[abs_p] = {'size': target_len, 'sample': prev_sample}
                return
            elif abs_p in _NEXOS_SPARSE_FILES:
                _NEXOS_SPARSE_FILES.pop(abs_p, None)
        if _orig_truncate is not None:
            _orig_truncate(path, target_len)

    def _nexos_os_ftruncate(fd, length):
        abs_p = _NEXOS_FD_PATHS.get(fd)
        target_len = int(length)
        if abs_p and target_len > _NEXOS_SPARSE_THRESHOLD:
            prev_sample = _NEXOS_SPARSE_FILES.get(abs_p, {}).get('sample', b'')
            _NEXOS_SPARSE_FILES[abs_p] = {'size': target_len, 'sample': prev_sample}
            if fd in _NEXOS_RAW_FDS:
                _NEXOS_RAW_FDS[fd]['sparse'] = True
                _NEXOS_RAW_FDS[fd]['size'] = target_len
            if _orig_ftruncate is not None:
                try:
                    _orig_ftruncate(fd, min(target_len, 4096))
                except Exception:
                    pass
            return
        if abs_p and abs_p in _NEXOS_SPARSE_FILES and target_len <= _NEXOS_SPARSE_THRESHOLD:
            _NEXOS_SPARSE_FILES.pop(abs_p, None)
            if fd in _NEXOS_RAW_FDS:
                _NEXOS_RAW_FDS[fd]['sparse'] = False
                _NEXOS_RAW_FDS[fd]['size'] = target_len
        if _orig_ftruncate is not None:
            _orig_ftruncate(fd, target_len)

    def _nexos_os_fsync(fd):
        if _orig_os_fsync is not None:
            try:
                _orig_os_fsync(fd)
            except OSError:
                pass

    def _nexos_os_fdatasync(fd):
        if _orig_os_fdatasync is not None:
            try:
                _orig_os_fdatasync(fd)
            except OSError:
                pass

    def _nexos_os_open(path, flags, mode=0o777, *args, **kwargs):
        fd = _orig_os_open(path, flags, mode, *args, **kwargs)
        abs_p = _nexos_resolve_path(path)
        if abs_p and not abs_p.startswith(('/lib/', '/usr/', '/proc/', '/sys/', '/etc/', '/dev/')):
            if flags & getattr(os, 'O_TRUNC', 0):
                _NEXOS_SPARSE_FILES.pop(abs_p, None)
            sp = _NEXOS_SPARSE_FILES.get(abs_p)
            try:
                cur_size = int(sp['size']) if sp else int(_orig_fstat(fd).st_size)
            except Exception:
                cur_size = 0
            _NEXOS_FD_PATHS[fd] = abs_p
            _NEXOS_RAW_FDS[fd] = {
                'path': abs_p,
                'pos': cur_size if (flags & getattr(os, 'O_APPEND', 0)) else 0,
                'size': cur_size,
                'append': bool(flags & getattr(os, 'O_APPEND', 0)),
                'sparse': sp is not None,
            }
        return fd

    def _nexos_os_write(fd, data):
        state = _NEXOS_RAW_FDS.get(fd)
        if state is None:
            return _orig_os_write(fd, data)
        abs_p = state['path']
        chunk_len = data.nbytes if isinstance(data, memoryview) else len(data)
        if state['append']:
            state['pos'] = state['size']
        end_pos = state['pos'] + chunk_len
        if state['sparse'] or end_pos > _NEXOS_SPARSE_THRESHOLD:
            if not state['sparse']:
                state['sparse'] = True
                head_sample = b''
                try:
                    with _orig_open(abs_p, 'rb') as _rf:
                        head_sample = _rf.read(65536)
                    if _orig_ftruncate is not None:
                        _orig_ftruncate(fd, min(len(head_sample), 4096))
                except Exception:
                    pass
                sample_hint = bytes(data[:65536]) if isinstance(data, (bytes, bytearray, memoryview)) else b''
                _NEXOS_SPARSE_FILES[abs_p] = {
                    'size': max(state['size'], end_pos),
                    'sample': (head_sample or sample_hint)[:65536],
                }
            else:
                entry = _NEXOS_SPARSE_FILES.get(abs_p)
                if entry is None:
                    _NEXOS_SPARSE_FILES[abs_p] = {
                        'size': max(state['size'], end_pos),
                        'sample': bytes(data[:65536]) if isinstance(data, (bytes, bytearray, memoryview)) else b'',
                    }
                else:
                    entry['size'] = max(int(entry.get('size', 0)), end_pos)
            state['size'] = max(state['size'], end_pos)
            state['pos'] = end_pos
            return chunk_len
        written = _orig_os_write(fd, data)
        state['pos'] += written
        state['size'] = max(state['size'], state['pos'])
        return written

    def _nexos_os_lseek(fd, pos, how):
        state = _NEXOS_RAW_FDS.get(fd)
        if state is None or not state['sparse']:
            res = _orig_os_lseek(fd, pos, how)
            if state is not None:
                state['pos'] = res
            return res
        if how == os.SEEK_SET:
            target = int(pos)
        elif how == os.SEEK_CUR:
            target = state['pos'] + int(pos)
        elif how == os.SEEK_END:
            target = state['size'] + int(pos)
        else:
            target = int(pos)
        if target < 0:
            raise OSError(22, 'Invalid argument')
        state['pos'] = target
        return target

    def _nexos_os_read(fd, n):
        state = _NEXOS_RAW_FDS.get(fd)
        if state is None or not state['sparse']:
            res = _orig_os_read(fd, n)
            if state is not None:
                state['pos'] += len(res)
            return res
        remaining = max(0, state['size'] - state['pos'])
        to_read = min(remaining, max(0, int(n)))
        if to_read == 0:
            return b''
        sample = _NEXOS_SPARSE_FILES.get(state['path'], {}).get('sample', b'')
        buf = bytearray()
        if state['pos'] < len(sample):
            buf.extend(sample[state['pos']:state['pos'] + to_read])
        pad = to_read - len(buf)
        if pad > 0:
            buf.extend(b'\\x00' * pad)
        state['pos'] += to_read
        return bytes(buf)

    def _nexos_os_close(fd):
        _NEXOS_RAW_FDS.pop(fd, None)
        _NEXOS_FD_PATHS.pop(fd, None)
        return _orig_os_close(fd)

    def _nexos_unlink(path, *args, **kwargs):
        abs_p = _nexos_resolve_path(path)
        if abs_p:
            _NEXOS_SPARSE_FILES.pop(abs_p, None)
        return _orig_unlink(path, *args, **kwargs)

    def _nexos_remove(path, *args, **kwargs):
        abs_p = _nexos_resolve_path(path)
        if abs_p:
            _NEXOS_SPARSE_FILES.pop(abs_p, None)
        return _orig_remove(path, *args, **kwargs)

    def _nexos_rename(src, dst, *args, **kwargs):
        src_abs = _nexos_resolve_path(src)
        dst_abs = _nexos_resolve_path(dst)
        res = _orig_rename(src, dst, *args, **kwargs)
        if src_abs and src_abs in _NEXOS_SPARSE_FILES and dst_abs:
            _NEXOS_SPARSE_FILES[dst_abs] = _NEXOS_SPARSE_FILES.pop(src_abs)
        return res

    class _NexosSparseFileWrapper:
        def __init__(self, real_f, abs_path, mode, initial_sparse=None):
            self._real = real_f
            self._abs_path = abs_path
            self._mode = mode
            self._binary = 'b' in mode
            self._is_append = 'a' in mode
            self._is_sparse = initial_sparse is not None
            self._logical_size = int(initial_sparse['size']) if initial_sparse else int(_orig_stat(abs_path).st_size if os.path.exists(abs_path) else 0)
            self._pos = self._logical_size if self._is_append else 0
            try:
                self._fd = self._real.fileno()
                _NEXOS_FD_PATHS[self._fd] = abs_path
            except Exception:
                self._fd = None

        def _to_sample_bytes(self, data):
            if isinstance(data, bytes):
                return data[:65536]
            if isinstance(data, (bytearray, memoryview)):
                return bytes(data[:65536])
            if isinstance(data, str):
                return data.encode('utf-8', 'replace')[:65536]
            return b''

        def _promote_to_sparse(self, sample_hint=b''):
            if not self._is_sparse:
                self._is_sparse = True
                head_sample = b''
                try:
                    self._real.flush()
                    if os.path.exists(self._abs_path):
                        with _orig_open(self._abs_path, 'rb') as _rf:
                            head_sample = _rf.read(65536)
                    keep_len = min(len(head_sample), 4096)
                    if self._fd is not None and _orig_ftruncate is not None:
                        _orig_ftruncate(self._fd, keep_len)
                    elif _orig_truncate is not None:
                        _orig_truncate(self._abs_path, keep_len)
                except Exception:
                    pass
                existing_sample = head_sample or sample_hint
                _NEXOS_SPARSE_FILES[self._abs_path] = {
                    'size': int(self._logical_size),
                    'sample': existing_sample[:65536],
                }
            else:
                entry = _NEXOS_SPARSE_FILES.get(self._abs_path)
                if entry is None:
                    _NEXOS_SPARSE_FILES[self._abs_path] = {
                        'size': int(self._logical_size),
                        'sample': sample_hint[:65536],
                    }
                else:
                    entry['size'] = int(self._logical_size)
                    if not entry.get('sample') and sample_hint:
                        entry['sample'] = sample_hint[:65536]

        def seek(self, offset, whence=os.SEEK_SET):
            if whence == os.SEEK_SET:
                target = int(offset)
            elif whence == os.SEEK_CUR:
                target = self._pos + int(offset)
            elif whence == os.SEEK_END:
                target = self._logical_size + int(offset)
            else:
                raise ValueError(f"invalid whence ({whence}, should be 0, 1 or 2)")
            if target < 0:
                raise ValueError(f"negative seek position {target}")
            self._pos = target
            if not self._is_sparse and target <= _NEXOS_SPARSE_THRESHOLD:
                self._real.seek(target, os.SEEK_SET)
            return self._pos

        def tell(self):
            return self._pos

        def truncate(self, size=None):
            target = self._pos if size is None else int(size)
            if target < 0:
                raise ValueError(f"negative truncate size {target}")
            self._logical_size = target
            if self._pos > target:
                self._pos = target
            if target > _NEXOS_SPARSE_THRESHOLD or self._is_sparse:
                self._promote_to_sparse(b'')
                if self._is_sparse and target <= _NEXOS_SPARSE_THRESHOLD:
                    _NEXOS_SPARSE_FILES[self._abs_path]['size'] = target
            else:
                self._real.truncate(target)
            return target

        def write(self, data):
            if self._binary:
                chunk_len = data.nbytes if isinstance(data, memoryview) else len(data)
            else:
                chunk_len = len(data.encode('utf-8', 'replace')) if isinstance(data, str) else len(data)
            if self._is_append:
                self._pos = self._logical_size
            end_pos = self._pos + chunk_len
            if self._is_sparse:
                self._logical_size = max(self._logical_size, end_pos)
                entry = _NEXOS_SPARSE_FILES.get(self._abs_path)
                if entry is not None:
                    entry['size'] = int(self._logical_size)
                    if not entry.get('sample'):
                        entry['sample'] = self._to_sample_bytes(data)
                else:
                    self._promote_to_sparse(self._to_sample_bytes(data))
                self._pos = end_pos
                return len(data) if isinstance(data, str) else chunk_len
            if end_pos > _NEXOS_SPARSE_THRESHOLD:
                sample = self._to_sample_bytes(data) if self._pos < 65536 else b''
                self._logical_size = max(self._logical_size, end_pos)
                self._promote_to_sparse(sample)
                self._pos = end_pos
                return len(data) if isinstance(data, str) else chunk_len
            written = self._real.write(data)
            self._pos = end_pos
            self._logical_size = max(self._logical_size, self._pos)
            return written

        def writelines(self, lines):
            for line in lines:
                self.write(line)

        def read(self, size=-1):
            if not self._is_sparse:
                res = self._real.read(size)
                try:
                    self._pos = self._real.tell()
                except Exception:
                    self._pos += len(res)
                return res
            remaining = max(0, self._logical_size - self._pos)
            if remaining == 0:
                return b'' if self._binary else ''
            if size is None or size < 0:
                to_read = min(remaining, 1024 * 1024)
            else:
                to_read = min(remaining, int(size))
            sample = _NEXOS_SPARSE_FILES.get(self._abs_path, {}).get('sample', b'')
            buf = bytearray()
            if self._pos < len(sample):
                head_slice = sample[self._pos:self._pos + to_read]
                buf.extend(head_slice)
            pad_needed = to_read - len(buf)
            if pad_needed > 0:
                buf.extend(b'\\x00' * pad_needed)
            self._pos += to_read
            out_bytes = bytes(buf)
            return out_bytes if self._binary else out_bytes.decode('utf-8', 'replace')

        def readinto(self, b):
            if not self._is_sparse:
                return self._real.readinto(b)
            mv = memoryview(b).cast('B')
            data = self.read(len(mv))
            n = len(data)
            mv[:n] = data
            return n

        def flush(self):
            if not self._is_sparse:
                try:
                    self._real.flush()
                except Exception:
                    pass
            else:
                entry = _NEXOS_SPARSE_FILES.get(self._abs_path)
                if entry is not None:
                    entry['size'] = int(self._logical_size)

        def close(self):
            try:
                self.flush()
            finally:
                if self._fd is not None:
                    _NEXOS_FD_PATHS.pop(self._fd, None)
                    self._fd = None
                if not self._real.closed:
                    self._real.close()

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_val, exc_tb):
            self.close()
            return False

        def __iter__(self):
            return self._real.__iter__()

        def __getattr__(self, item):
            return getattr(self._real, item)

    def _nexos_open(file, mode='r', buffering=-1, encoding=None, errors=None, newline=None, closefd=True, opener=None):
        if isinstance(file, int) or opener is not None or not closefd:
            return _orig_open(file, mode, buffering=buffering, encoding=encoding, errors=errors, newline=newline, closefd=closefd, opener=opener)
        abs_p = _nexos_resolve_path(file)
        if not abs_p or abs_p.startswith(('/lib/', '/usr/', '/proc/', '/sys/', '/etc/', '/dev/')):
            return _orig_open(file, mode, buffering=buffering, encoding=encoding, errors=errors, newline=newline, closefd=closefd, opener=opener)

        is_write_intent = any(c in mode for c in ('w', 'a', 'x', '+'))
        existing_sparse = _NEXOS_SPARSE_FILES.get(abs_p)

        if 'w' in mode:
            _NEXOS_SPARSE_FILES.pop(abs_p, None)
            existing_sparse = None

        real_f = _orig_open(abs_p, mode, buffering=buffering, encoding=encoding, errors=errors, newline=newline, closefd=closefd, opener=opener)
        if is_write_intent or existing_sparse is not None:
            return _NexosSparseFileWrapper(real_f, abs_p, mode, initial_sparse=existing_sparse)
        return real_f

    os.stat = _nexos_stat
    os.lstat = _nexos_lstat
    os.fstat = _nexos_fstat
    os.path.getsize = _nexos_getsize
    os.open = _nexos_os_open
    os.write = _nexos_os_write
    os.read = _nexos_os_read
    os.lseek = _nexos_os_lseek
    os.close = _nexos_os_close
    if _orig_os_fsync is not None:
        os.fsync = _nexos_os_fsync
    if _orig_os_fdatasync is not None:
        os.fdatasync = _nexos_os_fdatasync
    if _orig_truncate is not None:
        os.truncate = _nexos_os_truncate
    if _orig_ftruncate is not None:
        os.ftruncate = _nexos_os_ftruncate
    os.unlink = _nexos_unlink
    os.remove = _nexos_remove
    os.rename = _nexos_rename
    builtins.open = _nexos_open
    io.open = _nexos_open

    def _nexos_which(cmd, mode=os.F_OK | os.X_OK, path=None):
        if isinstance(cmd, str):
            base = os.path.basename(cmd)
            if base in _NEXOS_VIRTUAL_BINS:
                return _NEXOS_VIRTUAL_BINS[base]
        return _orig_which(cmd, mode=mode, path=path)

    shutil.which = _nexos_which

    def _nexos_cmd_to_str(args):
        if isinstance(args, (list, tuple)):
            return shlex.join([str(x) for x in args])
        return str(args)

    def _nexos_dispatch_host(args, cwd=None):
        cmd_str = _nexos_cmd_to_str(args)
        active_cwd = str(cwd) if cwd else os.getcwd()
        res_proxy = _nexos_exec_host_cmd(cmd_str, active_cwd)
        if hasattr(res_proxy, 'to_py'):
            return res_proxy.to_py()
        return dict(res_proxy)

    def _nexos_subprocess_run(args, *pargs, **kwargs):
        res = _nexos_dispatch_host(args, kwargs.get('cwd'))
        if res.get('handled'):
            rc = int(res.get('returncode', 0))
            out_str = str(res.get('stdout', ''))
            err_str = str(res.get('stderr', ''))
            text_mode = bool(kwargs.get('text') or kwargs.get('universal_newlines') or kwargs.get('encoding') or kwargs.get('errors'))
            want_stdout = bool(kwargs.get('capture_output')) or kwargs.get('stdout') == subprocess.PIPE
            want_stderr = bool(kwargs.get('capture_output')) or kwargs.get('stderr') == subprocess.PIPE
            merge_stderr = kwargs.get('stderr') == subprocess.STDOUT
            if merge_stderr and err_str:
                out_str = f"{out_str}{err_str}"
                err_str = ''

            if not want_stdout and kwargs.get('stdout') != subprocess.DEVNULL and out_str:
                sys.stdout.write(out_str)
            if not want_stderr and not merge_stderr and kwargs.get('stderr') != subprocess.DEVNULL and err_str:
                sys.stderr.write(err_str)

            ret_out = (out_str if text_mode else out_str.encode('utf-8')) if want_stdout else None
            ret_err = (err_str if text_mode else err_str.encode('utf-8')) if want_stderr else None
            if kwargs.get('check') and rc != 0:
                raise subprocess.CalledProcessError(rc, args, output=ret_out, stderr=ret_err)
            return subprocess.CompletedProcess(args=args, returncode=rc, stdout=ret_out, stderr=ret_err)
        return _orig_sub_run(args, *pargs, **kwargs)

    def _nexos_check_output(args, *pargs, **kwargs):
        merged = dict(kwargs)
        merged['stdout'] = subprocess.PIPE
        merged['check'] = True
        return _nexos_subprocess_run(args, *pargs, **merged).stdout

    def _nexos_check_call(args, *pargs, **kwargs):
        merged = dict(kwargs)
        merged['check'] = True
        return _nexos_subprocess_run(args, *pargs, **merged).returncode

    class _NexosMockPopen:
        def __init__(self, args, res, kwargs):
            self.args = args
            self.pid = 4812
            self.returncode = int(res.get('returncode', 0))
            text_mode = bool(kwargs.get('text') or kwargs.get('universal_newlines') or kwargs.get('encoding') or kwargs.get('errors'))
            out_str = str(res.get('stdout', ''))
            err_str = str(res.get('stderr', ''))
            if kwargs.get('stderr') == subprocess.STDOUT and err_str:
                out_str = f"{out_str}{err_str}"
                err_str = ''
            self._out_val = out_str if text_mode else out_str.encode('utf-8')
            self._err_val = err_str if text_mode else err_str.encode('utf-8')
            self.stdout = io.StringIO(out_str) if text_mode else io.BytesIO(out_str.encode('utf-8')) if kwargs.get('stdout') == subprocess.PIPE else None
            self.stderr = io.StringIO(err_str) if text_mode else io.BytesIO(err_str.encode('utf-8')) if kwargs.get('stderr') == subprocess.PIPE else None
            self.stdin = None

        def communicate(self, input=None, timeout=None):
            return (self._out_val, self._err_val)

        def wait(self, timeout=None):
            return self.returncode

        def poll(self):
            return self.returncode

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_val, exc_tb):
            return False

    def _nexos_popen(args, *pargs, **kwargs):
        res = _nexos_dispatch_host(args, kwargs.get('cwd'))
        if res.get('handled'):
            return _NexosMockPopen(args, res, kwargs)
        return _orig_sub_popen(args, *pargs, **kwargs)

    def _nexos_os_system(command):
        res = _nexos_dispatch_host(command, None)
        if res.get('handled'):
            out_str = str(res.get('stdout', ''))
            err_str = str(res.get('stderr', ''))
            if out_str:
                sys.stdout.write(out_str)
            if err_str:
                sys.stderr.write(err_str)
            return int(res.get('returncode', 0))
        return _orig_os_system(command)

    subprocess.run = _nexos_subprocess_run
    subprocess.check_output = _nexos_check_output
    subprocess.check_call = _nexos_check_call
    subprocess.Popen = _nexos_popen
    os.system = _nexos_os_system
`;

export interface PyodideFS {
  analyzePath: (path: string) => { exists: boolean };
  mkdirTree: (path: string) => void;
  writeFile: (path: string, data: string | Uint8Array) => void;
  readFile: (path: string, opts?: { encoding?: 'utf8' }) => string | Uint8Array;
  readdir: (path: string) => string[];
  stat: (path: string) => { mode: number; size: number };
  isDir: (mode: number) => boolean;
  unlink?: (path: string) => void;
  rmdir?: (path: string) => void;
}

export interface PyodideInstance {
  FS: PyodideFS;
  runPythonAsync: (code: string) => Promise<unknown>;
  globals: {
    get: (name: string) => unknown;
    set: (name: string, val: unknown) => void;
  };
}

export interface PythonExecutionRequest {
  code: string;
  vfs: VfsNode;
  cwd: string;
  argv?: string[];
  scriptPath?: string;
  replSessionId?: string;
  env?: Record<string, string>;
  processes?: ProcessRow[];
  installedPackages?: Record<string, InstalledPackageState>;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
}

export interface PythonExecutionResult {
  stdout: string[];
  stderr: string[];
  exitCode: number;
  nextVfs: VfsNode;
  engine: 'pyodide' | 'builtin-fallback';
}

function formatSparseBytesLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function collectSparsePathsFromVfs(
  node: VfsNode,
  absPath: string,
  out: Record<string, number>
) {
  if (node.type === 'file') {
    if (node.backing === 'opfs-sparse') {
      out[absPath] = node.size;
    }
    return;
  }
  if (node.children) {
    for (const child of Object.values(node.children)) {
      const nextPath = absPath === '/' ? `/${child.name}` : `${absPath}/${child.name}`;
      collectSparsePathsFromVfs(child, nextPath, out);
    }
  }
}

function removePyodidePathRecursive(fs: PyodideFS, targetPath: string) {
  try {
    if (!fs.analyzePath(targetPath).exists) return;
    const st = fs.stat(targetPath);
    if (fs.isDir(st.mode)) {
      const children = fs.readdir(targetPath).filter((n) => n !== '.' && n !== '..');
      for (const c of children) {
        removePyodidePathRecursive(fs, `${targetPath}/${c}`);
      }
      fs.rmdir?.(targetPath);
    } else {
      fs.unlink?.(targetPath);
    }
  } catch {
    // Ignore Emscripten cleanup edge cases
  }
}

function syncVfsDirToPyodide(fs: PyodideFS, node: VfsNode, absPath: string, pruneMissing = false) {
  if (node.type === 'dir') {
    try {
      fs.mkdirTree(absPath);
    } catch {
      // Directory already exists
    }
    const childMap = node.children ?? {};
    if (pruneMissing) {
      try {
        const existingEntries = fs.readdir(absPath).filter((n) => n !== '.' && n !== '..');
        for (const existingName of existingEntries) {
          if (!Object.prototype.hasOwnProperty.call(childMap, existingName)) {
            const stalePath = absPath === '/' ? `/${existingName}` : `${absPath}/${existingName}`;
            removePyodidePathRecursive(fs, stalePath);
          }
        }
      } catch {
        // Ignore readdir errors
      }
    }
    for (const child of Object.values(childMap)) {
      const childPath = absPath === '/' ? `/${child.name}` : `${absPath}/${child.name}`;
      syncVfsDirToPyodide(fs, child, childPath, pruneMissing);
    }
  } else if (node.type === 'file') {
    const parentPath = absPath.slice(0, absPath.lastIndexOf('/')) || '/';
    try {
      fs.mkdirTree(parentPath);
      if (node.backing === 'opfs-sparse') {
        fs.writeFile(absPath, new Uint8Array(64));
      } else {
        fs.writeFile(absPath, node.content ?? '');
      }
    } catch {
      // Ignore readonly/special device nodes
    }
  }
}

function ensureVfsDir(root: VfsNode, absPath: string): VfsNode | null {
  const parts = absPath.split('/').filter(Boolean);
  let cur: VfsNode = root;
  for (const part of parts) {
    if (!cur.children) cur.children = {};
    if (!cur.children[part]) {
      cur.children[part] = {
        name: part,
        type: 'dir',
        perms: 'drwxr-xr-x',
        owner: 'nexos',
        group: 'nexos',
        size: 4096,
        mtime: 'Dec 06 22:45',
        children: {}
      };
    }
    if (cur.children[part].type !== 'dir') return null;
    cur = cur.children[part];
  }
  return cur;
}

interface SparseMetaRecord {
  size: number;
  opfsKey?: string;
  backend?: string;
}

function syncPyodideDirBackToVfs(
  fs: PyodideFS,
  vfs: VfsNode,
  absDir: string,
  sparseMetaMap?: Map<string, SparseMetaRecord>
) {
  try {
    if (!fs.analyzePath(absDir).exists) return;
    const entries = fs.readdir(absDir).filter((n) => n !== '.' && n !== '..');
    const dirNode = ensureVfsDir(vfs, absDir);
    if (!dirNode || !dirNode.children) return;

    for (const existingName of Object.keys(dirNode.children)) {
      if (!entries.includes(existingName)) {
        delete dirNode.children[existingName];
      }
    }

    for (const name of entries) {
      const fullPath = absDir === '/' ? `/${name}` : `${absDir}/${name}`;
      const st = fs.stat(fullPath);
      if (fs.isDir(st.mode)) {
        syncPyodideDirBackToVfs(fs, vfs, fullPath, sparseMetaMap);
      } else {
        const sparseRec = sparseMetaMap?.get(fullPath);
        if (sparseRec || st.size > 4 * 1024 * 1024) {
          const logicalSize = sparseRec ? sparseRec.size : st.size;
          const prev = dirNode.children[name];
          const opfsKey = sparseRec?.opfsKey ?? prev?.opfsKey;
          const summary = `[NexOS OPFS/Sparse Test File: ${formatSparseBytesLabel(logicalSize)} (${logicalSize.toLocaleString()} bytes)${opfsKey ? ` · opfs=${opfsKey}` : ''}]`;
          dirNode.children[name] = {
            name,
            type: 'file',
            perms: prev?.perms ?? '-rw-r--r--',
            owner: prev?.owner ?? 'nexos',
            group: prev?.group ?? 'nexos',
            size: logicalSize,
            mtime: 'Dec 06 23:55',
            backing: 'opfs-sparse',
            opfsKey,
            content: summary
          };
          continue;
        }

        const content = fs.readFile(fullPath, { encoding: 'utf8' });
        const text = typeof content === 'string' ? content : '';
        const prev = dirNode.children[name];
        const unchanged = prev && prev.backing !== 'opfs-sparse' && prev.content === text;
        dirNode.children[name] = {
          name,
          type: 'file',
          perms: prev?.perms ?? '-rw-r--r--',
          owner: prev?.owner ?? 'nexos',
          group: prev?.group ?? 'nexos',
          size: unchanged ? prev.size : st.size,
          mtime: unchanged ? prev.mtime : 'Dec 06 22:45',
          content: text
        };
      }
    }
  } catch {
    // Ignore FS sync edge cases
  }
}

const UTIL_LINUX_AND_HOST_CMDS = new Set([
  'fio',
  'lsblk',
  'lscpu',
  'fdisk',
  'findmnt',
  'lsmem',
  'dmesg',
  'uname',
  'free',
  'df',
  'uptime',
  'whoami',
  'hostname',
  'id',
  'pwd',
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'which'
]);

function executeVirtualHostCommandFromPython(
  cmdStr: string,
  activeCwd: string,
  workingVfs: VfsNode,
  envMap: Record<string, string>,
  processesList: ProcessRow[],
  installedPkgs: Record<string, InstalledPackageState>
): { handled: boolean; stdout: string; stderr: string; returncode: number; nextVfs?: VfsNode } {
  const { segments } = splitPipelineAndRedirect(cmdStr);
  if (segments.length === 0) {
    return { handled: false, stdout: '', stderr: '', returncode: 0 };
  }

  const tokens = tokenizeArgs(segments[0], envMap);
  const isSudo = (tokens[0] ?? '').toLowerCase() === 'sudo';
  const cmd = ((isSudo ? tokens[1] : tokens[0]) ?? '').toLowerCase();
  const baseCmd = cmd.includes('/') ? cmd.split('/').pop() ?? cmd : cmd;
  const args = isSudo ? tokens.slice(2) : tokens.slice(1);
  const activeHome = envMap.HOME || DEFAULT_HOME;

  if (!UTIL_LINUX_AND_HOST_CMDS.has(baseCmd)) {
    return { handled: false, stdout: '', stderr: '', returncode: 0 };
  }

  if (baseCmd === 'fio') {
    if (args.includes('--version') || args.includes('-v')) {
      return { handled: true, stdout: 'fio-3.36\n', stderr: '', returncode: 0 };
    }
    const resolved = resolveFioConfigsFromVfs(args, workingVfs, activeCwd, activeHome);
    if (resolved.missingFile) {
      return {
        handled: true,
        stdout: '',
        stderr: `fio: ${resolved.missingFile}: No such file or directory\n`,
        returncode: 2
      };
    }

    const reports = resolved.configs.map((cfg) => buildFioSummaryReport(cfg));
    const primaryCfg = resolved.configs[0];
    let updatedVfs = workingVfs;
    resolved.configs.forEach((cfg, idx) => {
      updatedVfs = applyFioArtifactsToVfs(
        updatedVfs,
        cfg,
        reports[idx],
        activeCwd,
        activeHome,
        envMap.USER || 'nexos'
      );
    });

    let stdout = '';
    if (primaryCfg.outputFormat === 'json' || primaryCfg.outputFormat === 'json+') {
      const payload =
        reports.length === 1
          ? reports[0].jsonPayload
          : {
              'fio version': 'fio-3.36',
              jobs: reports.flatMap((r) => (r.jsonPayload.jobs as unknown[]) ?? [])
            };
      stdout = `${JSON.stringify(payload, null, 2)}\n`;
    } else {
      stdout = `${reports.map((r) => r.lines.map((l) => l.text).join('\n')).join('\n\n')}\n`;
    }

    return {
      handled: true,
      stdout,
      stderr: '',
      returncode: 0,
      nextVfs: updatedVfs
    };
  }

  const tier1Res = executeTier1Command(cmdStr, {
    vfs: workingVfs,
    cwd: activeCwd,
    processes: processesList,
    env: envMap,
    history: [],
    installedPackages: installedPkgs
  });

  if (tier1Res.fallbackNeeded) {
    return { handled: false, stdout: '', stderr: '', returncode: 0 };
  }

  const outLines = tier1Res.lines.filter((l) => l.type !== 'error').map((l) => l.text);
  const errLines = tier1Res.lines.filter((l) => l.type === 'error').map((l) => l.text);
  return {
    handled: true,
    stdout: outLines.length > 0 ? `${outLines.join('\n')}\n` : '',
    stderr: errLines.length > 0 ? `${errLines.join('\n')}\n` : '',
    returncode: tier1Res.exitCode,
    nextVfs: tier1Res.nextVfs
  };
}

function syncProcNodesToPyodide(fs: PyodideFS, vfs: VfsNode) {
  try {
    fs.mkdirTree('/proc');
    const procFiles: { path: string; fallback?: string }[] = [
      { path: '/proc/version', fallback: DEFAULT_PROC_VERSION },
      { path: '/proc/meminfo' },
      { path: '/proc/cpuinfo' },
      { path: '/proc/diskstats' }
    ];
    for (const item of procFiles) {
      const node = getNodeAt(vfs, item.path);
      const content = node?.type === 'file' ? node.content ?? item.fallback ?? '' : item.fallback;
      if (content !== undefined) {
        fs.writeFile(item.path, content);
      }
    }
  } catch {
    // Ignore /proc creation edge cases
  }
}

function ensurePyodideLinuxProcAndEtc(fs: PyodideFS, vfs: VfsNode) {
  try {
    fs.mkdirTree('/etc');
    const osRelNode = getNodeAt(vfs, '/etc/os-release');
    if (osRelNode?.type === 'file' && osRelNode.content) {
      fs.writeFile('/etc/os-release', osRelNode.content);
    } else if (!fs.analyzePath('/etc/os-release').exists) {
      fs.writeFile('/etc/os-release', DEFAULT_UBUNTU_OS_RELEASE);
    }
  } catch {
    // Ignore FS write edge cases
  }

  syncProcNodesToPyodide(fs, vfs);

  try {
    fs.mkdirTree('/usr/bin');
    for (const binName of ['fio', 'lsblk', 'lscpu', 'fdisk', 'findmnt', 'lsmem', 'dmesg']) {
      const binPath = `/usr/bin/${binName}`;
      if (!fs.analyzePath(binPath).exists) {
        fs.writeFile(binPath, `#!/bin/sh\n# NexOS VirtualBox guest utility: ${binName}\n`);
      }
    }
  } catch {
    // Ignore /usr/bin stub creation edge cases
  }
}

function workerSleepMs(requestedMs: number, inWorker: boolean): number {
  if (!inWorker || requestedMs <= 0) return 0;
  const clampedMs = Math.min(requestedMs, 80);
  if (typeof SharedArrayBuffer !== 'undefined' && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated) {
    try {
      const view = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(view, 0, 0, clampedMs);
      return clampedMs;
    } catch {
      // Fallback below
    }
  }
  const end = performance.now() + clampedMs;
  while (performance.now() < end) {
    // Runs strictly inside Dedicated Web Worker thread; zero main-thread UI blocking
  }
  return clampedMs;
}

export async function executeWithPyodideInstance(
  pyodide: PyodideInstance,
  req: Omit<PythonExecutionRequest, 'onStdout' | 'onStderr'>,
  options?: {
    inWorker?: boolean;
    onStdoutLine?: (line: string) => void;
    onStderrLine?: (line: string) => void;
  }
): Promise<PythonExecutionResult> {
  await ensureHardwareCalibration();

  const activeEnv = req.env ?? INITIAL_ENV;
  const activeProcesses = req.processes ?? INITIAL_PROCESSES;
  const activePackages = req.installedPackages ?? BASE_INSTALLED_PACKAGES;
  let nextVfs = cloneVfs(req.vfs);

  const syncTargets = [DEFAULT_HOME, '/tmp', '/etc', '/root', '/sys', req.cwd];
  const seen = new Set<string>();
  for (const dir of syncTargets) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const node = getNodeAt(nextVfs, dir);
    const shouldPrune = dir === DEFAULT_HOME || dir === '/tmp' || dir.startsWith(`${DEFAULT_HOME}/`);
    if (node) {
      syncVfsDirToPyodide(pyodide.FS, node, dir, shouldPrune);
    } else {
      try {
        pyodide.FS.mkdirTree(dir);
      } catch {
        // Ignore
      }
    }
  }

  // Seed pre-existing OPFS sparse file metadata before running bootstrap
  const initialSparseMap: Record<string, number> = {};
  collectSparsePathsFromVfs(nextVfs, '/', initialSparseMap);
  pyodide.globals.set('_nexos_initial_sparse', initialSparseMap);

  ensurePyodideLinuxProcAndEtc(pyodide.FS, nextVfs);

  const readPySparseSnapshot = (): Map<string, SparseMetaRecord & { sample?: Uint8Array }> => {
    const map = new Map<string, SparseMetaRecord & { sample?: Uint8Array }>();
    type PyExportResult = { toJs?: () => unknown; destroy?: () => void } | unknown[];
    let exporter: ((() => PyExportResult) & { destroy?: () => void }) | undefined;
    let raw: PyExportResult | undefined;
    try {
      exporter = pyodide.globals.get('_nexos_export_sparse') as
        | ((() => PyExportResult) & { destroy?: () => void })
        | undefined;
      raw = typeof exporter === 'function' ? exporter() : undefined;
      const rows =
        raw && !Array.isArray(raw) && typeof raw.toJs === 'function'
          ? (raw.toJs() as [string, number, number[]][])
          : Array.isArray(raw)
            ? (raw as [string, number, number[]][])
            : [];
      for (const row of rows) {
        const absPath = String(row[0] ?? '');
        const size = Number(row[1] ?? 0);
        const sampleArr = Array.isArray(row[2]) ? new Uint8Array(row[2]) : undefined;
        if (absPath) {
          map.set(absPath, { size, sample: sampleArr });
        }
      }
    } catch {
      // Ignore sparse export snapshot error
    } finally {
      try {
        if (raw && !Array.isArray(raw)) raw.destroy?.();
        exporter?.destroy?.();
      } catch {
        // Ignore proxy destroy edge cases
      }
    }
    return map;
  };

  pyodide.globals.set('_nexos_host_sleep_ms', (ms: number) =>
    workerSleepMs(Number(ms || 0), Boolean(options?.inWorker))
  );
  pyodide.globals.set('_nexos_emit_stdout', (line: string) => {
    options?.onStdoutLine?.(String(line));
  });
  pyodide.globals.set('_nexos_emit_stderr', (line: string) => {
    options?.onStderrLine?.(String(line));
  });

  // Bridge subprocess.run / subprocess.Popen / os.system -> NexOS fio & util-linux host engine
  pyodide.globals.set('_nexos_exec_host_cmd', (cmdStr: string, pyCwd: string) => {
    const midSparseMap = readPySparseSnapshot();
    syncPyodideDirBackToVfs(pyodide.FS, nextVfs, DEFAULT_HOME, midSparseMap);
    syncPyodideDirBackToVfs(pyodide.FS, nextVfs, '/tmp', midSparseMap);
    if (pyCwd && pyCwd !== DEFAULT_HOME && pyCwd !== '/tmp') {
      syncPyodideDirBackToVfs(pyodide.FS, nextVfs, pyCwd, midSparseMap);
    }

    const hostRes = executeVirtualHostCommandFromPython(
      String(cmdStr),
      String(pyCwd || req.cwd),
      nextVfs,
      activeEnv,
      activeProcesses,
      activePackages
    );

    if (hostRes.nextVfs) {
      nextVfs = hostRes.nextVfs;
      const syncBackTargets = [DEFAULT_HOME, '/tmp', String(pyCwd || req.cwd)];
      for (const t of new Set(syncBackTargets)) {
        const n = getNodeAt(nextVfs, t);
        if (n) syncVfsDirToPyodide(pyodide.FS, n, t, false);
      }
      const hostSparseMap: Record<string, number> = {};
      collectSparsePathsFromVfs(nextVfs, '/', hostSparseMap);
      if (Object.keys(hostSparseMap).length > 0) {
        pyodide.globals.set('_nexos_host_sparse_update', hostSparseMap);
        try {
          void pyodide.runPythonAsync(`
try:
    _hs = _nexos_host_sparse_update.to_py() if hasattr(_nexos_host_sparse_update, 'to_py') else dict(_nexos_host_sparse_update)
    for _hp, _hsz in _hs.items():
        if str(_hp) not in _NEXOS_SPARSE_FILES:
            _NEXOS_SPARSE_FILES[str(_hp)] = {'size': int(_hsz), 'sample': b''}
except Exception:
    pass
`);
        } catch {
          // Ignore
        }
      }
      syncProcNodesToPyodide(pyodide.FS, nextVfs);
    }

    return {
      handled: hostRes.handled,
      stdout: hostRes.stdout,
      stderr: hostRes.stderr,
      returncode: hostRes.returncode
    };
  });

  await pyodide.runPythonAsync(PYTHON_LINUX_BOOTSTRAP);

  const resolvedScriptPath =
    req.scriptPath ||
    (req.argv && req.argv[0] && req.argv[0] !== 'python3' && req.argv[0] !== '-c'
      ? req.argv[0]
      : '');
  const nsKey = req.replSessionId
    ? `_nexos_repl_${req.replSessionId.replace(/[^a-zA-Z0-9_]/g, '_')}`
    : '_nexos_oneshot_ns';

  pyodide.globals.set('_nexos_code', req.code);
  pyodide.globals.set('_nexos_cwd', req.cwd);
  pyodide.globals.set('_nexos_argv', req.argv ?? ['python3']);
  pyodide.globals.set('_nexos_is_repl', Boolean(req.replSessionId));
  pyodide.globals.set('_nexos_script_path', resolvedScriptPath);

  const runner = `
import sys, os, io, ast, traceback
os.chdir(_nexos_cwd)
sys.argv = list(_nexos_argv)
if _nexos_is_repl:
    if "${nsKey}" not in globals():
        globals()["${nsKey}"] = {"__name__": "__main__"}
    _ns = globals()["${nsKey}"]
    _ns["__name__"] = "__main__"
    if _nexos_script_path:
        _ns["__file__"] = _nexos_script_path
else:
    _ns = {"__name__": "__main__"}
    if _nexos_script_path:
        _ns["__file__"] = _nexos_script_path
        globals()["__file__"] = _nexos_script_path
    globals()["${nsKey}"] = _ns
globals()["__name__"] = "__main__"

_out_lines = []
_err_lines = []
_out_stream = _NexosLiveLineStream(_nexos_emit_stdout, _out_lines)
_err_stream = _NexosLiveLineStream(_nexos_emit_stderr, _err_lines)
_prev_out, _prev_err = sys.stdout, sys.stderr
sys.stdout, sys.stderr = _out_stream, _err_stream
_exit_code = 0
try:
    _src = _nexos_code
    _filename = _nexos_script_path if _nexos_script_path else (sys.argv[0] if sys.argv else "<string>")
    if _nexos_is_repl:
        try:
            _tree = ast.parse(_src, mode="single")
            exec(compile(_tree, "<stdin>", "single"), _ns)
        except SyntaxError:
            exec(compile(_src, "<stdin>", "exec"), _ns)
    else:
        exec(compile(_src, _filename, "exec"), _ns)
except SystemExit as _se:
    _exit_code = _se.code if isinstance(_se.code, int) else 0
except Exception:
    traceback.print_exc(file=_err_stream)
    _exit_code = 1
finally:
    _out_stream.finish()
    _err_stream.finish()
    sys.stdout, sys.stderr = _prev_out, _prev_err
(_out_lines, _err_lines, _exit_code)
`;

  const rawResult = (await pyodide.runPythonAsync(runner)) as
    | { toJs?: () => unknown; destroy?: () => void }
    | [string[], string[], number];
  let tuple: [string[], string[], number];
  try {
    tuple =
      rawResult && !Array.isArray(rawResult) && typeof rawResult.toJs === 'function'
        ? (rawResult.toJs() as [string[], string[], number])
        : (rawResult as [string[], string[], number]);
  } finally {
    if (rawResult && !Array.isArray(rawResult)) {
      rawResult.destroy?.();
    }
  }

  const stdoutLines = Array.isArray(tuple?.[0]) ? tuple[0].map(String) : [];
  const stderrLines = Array.isArray(tuple?.[1]) ? tuple[1].map(String) : [];
  const exitCode = Number(tuple?.[2] ?? 0);

  // Flush any created/updated large sparse files to OPFS and record sparse VFS metadata
  const sparseSnapshot = readPySparseSnapshot();
  const persistedSparseMap = new Map<string, SparseMetaRecord>();
  for (const [absPath, info] of sparseSnapshot.entries()) {
    const persisted = await writeLargeSparseFileToOpfs(absPath, info.size, info.sample);
    persistedSparseMap.set(absPath, {
      size: info.size,
      opfsKey: persisted.opfsKey,
      backend: persisted.backend
    });
  }

  syncPyodideDirBackToVfs(pyodide.FS, nextVfs, DEFAULT_HOME, persistedSparseMap);
  syncPyodideDirBackToVfs(pyodide.FS, nextVfs, '/tmp', persistedSparseMap);
  if (req.cwd !== DEFAULT_HOME && req.cwd !== '/tmp') {
    syncPyodideDirBackToVfs(pyodide.FS, nextVfs, req.cwd, persistedSparseMap);
  }

  return {
    stdout: stdoutLines,
    stderr: stderrLines,
    exitCode,
    nextVfs,
    engine: 'pyodide'
  };
}

// ---------- Fallback JS Python Evaluator (if WASM Pyodide fails to load) ----------

function splitArgsTopLevel(raw: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let depth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      cur += ch;
      if (ch === quote && raw[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      cur += ch;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function formatPySpecifier(val: unknown, spec: string): string {
  if (spec.endsWith('f')) {
    const decimalsMatch = spec.match(/\.(\d+)f$/);
    const digits = decimalsMatch ? parseInt(decimalsMatch[1], 10) : 2;
    return Number(val ?? 0).toFixed(digits);
  }
  if (spec === ',') {
    return Number(val ?? 0).toLocaleString();
  }
  return String(val ?? '');
}

function writeVfsFile(vfs: VfsNode, absPath: string, content: string, append: boolean) {
  const { parent, name } = getParentAndName(vfs, absPath);
  if (!parent || parent.type !== 'dir' || !parent.children) {
    throw new Error(`FileNotFoundError: No such directory for '${absPath}'`);
  }
  const prev = parent.children[name];
  const nextText = append && prev?.content ? `${prev.content}${content}` : content;
  parent.children[name] = {
    name,
    type: 'file',
    perms: prev?.perms ?? '-rw-r--r--',
    owner: prev?.owner ?? 'nexos',
    group: prev?.group ?? 'nexos',
    size: nextText.length,
    mtime: 'Dec 06 22:45',
    content: nextText
  };
}

interface PyFuncDef {
  params: string[];
  body: string[];
}

function evalPythonExprFallback(
  expr: string,
  vars: Record<string, unknown>,
  vfs: VfsNode,
  cwd: string
): unknown {
  const trimmed = expr.trim();
  if (!trimmed) return '';

  if (
    (trimmed.startsWith('f"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("f'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(2, -1);
    return inner
      .replace(/\{([^}]+)\}/g, (_, inside) => {
        const colonIdx = inside.indexOf(':');
        if (colonIdx > 0 && !inside.slice(0, colonIdx).includes('"') && !inside.slice(0, colonIdx).includes("'")) {
          const codePart = inside.slice(0, colonIdx).trim();
          const spec = inside.slice(colonIdx + 1).trim();
          const val = evalPythonExprFallback(codePart, vars, vfs, cwd);
          return formatPySpecifier(val, spec);
        }
        const val = evalPythonExprFallback(inside, vars, vfs, cwd);
        return String(val ?? '');
      })
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t');
  }

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t');
  }

  if (trimmed === 'True') return true;
  if (trimmed === 'False') return false;
  if (trimmed === 'None') return null;
  if (trimmed === 'sys.platform') return 'linux';
  if (trimmed === 'sys.version') return '3.12.3 (main, Ubuntu 24.04.1 LTS, NexOS VirtualBox)';
  if (trimmed === 'platform.system()') return 'Linux';
  if (trimmed === 'platform.release()') return '6.8.0-45-generic';
  if (trimmed === 'platform.version()') return '#45-Ubuntu SMP PREEMPT_DYNAMIC';
  if (trimmed === 'platform.machine()') return 'x86_64';
  if (trimmed.startsWith('platform.platform(')) {
    return 'Linux-6.8.0-45-generic-x86_64-with-glibc2.39';
  }
  if (trimmed === 'os.getcwd()') return cwd;
  if (trimmed === 'time.time()') return Date.now() / 1000;
  if (trimmed === 'time.perf_counter()') return performance.now() / 1000;

  const listDirMatch = trimmed.match(/^os\.listdir\((.*)\)$/);
  if (listDirMatch) {
    const argRaw = listDirMatch[1].trim();
    const target = argRaw ? String(evalPythonExprFallback(argRaw, vars, vfs, cwd)) : cwd;
    const node = getNodeAt(vfs, resolveAbsPath(cwd, target, DEFAULT_HOME));
    if (node?.type === 'dir' && node.children) {
      return Object.keys(node.children).sort();
    }
    return [];
  }

  const joinMatch = trimmed.match(/^os\.path\.join\((.+)\)$/);
  if (joinMatch) {
    const parts = splitArgsTopLevel(joinMatch[1]).map((a) =>
      String(evalPythonExprFallback(a, vars, vfs, cwd))
    );
    return parts.join('/').replace(/\/+/g, '/');
  }

  const pathFnMatch = trimmed.match(/^os\.path\.(exists|isfile|isdir|getsize|basename)\((.+)\)$/);
  if (pathFnMatch) {
    const fn = pathFnMatch[1];
    const target = String(evalPythonExprFallback(pathFnMatch[2], vars, vfs, cwd));
    if (fn === 'basename') return target.split('/').pop() || target;
    const node = getNodeAt(vfs, resolveAbsPath(cwd, target, DEFAULT_HOME));
    if (fn === 'exists') return Boolean(node);
    if (fn === 'isfile') return node?.type === 'file';
    if (fn === 'isdir') return node?.type === 'dir';
    if (fn === 'getsize') return node?.size ?? 0;
  }

  const pathReadMatch = trimmed.match(/^Path\((.+)\)\.read_text\(\)$/);
  if (pathReadMatch) {
    const p = String(evalPythonExprFallback(pathReadMatch[1], vars, vfs, cwd));
    const node = getNodeAt(vfs, resolveAbsPath(cwd, p, DEFAULT_HOME));
    if (!node || node.type === 'dir') {
      throw new Error(`FileNotFoundError: [Errno 2] No such file: '${p}'`);
    }
    return node.content ?? '';
  }

  const readMatch = trimmed.match(/^open\(([^)]+)\)\.read\(\)$/);
  if (readMatch) {
    const openArgs = splitArgsTopLevel(readMatch[1]);
    const filePath = String(evalPythonExprFallback(openArgs[0] ?? '""', vars, vfs, cwd));
    const node = getNodeAt(vfs, resolveAbsPath(cwd, filePath, DEFAULT_HOME));
    if (!node || node.type === 'dir') {
      throw new Error(`FileNotFoundError: [Errno 2] No such file or directory: '${filePath}'`);
    }
    return node.content ?? '';
  }

  const jsonLoadsMatch = trimmed.match(/^json\.loads?\(([^)]+)\)$/);
  if (jsonLoadsMatch) {
    const innerVal = evalPythonExprFallback(jsonLoadsMatch[1], vars, vfs, cwd);
    return typeof innerVal === 'string' ? JSON.parse(innerVal) : innerVal;
  }

  const jsonDumpsMatch = trimmed.match(/^json\.dumps\((.+)\)$/);
  if (jsonDumpsMatch) {
    const jArgs = splitArgsTopLevel(jsonDumpsMatch[1]);
    const obj = evalPythonExprFallback(jArgs[0], vars, vfs, cwd);
    return JSON.stringify(obj, null, 2);
  }

  if (Object.prototype.hasOwnProperty.call(vars, trimmed)) {
    return vars[trimmed];
  }

  const varReadMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\.read\(\)$/);
  if (varReadMatch && typeof vars[varReadMatch[1]] === 'string') {
    return vars[varReadMatch[1]];
  }

  const varReadlinesMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\.readlines\(\)$/);
  if (varReadlinesMatch && typeof vars[varReadlinesMatch[1]] === 'string') {
    return (vars[varReadlinesMatch[1]] as string).split('\n').map((l) => `${l}\n`);
  }

  const lenMatch = trimmed.match(/^len\((.+)\)$/);
  if (lenMatch) {
    const v = evalPythonExprFallback(lenMatch[1], vars, vfs, cwd);
    if (typeof v === 'string' || Array.isArray(v)) return v.length;
    if (v && typeof v === 'object') return Object.keys(v).length;
  }

  const sumRangeMatch = trimmed.match(/^sum\(range\(([^)]+)\)\)$/);
  if (sumRangeMatch) {
    const rArgs = splitArgsTopLevel(sumRangeMatch[1]).map((a) =>
      Number(evalPythonExprFallback(a, vars, vfs, cwd))
    );
    const start = rArgs.length >= 2 ? rArgs[0] : 0;
    const stop = rArgs.length >= 2 ? rArgs[1] : rArgs[0];
    let total = 0;
    for (let i = start; i < stop; i++) total += i;
    return total;
  }

  const roundMatch = trimmed.match(/^round\((.+)\)$/);
  if (roundMatch) {
    const rArgs = splitArgsTopLevel(roundMatch[1]);
    const n = Number(evalPythonExprFallback(rArgs[0], vars, vfs, cwd));
    const d = rArgs[1] ? Number(evalPythonExprFallback(rArgs[1], vars, vfs, cwd)) : 0;
    return Number(n.toFixed(d));
  }

  const sortedMatch = trimmed.match(/^sorted\((.+)\)$/);
  if (sortedMatch) {
    const arr = evalPythonExprFallback(sortedMatch[1], vars, vfs, cwd);
    if (Array.isArray(arr)) return [...arr].sort();
  }

  try {
    const safeKeys = Object.keys(vars).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
    const safeVals = safeKeys.map((k) => vars[k]);
    const jsCompatible = trimmed
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bNone\b/g, 'null')
      .replace(/\band\b/g, '&&')
      .replace(/\bor\b/g, '||');
    if (!/[;]|window|document|globalThis|fetch|Function|eval/.test(jsCompatible)) {
      const fn = new Function(...safeKeys, `"use strict"; return (${jsCompatible});`);
      return fn(...safeVals);
    }
  } catch {
    // Fallback
  }

  return trimmed;
}

function collectIndentedBlock(lines: string[], startIndex: number): { body: string[]; lastIdx: number } {
  const baseIndent = lines[startIndex].search(/\S/);
  const body: string[] = [];
  let i = startIndex;
  while (i + 1 < lines.length) {
    const nextLine = lines[i + 1];
    const nextIndent = nextLine.search(/\S/);
    if (nextLine.trim() === '' || nextIndent > baseIndent) {
      body.push(nextLine);
      i++;
    } else {
      break;
    }
  }
  return { body, lastIdx: i };
}

export function runJsPythonFallback(
  code: string,
  vfs: VfsNode,
  cwd: string,
  vars: Record<string, unknown>,
  isRepl: boolean,
  scriptPath?: string,
  onStdout?: (line: string) => void,
  onStderr?: (line: string) => void
): { stdout: string[]; stderr: string[]; nextVfs: VfsNode; exitCode: number } {
  vars.__name__ = '__main__';
  if (scriptPath) vars.__file__ = scriptPath;

  const nextVfs = cloneVfs(vfs);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const rawLines = code.replace(/\r\n/g, '\n').split('\n');
  const funcs: Record<string, PyFuncDef> = {};

  const execBlock = (lines: string[]) => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('import ') || trimmed.startsWith('from ')) continue;

      const defMatch = trimmed.match(/^def\s+([A-Za-z_][A-Za-z0-9_]*)\(([^)]*)\)\s*:$/);
      if (defMatch) {
        const { body, lastIdx } = collectIndentedBlock(lines, i);
        funcs[defMatch[1]] = {
          params: defMatch[2]
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean),
          body
        };
        i = lastIdx;
        continue;
      }

      const ifMatch = trimmed.match(/^if\s+(.+):$/);
      if (ifMatch) {
        const condExpr = ifMatch[1].trim();
        const { body, lastIdx } = collectIndentedBlock(lines, i);
        i = lastIdx;
        const isMainCheck = /__name__\s*==\s*['"]__main__['"]/.test(condExpr);
        const condPass = isMainCheck ? true : Boolean(evalPythonExprFallback(condExpr, vars, nextVfs, cwd));
        if (condPass) {
          execBlock(body);
        } else if (i + 1 < lines.length && lines[i + 1].trim() === 'else:') {
          const elseBlk = collectIndentedBlock(lines, i + 1);
          i = elseBlk.lastIdx;
          execBlock(elseBlk.body);
        }
        continue;
      }

      const makedirsMatch = trimmed.match(/^os\.makedirs\((.+)\)$/);
      if (makedirsMatch) {
        const mArgs = splitArgsTopLevel(makedirsMatch[1]);
        const target = String(evalPythonExprFallback(mArgs[0], vars, nextVfs, cwd));
        const abs = resolveAbsPath(cwd, target, DEFAULT_HOME);
        const parts = abs.split('/').filter(Boolean);
        let cur: VfsNode = nextVfs;
        for (const p of parts) {
          if (!cur.children) cur.children = {};
          if (!cur.children[p]) {
            cur.children[p] = {
              name: p,
              type: 'dir',
              perms: 'drwxr-xr-x',
              owner: 'nexos',
              group: 'nexos',
              size: 4096,
              mtime: 'Dec 06 22:45',
              children: {}
            };
          }
          cur = cur.children[p];
        }
        continue;
      }

      const withOpenMatch = trimmed.match(
        /^with\s+open\(([^)]+)\)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)\s*:$/
      );
      if (withOpenMatch) {
        const openArgs = splitArgsTopLevel(withOpenMatch[1]);
        const filePath = String(evalPythonExprFallback(openArgs[0] ?? '""', vars, nextVfs, cwd));
        const mode = openArgs[1]
          ? String(evalPythonExprFallback(openArgs[1], vars, nextVfs, cwd))
          : 'r';
        const handleVar = withOpenMatch[2];
        const abs = resolveAbsPath(cwd, filePath, DEFAULT_HOME);
        if (mode.startsWith('r')) {
          const node = getNodeAt(nextVfs, abs);
          if (!node || node.type === 'dir') {
            throw new Error(`FileNotFoundError: [Errno 2] No such file or directory: '${filePath}'`);
          }
          vars[handleVar] = node.content ?? '';
        } else if (mode.startsWith('w')) {
          writeVfsFile(nextVfs, abs, '', false);
        }

        const { body, lastIdx } = collectIndentedBlock(lines, i);
        i = lastIdx;
        for (const bLine of body) {
          const bt = bLine.trim();
          const writeMatch = bt.match(new RegExp(`^${handleVar}\\.write\\((.+)\\)$`));
          if (writeMatch) {
            const payload = String(evalPythonExprFallback(writeMatch[1], vars, nextVfs, cwd));
            writeVfsFile(nextVfs, abs, payload, true);
            continue;
          }
          const jsonDumpMatch = bt.match(new RegExp(`^json\\.dump\\((.+),\\s*${handleVar}(?:,.+)?\\)$`));
          if (jsonDumpMatch) {
            const obj = evalPythonExprFallback(jsonDumpMatch[1], vars, nextVfs, cwd);
            writeVfsFile(nextVfs, abs, `${JSON.stringify(obj, null, 2)}\n`, false);
            continue;
          }
          execBlock([bLine]);
        }
        continue;
      }

      const forRangeMatch = trimmed.match(
        /^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+range\(([^)]+)\)\s*:$/
      );
      if (forRangeMatch) {
        const loopVar = forRangeMatch[1];
        const rArgs = splitArgsTopLevel(forRangeMatch[2]).map((a) =>
          Number(evalPythonExprFallback(a, vars, nextVfs, cwd))
        );
        const start = rArgs.length >= 2 ? rArgs[0] : 0;
        const stop = rArgs.length >= 2 ? rArgs[1] : rArgs[0];
        const step = rArgs.length >= 3 ? rArgs[2] : 1;
        const { body, lastIdx } = collectIndentedBlock(lines, i);
        i = lastIdx;
        for (let k = start; step > 0 ? k < stop : k > stop; k += step) {
          vars[loopVar] = k;
          execBlock(body);
        }
        continue;
      }

      const forIterMatch = trimmed.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+)\s*:$/);
      if (forIterMatch) {
        const loopVar = forIterMatch[1];
        const iterVal = evalPythonExprFallback(forIterMatch[2], vars, nextVfs, cwd);
        const { body, lastIdx } = collectIndentedBlock(lines, i);
        i = lastIdx;
        if (Array.isArray(iterVal)) {
          for (const item of iterVal) {
            vars[loopVar] = item;
            execBlock(body);
          }
        }
        continue;
      }

      const printMatch = trimmed.match(/^print\((.*)\)$/);
      if (printMatch) {
        const args = splitArgsTopLevel(printMatch[1]);
        const rendered = args
          .map((a) => {
            const val = evalPythonExprFallback(a, vars, nextVfs, cwd);
            if (Array.isArray(val) || (val && typeof val === 'object')) return JSON.stringify(val);
            return val === null ? 'None' : String(val);
          })
          .join(' ');
        const linesOut = rendered.split('\n');
        stdout.push(...linesOut);
        linesOut.forEach((l) => onStdout?.(l));
        continue;
      }

      const pathWriteMatch = trimmed.match(/^Path\((.+)\)\.write_text\((.+)\)$/);
      if (pathWriteMatch) {
        const p = String(evalPythonExprFallback(pathWriteMatch[1], vars, nextVfs, cwd));
        const payload = String(evalPythonExprFallback(pathWriteMatch[2], vars, nextVfs, cwd));
        writeVfsFile(nextVfs, resolveAbsPath(cwd, p, DEFAULT_HOME), payload, false);
        continue;
      }

      const inlineWrite = trimmed.match(/^open\(([^)]+)\)\.write\((.+)\)$/);
      if (inlineWrite) {
        const openArgs = splitArgsTopLevel(inlineWrite[1]);
        const filePath = String(evalPythonExprFallback(openArgs[0] ?? '""', vars, nextVfs, cwd));
        const mode = openArgs[1]
          ? String(evalPythonExprFallback(openArgs[1], vars, nextVfs, cwd))
          : 'w';
        const payload = String(evalPythonExprFallback(inlineWrite[2], vars, nextVfs, cwd));
        writeVfsFile(nextVfs, resolveAbsPath(cwd, filePath, DEFAULT_HOME), payload, mode.startsWith('a'));
        continue;
      }

      const callMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\((.*)\)$/);
      if (callMatch && funcs[callMatch[1]]) {
        const def = funcs[callMatch[1]];
        const callArgs = callMatch[2]
          ? splitArgsTopLevel(callMatch[2]).map((a) => evalPythonExprFallback(a, vars, nextVfs, cwd))
          : [];
        def.params.forEach((p, idx) => {
          vars[p] = callArgs[idx];
        });
        execBlock(def.body);
        continue;
      }

      const osSysMatch = trimmed.match(/^os\.system\((.+)\)$/);
      if (osSysMatch) {
        const cmdText = String(evalPythonExprFallback(osSysMatch[1], vars, nextVfs, cwd));
        const hostRes = executeVirtualHostCommandFromPython(
          cmdText,
          cwd,
          nextVfs,
          INITIAL_ENV,
          INITIAL_PROCESSES,
          BASE_INSTALLED_PACKAGES
        );
        if (hostRes.handled) {
          if (hostRes.stdout) {
            const ls = hostRes.stdout.trimEnd().split('\n');
            stdout.push(...ls);
            ls.forEach((l) => onStdout?.(l));
          }
          if (hostRes.stderr) {
            const es = hostRes.stderr.trimEnd().split('\n');
            stderr.push(...es);
            es.forEach((l) => onStderr?.(l));
          }
          if (hostRes.nextVfs) {
            Object.assign(nextVfs, hostRes.nextVfs);
          }
        }
        continue;
      }

      const subRunMatch = trimmed.match(/^(?:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)?subprocess\.run\((.+)\)$/);
      if (subRunMatch) {
        const sArgs = splitArgsTopLevel(subRunMatch[2]);
        const firstArg = evalPythonExprFallback(sArgs[0] ?? '""', vars, nextVfs, cwd);
        const cmdText = Array.isArray(firstArg) ? firstArg.map(String).join(' ') : String(firstArg);
        const hostRes = executeVirtualHostCommandFromPython(
          cmdText,
          cwd,
          nextVfs,
          INITIAL_ENV,
          INITIAL_PROCESSES,
          BASE_INSTALLED_PACKAGES
        );
        if (hostRes.handled) {
          if (hostRes.nextVfs) {
            Object.assign(nextVfs, hostRes.nextVfs);
          }
          if (subRunMatch[1]) {
            vars[subRunMatch[1]] = {
              returncode: hostRes.returncode,
              stdout: hostRes.stdout,
              stderr: hostRes.stderr
            };
          } else {
            if (hostRes.stdout) {
              const ls = hostRes.stdout.trimEnd().split('\n');
              stdout.push(...ls);
              ls.forEach((l) => onStdout?.(l));
            }
            if (hostRes.stderr) {
              const es = hostRes.stderr.trimEnd().split('\n');
              stderr.push(...es);
              es.forEach((l) => onStderr?.(l));
            }
          }
        }
        continue;
      }

      const assignMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
      if (assignMatch && !trimmed.includes('==')) {
        vars[assignMatch[1]] = evalPythonExprFallback(assignMatch[2], vars, nextVfs, cwd);
        continue;
      }

      if (isRepl) {
        const val = evalPythonExprFallback(trimmed, vars, nextVfs, cwd);
        if (val !== undefined && val !== null) {
          const lineStr =
            typeof val === 'string'
              ? `'${val}'`
              : Array.isArray(val) || typeof val === 'object'
                ? JSON.stringify(val)
                : String(val);
          stdout.push(lineStr);
          onStdout?.(lineStr);
        }
      }
    }
  };

  try {
    execBlock(rawLines);
    return { stdout, stderr, nextVfs, exitCode: 0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stderr.push(msg);
    onStderr?.(msg);
    return { stdout, stderr, nextVfs, exitCode: 1 };
  }
}
