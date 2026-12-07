import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, FileCode2, Save, X } from 'lucide-react';

export interface EditorLaunchConfig {
  editor: 'nano' | 'vim';
  filename: string;
  absPath: string;
  initialContent: string;
  isNewFile: boolean;
}

interface TerminalCodeEditorModalProps {
  config: EditorLaunchConfig | null;
  onSave: (absPath: string, content: string) => void;
  onSaveAndExit: (absPath: string, filename: string, content: string) => void;
  onCancel: () => void;
}

export function TerminalCodeEditorModal({
  config,
  onSave,
  onSaveAndExit,
  onCancel
}: TerminalCodeEditorModalProps) {
  const [content, setContent] = useState<string>('');
  const [savedContent, setSavedContent] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({
    line: 1,
    col: 1
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!config) return;
    setContent(config.initialContent);
    setSavedContent(config.initialContent);
    setStatusBanner(
      config.isNewFile ? `[ New File: ${config.filename} ]` : null
    );
    setCursorPos({ line: 1, col: 1 });

    const focusTimer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 30);

    return () => {
      window.clearTimeout(focusTimer);
      if (statusTimerRef.current) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, [config]);

  const isModified = content !== savedContent;

  const lineCount = useMemo(
    () => Math.max(1, content.split('\n').length),
    [content]
  );

  const handleSaveOnly = useCallback(() => {
    if (!config) return;
    onSave(config.absPath, content);
    setSavedContent(content);
    setStatusBanner(`[ Wrote ${lineCount} lines · ${content.length} B ]`);
    if (statusTimerRef.current) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusBanner(null);
    }, 2400);
  }, [config, content, lineCount, onSave]);

  const handleSaveAndExitClick = useCallback(() => {
    if (!config) return;
    onSaveAndExit(config.absPath, config.filename, content);
  }, [config, content, onSaveAndExit]);

  useEffect(() => {
    if (!config) return;

    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'o' || e.key.toLowerCase() === 's')) {
        e.preventDefault();
        handleSaveOnly();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        handleSaveAndExitClick();
      }
    };

    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, [config, handleSaveAndExitClick, handleSaveOnly, onCancel]);

  if (!config) return null;

  const updateCursorFromSelection = (el: HTMLTextAreaElement) => {
    const upto = el.value.slice(0, el.selectionStart ?? 0);
    const split = upto.split('\n');
    setCursorPos({
      line: split.length,
      col: (split[split.length - 1]?.length ?? 0) + 1
    });
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      const nextValue = `${content.slice(0, start)}    ${content.slice(end)}`;
      setContent(nextValue);
      window.requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 4;
          textareaRef.current.selectionEnd = start + 4;
          updateCursorFromSelection(textareaRef.current);
        }
      });
    }
  };

  const handleScrollSync = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const headerTitle =
    config.editor === 'nano'
      ? `GNU nano 7.2 — File: ${config.filename}`
      : `NexOS vim 9.1 — File: ${config.filename}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6 eink:bg-[#141413]/40 eink:backdrop-blur-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nexos-editor-title"
      onClick={onCancel}
    >
      <div
        className="flex h-[82vh] max-h-[680px] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-cyan-500/40 bg-[#0B1120] shadow-2xl eink:border-[1.5px] eink:border-[#141413] eink:bg-[#F6F6F2] eink:shadow-[4px_4px_0px_#141413]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Editor Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#080D1A] px-4 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <FileCode2 className="h-4 w-4 text-cyan-400 shrink-0 eink:text-[#141413]" aria-hidden="true" />
            <h3
              id="nexos-editor-title"
              className="font-mono text-xs font-semibold text-slate-100 sm:text-sm truncate eink:text-[#141413]"
            >
              {headerTitle}
            </h3>
            {isModified && (
              <span className="rounded border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300 eink:border-[#141413] eink:bg-[#141413] eink:text-[#F6F6F2]">
                [Modified]
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden font-mono text-[11px] text-slate-400 sm:inline eink:text-[#4E4E4A]">
              {config.absPath}
            </span>
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close editor"
              className="rounded-md border border-white/[0.08] bg-white/[0.03] p-1 text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-100 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Line-Numbered Monospace Code Editor */}
        <div className="relative flex min-h-0 flex-1 bg-[#070B14] eink:bg-[#E5E5DF]">
          {/* Line Numbers Gutter */}
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="select-none overflow-hidden border-r border-white/[0.06] bg-[#060911] py-4 pr-3 pl-3 text-right font-mono text-xs leading-6 text-slate-500 tabular-nums sm:text-[13px] eink:border-[rgba(20,20,19,0.2)] eink:bg-[#E1E1DC] eink:text-[#4E4E4A]"
            style={{ minWidth: '3.25rem' }}
          >
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>

          {/* Code Textarea */}
          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              updateCursorFromSelection(e.currentTarget);
            }}
            onClick={(e) => updateCursorFromSelection(e.currentTarget)}
            onKeyUp={(e) => updateCursorFromSelection(e.currentTarget)}
            onKeyDown={handleTextareaKeyDown}
            onScroll={handleScrollSync}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            aria-label={`Code editor buffer for ${config.filename}`}
            className="h-full w-full resize-none bg-transparent p-4 font-mono text-xs leading-6 text-slate-100 placeholder:text-slate-600 focus:outline-none sm:text-[13px] eink:text-[#141413] eink:placeholder:text-[#4E4E4A]"
          />
        </div>

        {/* Status Feedback Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-[#080D1A] px-4 py-1.5 font-mono text-[11px] eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <span className="text-emerald-300 eink:font-semibold eink:text-[#141413]">
            {statusBanner ?? 'NexFS Ring 3 Buffer · Tab inserts 4 spaces'}
          </span>
          <span className="text-slate-400 tabular-nums eink:text-[#4E4E4A]">
            Ln {cursorPos.line}, Col {cursorPos.col} · {lineCount} lines · {content.length} B
          </span>
        </div>

        {/* Bottom Shortcut Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#090F1E] px-4 py-2.5 eink:border-[rgba(20,20,19,0.22)] eink:bg-[#E1E1DC]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSaveOnly}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-1.5 font-mono text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/25 whitespace-nowrap shrink-0 cursor-pointer eink:border-[#141413] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:bg-[#ECECE8]"
            >
              <Save className="h-3.5 w-3.5 text-cyan-300 eink:text-[#141413]" aria-hidden="true" />
              <span>Save (Ctrl+O)</span>
            </button>

            <button
              type="button"
              onClick={handleSaveAndExitClick}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 font-mono text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 whitespace-nowrap shrink-0 cursor-pointer eink:bg-[#141413] eink:text-[#F6F6F2] eink:hover:bg-[#2A2A28]"
            >
              <Check className="h-3.5 w-3.5 eink:text-[#F6F6F2]" aria-hidden="true" />
              <span>Save &amp; Exit (Ctrl+X)</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] px-3 py-1.5 font-mono text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white whitespace-nowrap shrink-0 cursor-pointer eink:border-[rgba(20,20,19,0.3)] eink:bg-[#F6F6F2] eink:text-[#141413] eink:hover:border-[#141413] eink:hover:bg-[#ECECE8]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cancel (Esc)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
