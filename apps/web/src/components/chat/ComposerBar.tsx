import { useEffect, useMemo, useState } from 'react';
import { FileText, ImagePlus, Loader2, Send, SlidersHorizontal, Square, X } from 'lucide-react';
import type { AttachmentRef } from '@pocket-deck/shared';
import { filterSlashCommands, type SlashCommandDef } from '../../lib/slash-commands';

export interface ComposerBarProps {
  promptText: string;
  setPromptText: (v: string) => void;
  attachments: AttachmentRef[];
  attachmentPreviews: Record<string, string>;
  removeAttachment: (index: number) => void;
  uploadingCount: number;
  sending: boolean;
  isRunning: boolean;
  allowSendWhileRunning?: boolean;
  error: string | null;
  engine?: string;
  placeholder?: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onPickFiles: () => void;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onUploadFiles?: (files: File[]) => void;
  onSelectSlashCommand?: (cmd: SlashCommandDef) => void;
  onOpenTools?: () => void;
  onSend: () => void;
  onAbort: () => void;
}

export function ComposerBar({
  promptText,
  setPromptText,
  attachments,
  attachmentPreviews,
  removeAttachment,
  uploadingCount,
  sending,
  isRunning,
  allowSendWhileRunning = false,
  error,
  engine,
  placeholder = '输入指令或 / 唤起命令…',
  textareaRef,
  fileInputRef,
  onPickFiles,
  onFileChange,
  onUploadFiles,
  onSelectSlashCommand,
  onOpenTools,
  onSend,
  onAbort,
}: ComposerBarProps) {
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const slashItems = useMemo(
    () => (onSelectSlashCommand ? filterSlashCommands(engine, promptText) : []),
    [engine, promptText, onSelectSlashCommand],
  );
  const slashOpen = slashItems.length > 0 && slashDismissedFor !== promptText;

  useEffect(() => {
    setSlashIndex(0);
    if (slashDismissedFor !== null && slashDismissedFor !== promptText) {
      setSlashDismissedFor(null);
    }
  }, [promptText, slashDismissedFor]);

  const hasDraft = Boolean(promptText.trim() || attachments.length > 0);
  const showAbortButton =
    isRunning && (!allowSendWhileRunning || (!hasDraft && !sending && uploadingCount === 0));

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const cd = e.clipboardData;
    if (!cd || !onUploadFiles) return;
    const pastedFiles: File[] = [];
    const seen = new Set<string>();
    const pushFile = (rawFile: File | null) => {
      if (!rawFile) return;
      const mime = rawFile.type || 'image/png';
      const rawExt = mime.includes('/') ? (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') : 'bin';
      const ext = rawExt === 'jpeg' ? 'jpg' : rawExt || 'png';
      const hasDistinctName = Boolean(
        rawFile.name && rawFile.name !== 'image.png' && rawFile.name !== 'blob',
      );
      const name = hasDistinctName
        ? rawFile.name
        : `screenshot-${Date.now()}-${pastedFiles.length + 1}.${ext}`;
      const key = `${rawFile.size}:${mime}:${rawFile.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      const file =
        rawFile.name === name
          ? rawFile
          : new File([rawFile], name, { type: mime, lastModified: rawFile.lastModified || Date.now() });
      pastedFiles.push(file);
    };

    if (cd.items && cd.items.length > 0) {
      for (const item of Array.from(cd.items)) {
        if (item.kind === 'file') {
          pushFile(item.getAsFile());
        }
      }
    }
    if (pastedFiles.length === 0 && cd.files && cd.files.length > 0) {
      for (const file of Array.from(cd.files)) {
        pushFile(file);
      }
    }

    if (pastedFiles.length > 0) {
      const plainText = cd.getData('text/plain');
      if (!plainText) {
        e.preventDefault();
      }
      onUploadFiles(pastedFiles);
    }
  };

  return (
    <div
      className="pd-bar shrink-0 border-t px-2.5 py-2 md:border-t-0 md:bg-transparent md:px-6 md:pt-1 md:pb-3"
      onDragOver={(e) => {
        if (onUploadFiles && e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (!onUploadFiles) return;
        const dropped = Array.from(e.dataTransfer?.files ?? []);
        if (dropped.length > 0) {
          e.preventDefault();
          onUploadFiles(dropped);
        }
      }}
    >
      <div className="relative mx-auto w-full max-w-3xl">
        {/* Slash Command & Settings Autocomplete Popover */}
        {slashOpen && (
          <div
            className="pd-surface scrollbar-thin mb-2 max-h-60 overflow-y-auto rounded-2xl p-1.5 shadow-lg"
            role="listbox"
            aria-label="斜杠命令与设置"
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] text-[var(--secondary)]">
              <span>斜杠命令 · {engine || 'agent'}</span>
              <span className="font-mono text-[10px] opacity-75">点击或回车执行</span>
            </div>
            <div className="space-y-0.5">
              {slashItems.map((item, idx) => {
                const active = idx === slashIndex;
                return (
                  <div
                    key={item.command}
                    className="flex items-center gap-1 rounded-xl transition"
                    style={active ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIndex(idx)}
                      onClick={() => onSelectSlashCommand?.(item)}
                      className="flex min-h-[38px] min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left active:opacity-75"
                    >
                      <span
                        className="shrink-0 font-mono text-xs font-semibold"
                        style={{
                          color: item.category === 'settings' || active ? 'var(--accent)' : 'var(--primary)',
                        }}
                      >
                        {item.command}
                      </span>
                      <span className="shrink-0 rounded-full bg-[var(--code-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--secondary)]">
                        {item.label}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--secondary)]">
                        {item.description}
                      </span>
                    </button>
                    {!item.takesArgs && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setPromptText(`${item.command} `);
                          setTimeout(() => textareaRef.current?.focus(), 20);
                        }}
                        className="mr-1.5 shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] text-[var(--secondary)] active:bg-[var(--code-bg)]"
                        title="仅填入输入框，不立即发送"
                      >
                        填入
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div
            className="mb-2 rounded-xl px-3 py-1.5 text-xs"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            {error}
          </div>
        )}

        {(attachments.length > 0 || uploadingCount > 0) && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((att, idx) => {
              const thumb = attachmentPreviews[att.path];
              return (
                <span
                  key={`${att.path}_${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--entry)] px-2 py-1 font-mono text-[11px] text-[var(--content)]"
                >
                  {thumb ? (
                    <img src={thumb} alt={att.name} className="h-7 w-7 rounded-md object-cover" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  )}
                  <span className="max-w-[130px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(idx)}
                    className="text-[var(--secondary)] active:text-[var(--danger)]"
                    aria-label="移除附件"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}
            {uploadingCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--entry)] px-2 py-1 text-[11px] text-[var(--secondary)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                上传中 ({uploadingCount})
              </span>
            )}
          </div>
        )}

        <div className="flex items-end gap-1 rounded-2xl border border-[var(--border)] bg-[var(--entry)] p-1 md:p-1.5 md:shadow-sm">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,*/*"
            multiple
            onChange={onFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={onPickFiles}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
            title="上传图片或文件"
            aria-label="上传图片或文件"
          >
            <ImagePlus className="h-[18px] w-[18px]" />
          </button>

          {onOpenTools && (
            <button
              type="button"
              onClick={onOpenTools}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              title="快捷工具与权限规则"
              aria-label="快捷工具"
            >
              <SlidersHorizontal className="h-[17px] w-[17px]" />
            </button>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            onPaste={handlePaste}
            enterKeyHint="send"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (slashOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % slashItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissedFor(promptText);
                  return;
                }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  const picked = slashItems[slashIndex];
                  if (picked) {
                    setPromptText(`${picked.command} `);
                  }
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  const picked = slashItems[slashIndex];
                  if (picked) {
                    onSelectSlashCommand?.(picked);
                  }
                  return;
                }
              }
              if (e.key !== 'Enter') return;
              // Shift+Enter inserts a newline; plain Enter or Ctrl/Cmd+Enter sends
              if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
              e.preventDefault();
              if ((isRunning && !allowSendWhileRunning) || sending || uploadingCount > 0) return;
              if (!promptText.trim() && attachments.length === 0) return;
              onSend();
            }}
            placeholder={placeholder}
            className="max-h-[130px] min-h-[36px] min-w-0 flex-1 resize-none bg-transparent px-1.5 py-2 text-sm leading-5 text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
          />

          {showAbortButton ? (
            <button
              type="button"
              onClick={onAbort}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--entry)] active:opacity-85"
              style={{ backgroundColor: 'var(--danger)' }}
              title={allowSendWhileRunning ? '中断 (Esc)' : '中断'}
              aria-label="中断"
            >
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={sending || uploadingCount > 0 || (!promptText.trim() && attachments.length === 0)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--entry)] active:opacity-85 disabled:bg-[var(--code-bg)] disabled:text-[var(--secondary)]"
              title="发送"
              aria-label="发送"
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
