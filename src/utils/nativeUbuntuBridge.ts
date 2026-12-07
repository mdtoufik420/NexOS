export type BridgeStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface BridgeHelloInfo {
  hostname: string;
  system: string;
  release: string;
  cwd: string;
  pythonVersion: string;
}

export interface BridgeExecResult {
  id: string;
  stdout: string;
  stderr: string;
  returncode: number;
  cwd: string;
  updatedFiles?: Record<string, string>;
}

/**
 * Zero-dependency Python 3 stdlib WebSocket bridge (RFC 6455 compliant) that binds
 * to ws://127.0.0.1:8765 on a real Ubuntu/WSL/VirtualBox machine and executes shell
 * commands inside the local kernel while syncing generated text/json/csv/log outputs back.
 */
const PYTHON_BRIDGE_SCRIPT = [
  'import asyncio,base64,hashlib,json,os,platform,struct,subprocess,time',
  'G="258EAFA5-E914-47DA-95CA-C5AB0DC85B11"',
  'C=os.getcwd()',
  'async def rx(r):',
  ' h=await r.readexactly(2);op=h[0]&15;m=h[1]&128;ln=h[1]&127',
  ' if ln==126: ln=struct.unpack("!H",await r.readexactly(2))[0]',
  ' elif ln==127: ln=struct.unpack("!Q",await r.readexactly(8))[0]',
  ' mk=await r.readexactly(4) if m else b""',
  ' pl=bytearray(await r.readexactly(ln))',
  ' if m:',
  '  for i in range(ln): pl[i]^=mk[i%4]',
  ' return op,bytes(pl)',
  'def tx(w,txt,op=1):',
  ' b=txt.encode() if isinstance(txt,str) else txt;n=len(b)',
  ' hd=bytearray([128|op])',
  ' if n<126: hd.append(n)',
  ' elif n<65536: hd.extend([126])+struct.pack("!H",n)',
  ' else: hd.extend([127])+struct.pack("!Q",n)',
  ' w.write(bytes(hd)+b)',
  'def scan(wd):',
  ' out={}',
  ' for rt,_,fs in os.walk(wd):',
  '  if any(s in rt for s in ("/.git","/node_modules","/__pycache__")): continue',
  '  for f in fs:',
  '   if f.endswith((".json",".csv",".log",".txt",".py",".fio",".sh")) and not f.startswith("."):',
  '    p=os.path.join(rt,f)',
  '    try:',
  '     if os.path.getsize(p)<=524288: out[os.path.relpath(p,wd)]=open(p,"r",errors="replace").read()',
  '    except Exception: pass',
  ' return out',
  'async def hnd(r,w):',
  ' global C',
  ' req=await r.readuntil(b"\\r\\n\\r\\n")',
  ' ks=[l.split(":",1)[1].strip() for l in req.decode(errors="ignore").split("\\r\\n") if l.lower().startswith("sec-websocket-key:")]',
  ' if not ks: w.close();return',
  ' acc=base64.b64encode(hashlib.sha1((ks[0]+G).encode()).digest()).decode()',
  ' w.write(f"HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: {acc}\\r\\n\\r\\n".encode())',
  ' await w.drain()',
  ' tx(w,json.dumps({"type":"hello","hostname":platform.node(),"system":platform.system(),"release":platform.release(),"cwd":C,"pythonVersion":platform.python_version()}))',
  ' await w.drain()',
  ' try:',
  '  while True:',
  '   op,pl=await rx(r)',
  '   if op==8: break',
  '   if op==9: tx(w,pl,10);await w.drain();continue',
  '   if op!=1: continue',
  '   m=json.loads(pl.decode())',
  '   if m.get("type")=="sync":',
  '    for rel,cnt in m.get("files",{}).items():',
  '     dst=os.path.normpath(os.path.join(C,rel.lstrip("/")))',
  '     os.makedirs(os.path.dirname(dst),exist_ok=True)',
  '     open(dst,"w").write(cnt)',
  '    tx(w,json.dumps({"type":"synced","count":len(m.get("files",{}))}));await w.drain()',
  '   elif m.get("type")=="exec":',
  '    wd=m.get("cwd") or C',
  '    if not os.path.isdir(wd): wd=C',
  '    cmd=m.get("command","")',
  '    if cmd.startswith("cd "):',
  '     tgt=os.path.expanduser(cmd[3:].strip() or "~")',
  '     nd=os.path.normpath(tgt if os.path.isabs(tgt) else os.path.join(wd,tgt))',
  '     if os.path.isdir(nd): wd=nd;rc,out,err=0,"",""',
  '     else: rc,out,err=1,"",f"bash: cd: {tgt}: No such file or directory\\n"',
  '     files={}',
  '    else:',
  '     t0=time.time()',
  '     p=subprocess.run(cmd,shell=True,cwd=wd,capture_output=True,text=True)',
  '     rc,out,err=p.returncode,p.stdout,p.stderr',
  '     files=scan(wd) if time.time()-t0>=0 else {}',
  '    C=wd',
  '    tx(w,json.dumps({"type":"result","id":m.get("id",""),"stdout":out,"stderr":err,"returncode":rc,"cwd":wd,"updatedFiles":files}))',
  '    await w.drain()',
  ' except Exception: pass',
  ' finally: w.close()',
  'async def main():',
  ' s=await asyncio.start_server(hnd,"127.0.0.1",8765)',
  ' print("NexOS Native Ubuntu Bridge listening on ws://127.0.0.1:8765 cwd="+C,flush=True)',
  ' async with s: await s.serve_forever()',
  'asyncio.run(main())'
].join('\n');

