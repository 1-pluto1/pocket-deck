import type { AttachmentRef, HerdrAgentInfo } from '@pocket-deck/shared';
import {
  ArrowLeft,
  Clock,
  FileText,
  FolderGit2,
  Image as ImageIcon,
  Loader2,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { useCallback, useState } from 'react';
import type { AgentChoicePrompt } from '../../lib/agent-choice';
import type { PocketDeckApi } from '../../lib/api';
import type { TimelineItem } from '../../lib/chat-reducer';
import type { SlashCommandDef } from '../../lib/slash-commands';
import { AgentChoiceModal } from '../AgentChoiceModal';
import { TimelineView } from '../TimelineView';
import { ConversationNoticePills, ScrollToBottomPill } from './ChatTimelineChrome';
import { type ChatToolsInitialView, ChatToolsSheet } from './ChatToolsSheet';
import { ComposerBar } from './ComposerBar';
import { ModelPickerModal } from './ModelPickerModal';
import type { LocalConversationNotice, QueuedHerdrMessage, StoredModelSelection } from './types';

export interface HerdrChatViewProps {
  api: PocketDeckApi;
  target: string;
  agent: HerdrAgentInfo | undefined;
  items: TimelineItem[];
  loading: boolean;
  hasMoreHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
  screenText?: string;
  notices: LocalConversationNotice[];
  onDismissNotice?: (id: string) => void;
  queuedMessages?: QueuedHerdrMessage[];
  onRetryQueuedMessage?: (id: string) => void;
  onRemoveQueuedMessage?: (id: string) => void;
  onRecallQueuedMessage?: (id: string) => void;
  currentSelectedModel?: StoredModelSelection;
  activeCwdDirtyCount: number | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  stickToBottom: boolean;
  onScroll: () => void;
  onTouchStart: (e: React.TouchEvent<HTMLDivElement>) => void;
  onTouchMove: (e: React.TouchEvent<HTMLDivElement>) => void;
  onTouchEnd: () => void;
  onWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  onScrollToBottom: () => void;
  promptText: string;
  setPromptText: (v: string) => void;
  attachments: AttachmentRef[];
  attachmentPreviews: Record<string, string>;
  removeAttachment: (index: number) => void;
  uploadingCount: number;
  sending: boolean;
  composerError: string | null;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onUploadFiles: (files: File[]) => void;
  onSelectSlashCommand: (cmd: SlashCommandDef) => void;
  onSend: () => void;
  onInterrupt: () => void;
  toolsSheetOpen: boolean;
  toolsSheetView: ChatToolsInitialView;
  onOpenTools: (view?: ChatToolsInitialView) => void;
  onCloseTools: () => void;
  onRunCompact: () => void;
  onRunClear: () => void;
  onToast?: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
  modelPickerOpen: boolean;
  switchingModelId: string | null;
  customModelInput: string;
  onOpenModelPicker: () => void;
  onChangeCustomModelInput: (value: string) => void;
  onSelectModel: (modelId: string, label?: string) => void;
  onCloseModelPicker: () => void;
  activeChoicePrompt: AgentChoicePrompt | null;
  choiceModalOpen: boolean;
  choiceSubmitting: boolean;
  interactiveMenuActive: boolean;
  onReopenChoiceModal: () => void;
  onChoiceSelectKeys: (keys: string[], label: string) => Promise<void>;
  onChoiceStepKey: (keys: string[]) => Promise<void>;
  onRefreshChoiceScreen: () => Promise<void>;
  onChoiceSubmitCustomText: (focusKeys: string[], text: string) => Promise<void>;
  onChoiceCancel: () => Promise<void>;
  onChoiceDismiss: () => void;
  onChoiceOpenTerminal: () => void;
  onBack: () => void;
  onQuickKeys?: (keys: string[]) => void;
  onOpenWorkspace?: (cwd: string) => void;
  onOpenFileRef?: (filePath: string) => void;
  onOpenTerminal: () => void;
}

const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const BOX_ONLY_LINE_RE = /^[╭╮╰╯┌┐└┘├┤┬┴┼─═━┄┅┈┉│┃║╔╗╚╝╠╣╦╩╬\s]+$/;
const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|heic|heif|svg)$/i;

function isImageAttachment(att: AttachmentRef): boolean {
  return att.mimeType.startsWith('image/') || IMAGE_FILE_EXT_RE.test(att.name || att.path);
}

function QueuedHerdrMessageBubble({
  message,
  resolveImageUrl,
  onOpenFileRef,
  onRetry,
  onRemove,
  onRecall,
}: {
  message: QueuedHerdrMessage;
  resolveImageUrl: (filePath: string) => string | undefined;
  onOpenFileRef?: (filePath: string) => void;
  onRetry?: (id: string) => void;
  onRemove?: (id: string) => void;
  onRecall?: (id: string) => void;
}) {
  const [brokenPaths, setBrokenPaths] = useState<Record<string, true>>({});
  const imageAttachments = (message.attachments ?? []).filter(isImageAttachment);
  const fileAttachments = (message.attachments ?? []).filter((att) => !isImageAttachment(att));
  const hasText = Boolean(message.text.trim());
  const isFailed = message.status === 'failed';

  return (
    <div className="flex flex-col items-end">
      <div
        className={`pd-user-bubble max-w-[86%] px-3.5 py-2 text-[14.5px] leading-relaxed ${
          isFailed ? '' : 'opacity-85'
        }`}
        style={isFailed ? { borderColor: 'var(--danger)' } : undefined}
      >
        {hasText && <div className="whitespace-pre-wrap break-words">{message.text}</div>}
        {imageAttachments.length > 0 && (
          <div className={`${hasText ? 'mt-2' : ''} flex flex-wrap justify-end gap-1.5`}>
            {imageAttachments.map((att, idx) => {
              const key = att.path || att.name;
              const imgUrl = !brokenPaths[key] && att.path ? resolveImageUrl(att.path) : undefined;
              if (imgUrl) {
                const img = (
                  <img
                    src={imgUrl}
                    alt=""
                    loading="lazy"
                    onError={() => setBrokenPaths((prev) => ({ ...prev, [key]: true }))}
                    className="block max-h-44 max-w-[200px] object-cover"
                  />
                );
                if (onOpenFileRef) {
                  return (
                    <button
                      key={`${key}_${idx}`}
                      type="button"
                      onClick={() => onOpenFileRef(att.path)}
                      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--entry)] active:opacity-85"
                      aria-label={att.name || '查看附件'}
                    >
                      {img}
                    </button>
                  );
                }
                return (
                  <div
                    key={`${key}_${idx}`}
                    className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--entry)]"
                  >
                    {img}
                  </div>
                );
              }
              return (
                <span
                  key={`${key}_${idx}`}
                  role="img"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--entry)]/90 text-[var(--accent)]"
                  title={att.name || '附件'}
                  aria-label={att.name || '附件'}
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                </span>
              );
            })}
          </div>
        )}
        {fileAttachments.length > 0 && (
          <div className={`${hasText || imageAttachments.length > 0 ? 'mt-2' : ''} flex flex-wrap gap-1.5`}>
            {fileAttachments.map((att, idx) => (
              <span
                key={`${att.path || att.name}_${idx}`}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--entry)]/90 px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
              >
                <FileText className="h-3 w-3 shrink-0" />
                <span className="max-w-[140px] truncate">{att.name || '文件'}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-1 flex max-w-[86%] items-center justify-end gap-2 pr-1 text-[11px]">
        {message.status === 'sending' && (
          <span className="inline-flex items-center gap-1.5 text-[var(--secondary)]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
            <span>发送中…</span>
          </span>
        )}
        {message.status === 'queued' && (
          <>
            <span className="inline-flex min-w-0 items-center gap-1 text-[var(--secondary)]">
              <Clock className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">已排队 · 当前回复完成后处理</span>
            </span>
            {onRecall && (
              <button
                type="button"
                onClick={() => onRecall(message.id)}
                className="shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[var(--secondary)] active:text-[var(--accent)]"
              >
                撤回编辑
              </button>
            )}
          </>
        )}
        {isFailed && (
          <>
            <span
              className="min-w-0 truncate"
              style={{ color: 'var(--danger)' }}
              title={message.error || '发送失败'}
            >
              {message.error || '发送失败'}
            </span>
            {onRetry && (
              <button
                type="button"
                onClick={() => onRetry(message.id)}
                className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2 py-0.5 font-medium text-[var(--accent)] active:bg-[var(--accent-soft)]"
              >
                重试
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(message.id)}
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[var(--secondary)] active:text-[var(--danger)]"
              >
                移除
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function formatTerminalScreenPreview(raw?: string): string {
  if (!raw) return '';
  const cleaned: string[] = [];
  let prevBlank = false;
  const stripped = raw.replace(ANSI_ESCAPE_RE, '').replace(/\r/g, '');
  for (const rawLine of stripped.split('\n')) {
    let line = rawLine.trimEnd();
    // Wide TUI layouts (e.g. zcode right sidebar) pad lines with 100+ leading spaces;
    // collapse excessive leading padding so mobile doesn't render a blank white box.
    if (/^[ \t]{12,}/.test(line)) {
      line = line.trimStart();
    }
    line = line
      .replace(/^([ \t]*)[│┃║]\s?/, '$1')
      .replace(/\s*[│┃║]\s*$/, '')
      .replace(/([─═━┄┅┈┉]){8,}/g, '$1$1$1$1')
      .trimEnd();
    if (!line.trim() || /[█▓▒░]{3,}/.test(line) || BOX_ONLY_LINE_RE.test(line)) {
      if (cleaned.length > 0 && !prevBlank) {
        cleaned.push('');
        prevBlank = true;
      }
      continue;
    }
    cleaned.push(line);
    prevBlank = false;
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') {
    cleaned.pop();
  }
  return cleaned.slice(-40).join('\n');
}

export function HerdrChatView({
  api,
  target,
  agent,
  items,
  loading,
  hasMoreHistory,
  loadingMoreHistory,
  onLoadMoreHistory,
  screenText,
  notices,
  onDismissNotice,
  queuedMessages,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onRecallQueuedMessage,
  currentSelectedModel,
  activeCwdDirtyCount,
  scrollContainerRef,
  stickToBottom,
  onScroll,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onWheel,
  onScrollToBottom,
  promptText,
  setPromptText,
  attachments,
  attachmentPreviews,
  removeAttachment,
  uploadingCount,
  sending,
  composerError,
  textareaRef,
  fileInputRef,
  onFileChange,
  onUploadFiles,
  onSelectSlashCommand,
  onSend,
  onInterrupt,
  toolsSheetOpen,
  toolsSheetView,
  onOpenTools,
  onCloseTools,
  onRunCompact,
  onRunClear,
  onToast,
  modelPickerOpen,
  switchingModelId,
  customModelInput,
  onOpenModelPicker,
  onChangeCustomModelInput,
  onSelectModel,
  onCloseModelPicker,
  activeChoicePrompt,
  choiceModalOpen,
  choiceSubmitting,
  interactiveMenuActive,
  onReopenChoiceModal,
  onChoiceSelectKeys,
  onChoiceStepKey,
  onRefreshChoiceScreen,
  onChoiceSubmitCustomText,
  onChoiceCancel,
  onChoiceDismiss,
  onChoiceOpenTerminal,
  onBack,
  onQuickKeys,
  onOpenWorkspace,
  onOpenFileRef,
  onOpenTerminal,
}: HerdrChatViewProps) {
  const resolveImageUrl = useCallback(
    (filePath: string): string | undefined => {
      if (!filePath || !filePath.startsWith('/')) return undefined;
      const idx = filePath.lastIndexOf('/');
      if (idx <= 0 || idx === filePath.length - 1) return undefined;
      return api.getRawFileUrl(filePath.slice(0, idx), filePath.slice(idx + 1));
    },
    [api],
  );

  const isBlocked = agent?.agentStatus === 'blocked';
  const isWorking = agent?.agentStatus === 'working';
  const formattedScreen = formatTerminalScreenPreview(screenText);

  return (
    <div className="flex h-full w-full min-w-0 max-w-full flex-col overflow-hidden bg-transparent">
      {/* Pluto Minimal 1-Line Chat Header */}
      <div className="pd-bar shrink-0 border-b px-3 py-2 md:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onBack}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              aria-label="返回"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${isBlocked || isWorking ? 'animate-pulse' : ''}`}
                  style={{
                    backgroundColor: isBlocked ? 'var(--warn)' : isWorking ? 'var(--accent)' : 'var(--ok)',
                  }}
                />
                <span className="font-head truncate text-[16px] font-bold text-[var(--primary)]">
                  {agent?.workspaceLabel || target}
                </span>
                <button
                  type="button"
                  onClick={onOpenModelPicker}
                  className="max-w-[140px] shrink-0 truncate rounded-full px-2 py-0.5 font-mono text-[10px] font-medium active:opacity-75"
                  style={
                    currentSelectedModel
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
                  }
                  title="点击切换模型"
                >
                  {currentSelectedModel?.label || agent?.agent || 'agent'}
                </button>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {agent?.cwd && onOpenWorkspace && (
                <button
                  type="button"
                  onClick={() => onOpenWorkspace(agent.cwd)}
                  className="relative flex h-9 items-center gap-1 rounded-full px-2 text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                  title="查看 Git Diff 与文件"
                  aria-label="查看 Git Diff"
                >
                  <FolderGit2 className="h-4 w-4" />
                  {activeCwdDirtyCount !== null && activeCwdDirtyCount > 0 && (
                    <span
                      className="rounded-full px-1.5 py-0.2 font-mono text-[10px] font-semibold"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      {activeCwdDirtyCount}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2.5 text-xs font-medium text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                title="切换到终端视图"
                aria-label="终端接管"
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                <span>终端</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Transcript Timeline */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={onScroll}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
          onWheel={onWheel}
          className="pd-chat-scroll scrollbar-thin min-h-0 w-full min-w-0 max-w-full flex-1 px-4 py-4 md:px-6 md:py-6"
        >
          <div className="mx-auto w-full min-w-0 max-w-3xl">
            {(loading || !agent) && items.length === 0 && !formattedScreen ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--secondary)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                加载对话中…
              </div>
            ) : items.length > 0 ? (
              <TimelineView
                items={items}
                isActiveStream={Boolean(isWorking)}
                hasMoreHistory={hasMoreHistory}
                loadingMoreHistory={loadingMoreHistory}
                onLoadMoreHistory={onLoadMoreHistory}
                onOpenFileRef={onOpenFileRef}
                resolveImageUrl={resolveImageUrl}
              />
            ) : formattedScreen ? (
              <div className="space-y-3">
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-3.5 shadow-xs">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--secondary)]">
                      <TerminalIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>实时终端输出 · {agent?.agent || 'agent'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenTerminal}
                      className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)] active:opacity-75"
                    >
                      交互终端
                    </button>
                  </div>
                  <pre className="scrollbar-thin max-h-[52dvh] overflow-auto rounded-xl bg-[var(--code-bg)] p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre text-[var(--primary)]">
                    {formattedScreen}
                  </pre>
                  {onQuickKeys && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {[
                        { label: 'Enter', keys: ['enter'] },
                        { label: 'y', keys: ['y', 'enter'] },
                        { label: 'n', keys: ['n', 'enter'] },
                        { label: 'Esc', keys: ['esc'] },
                        { label: 'Ctrl+C', keys: ['ctrl+c'] },
                      ].map((btn) => (
                        <button
                          key={btn.label}
                          type="button"
                          onClick={() => onQuickKeys(btn.keys)}
                          className="h-7 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 font-mono text-[11px] text-[var(--content)] active:border-[var(--accent)] active:text-[var(--accent)]"
                        >
                          {btn.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : !queuedMessages?.length ? (
              <TimelineView
                items={[]}
                isActiveStream={false}
                emptyTitle="暂无记录"
                emptySubtitle="输入指令或点右上角终端接管"
              />
            ) : null}

            <ConversationNoticePills notices={notices} onDismiss={onDismissNotice} />

            {queuedMessages && queuedMessages.length > 0 && (
              <div className="mt-4 space-y-4">
                {queuedMessages.map((msg) => (
                  <QueuedHerdrMessageBubble
                    key={msg.id}
                    message={msg}
                    resolveImageUrl={resolveImageUrl}
                    onOpenFileRef={onOpenFileRef}
                    onRetry={onRetryQueuedMessage}
                    onRemove={onRemoveQueuedMessage}
                    onRecall={onRecallQueuedMessage}
                  />
                ))}
              </div>
            )}

            {isWorking && (
              <div className="mt-3 flex items-center gap-2 py-1 text-xs text-[var(--secondary)]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                <span>正在执行…</span>
              </div>
            )}
          </div>
        </div>
        <ScrollToBottomPill visible={!stickToBottom} onClick={onScrollToBottom} />
      </div>

      {/* Compact Pending Choice Re-open Bar (when choice modal was temporarily dismissed) */}
      {activeChoicePrompt && !choiceModalOpen && (
        <div className="shrink-0 border-t border-[var(--border)] bg-[var(--entry)] px-3 py-2 md:px-6">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2">
            <button
              type="button"
              onClick={onReopenChoiceModal}
              className="flex min-w-0 flex-1 items-center gap-2 text-left active:opacity-75"
            >
              <span
                className="h-2 w-2 shrink-0 animate-pulse rounded-full"
                style={{ backgroundColor: isBlocked ? 'var(--warn)' : 'var(--accent)' }}
              />
              <span className="truncate text-xs font-medium text-[var(--primary)]">
                {activeChoicePrompt.title}
              </span>
            </button>
            <button
              type="button"
              onClick={onReopenChoiceModal}
              className="shrink-0 rounded-full px-3 py-1 text-xs font-medium active:opacity-80"
              style={{
                backgroundColor: isBlocked ? 'var(--warn-soft)' : 'var(--accent-soft)',
                color: isBlocked ? 'var(--warn)' : 'var(--accent)',
              }}
            >
              去选择
            </button>
          </div>
        </div>
      )}

      {/* Composer */}
      <ComposerBar
        promptText={promptText}
        setPromptText={setPromptText}
        attachments={attachments}
        attachmentPreviews={attachmentPreviews}
        removeAttachment={removeAttachment}
        uploadingCount={uploadingCount}
        sending={sending}
        isRunning={Boolean(isWorking)}
        allowSendWhileRunning
        error={composerError}
        engine={agent?.agent}
        textareaRef={textareaRef}
        fileInputRef={fileInputRef}
        placeholder="输入指令或 / 唤起命令…"
        onPickFiles={() => fileInputRef.current?.click()}
        onFileChange={onFileChange}
        onUploadFiles={onUploadFiles}
        onSelectSlashCommand={onSelectSlashCommand}
        onOpenTools={() => onOpenTools('main')}
        onSend={onSend}
        onAbort={onInterrupt}
      />

      {/* Quick Tools & Permissions Bottom Sheet */}
      <ChatToolsSheet
        open={toolsSheetOpen}
        initialView={toolsSheetView}
        mode="herdr"
        engine={agent?.agent}
        cwd={agent?.cwd}
        api={api}
        currentModelLabel={currentSelectedModel?.label || agent?.agent}
        isWorking={Boolean(isWorking)}
        sending={sending}
        onClose={onCloseTools}
        onOpenModelPicker={onOpenModelPicker}
        onRunCompact={onRunCompact}
        onRunClear={onRunClear}
        onSelectSlashCommand={onSelectSlashCommand}
        onToast={onToast}
      />

      {/* Direct 1-Tap Model Picker Modal for Live Herdr Agent */}
      {agent && (
        <ModelPickerModal
          open={modelPickerOpen}
          engine={agent.agent}
          currentModel={currentSelectedModel}
          switchingModelId={switchingModelId}
          customModelInput={customModelInput}
          onChangeCustomModelInput={onChangeCustomModelInput}
          onSelectModel={onSelectModel}
          onClose={onCloseModelPicker}
        />
      )}

      {/* Interactive Choice / Approval Modal */}
      <AgentChoiceModal
        open={choiceModalOpen}
        prompt={activeChoicePrompt}
        agentLabel={agent?.workspaceLabel || target}
        submitting={choiceSubmitting}
        interactiveControls={interactiveMenuActive}
        onSelectKeys={onChoiceSelectKeys}
        onStepKey={onChoiceStepKey}
        onRefreshScreen={onRefreshChoiceScreen}
        onSubmitCustomText={onChoiceSubmitCustomText}
        onCancel={onChoiceCancel}
        onDismiss={onChoiceDismiss}
        onOpenTerminal={onChoiceOpenTerminal}
      />
    </div>
  );
}