export const PYTHON_WS_BRIDGE_COMMAND = `python3 - <<'PY'\n${PYTHON_BRIDGE_SCRIPT}\nPY`;

export class NativeUbuntuBridgeClient {
  private ws: WebSocket | null = null;
  private status: BridgeStatus = 'disconnected';
  private pending = new Map<
    string,
    {
      resolve: (res: BridgeExecResult) => void;
      reject: (err: Error) => void;
      timer: number;
    }
  >();

  onStatusChange?: (status: BridgeStatus, detail?: string) => void;
  onHello?: (info: BridgeHelloInfo) => void;

  getStatus(): BridgeStatus {
    return this.status;
  }

  private setStatus(next: BridgeStatus, detail?: string) {
    this.status = next;
    this.onStatusChange?.(next, detail);
  }

  connect(url = 'ws://localhost:8765'): Promise<BridgeHelloInfo> {
    this.disconnect();
    this.setStatus('connecting');

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      const connectTimer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          this.setStatus('error', 'Connection timed out (ensure Ubuntu bridge is running locally)');
          reject(new Error('WebSocket bridge connection timed out'));
        }
      }, 4500);

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (data.type === 'hello') {
            window.clearTimeout(connectTimer);
            const info: BridgeHelloInfo = {
              hostname: String(data.hostname ?? 'ubuntu-host'),
              system: String(data.system ?? 'Linux'),
              release: String(data.release ?? '6.8.0-generic'),
              cwd: String(data.cwd ?? '/home/ubuntu'),
              pythonVersion: String(data.pythonVersion ?? '3.12')
            };
            this.setStatus('connected', `${info.hostname} · ${info.system} ${info.release}`);
            this.onHello?.(info);
            if (!settled) {
              settled = true;
              resolve(info);
            }
            return;
          }

          if (data.type === 'result') {
            const id = String(data.id ?? '');
            const waiter = this.pending.get(id);
            if (waiter) {
              window.clearTimeout(waiter.timer);
              this.pending.delete(id);
              waiter.resolve({
                id,
                stdout: String(data.stdout ?? ''),
                stderr: String(data.stderr ?? ''),
                returncode: Number(data.returncode ?? 0),
                cwd: String(data.cwd ?? ''),
                updatedFiles:
                  data.updatedFiles && typeof data.updatedFiles === 'object'
                    ? (data.updatedFiles as Record<string, string>)
                    : undefined
              });
            }
          }
        } catch {
          // Ignore malformed non-JSON messages
        }
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimer);
        if (!settled) {
          settled = true;
          this.setStatus(
            'error',
            `Unable to reach ${url}. Start the Python bridge on your Ubuntu host first.`
          );
          reject(new Error(`Unable to connect to ${url}`));
        } else {
          this.setStatus('error', 'Native bridge WebSocket error');
        }
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimer);
        for (const [id, waiter] of this.pending.entries()) {
          window.clearTimeout(waiter.timer);
          waiter.reject(new Error('Native Ubuntu bridge connection closed'));
          this.pending.delete(id);
        }
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!settled) {
          settled = true;
          this.setStatus('error', `WebSocket closed before handshake completed (${url})`);
          reject(new Error('WebSocket closed before handshake'));
        } else if (this.status === 'connected' || this.status === 'connecting') {
          this.setStatus('disconnected');
        }
      };
    });
  }

  disconnect() {
    for (const [id, waiter] of this.pending.entries()) {
      window.clearTimeout(waiter.timer);
      waiter.reject(new Error('Disconnected from Native Ubuntu Bridge'));
      this.pending.delete(id);
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.setStatus('disconnected');
  }

  syncFiles(files: Record<string, string>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'sync', files }));
  }

  execCommand(command: string, cwd?: string, timeoutMs = 120000): Promise<BridgeExecResult> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Native Ubuntu Bridge is not connected'));
    }
    const id = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bridge command timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws?.send(JSON.stringify({ type: 'exec', id, command, cwd }));
    });
  }
}
