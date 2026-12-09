import { ArrowLeft, FolderGit2, Loader2, Terminal as TerminalIcon } from 'lucide-react';
import type { AttachmentRef, HerdrAgentInfo } from '@pocket-deck/shared';
import type { AgentChoicePrompt } from '../../lib/agent-choice';
import type { PocketDeckApi } from '../../lib/api';
import type { TimelineItem } from '../../lib/chat-reducer';
import type { SlashCommandDef } from '../../lib/slash-commands';
import { AgentChoiceModal } from '../AgentChoiceModal';
import { TimelineView } from '../TimelineView';
import { ConversationNoticePills, ScrollToBottomPill } from './ChatTimelineChrome';
import { ChatToolsSheet, type ChatToolsInitialView } from './ChatToolsSheet';
import { ComposerBar } from './ComposerBar';
import { ModelPickerModal } from './ModelPickerModal';
import type { LocalConversationNotice, StoredModelSelection } from './types';

export interface HerdrChatViewProps {
  api: PocketDeckApi;
  target: string;
  agent: HerdrAgentInfo | undefined;
  items: TimelineItem[];
  loading: boolean;
  notices: LocalConversationNotice[];
  onDismissNotice?: (id: string) => void;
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
  onOpenWorkspace?: (cwd: string) => void;
  onOpenFileRef?: (filePath: string) => void;
  onOpenTerminal: () => void;
}

export function HerdrChatView({
  api,
  target,
  agent,
  items,
  loading,
  notices,
  onDismissNotice,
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
  onOpenWorkspace,
  onOpenFileRef,
  onOpenTerminal,
}: HerdrChatViewProps) {
  const isBlocked = agent?.agentStatus === 'blocked';
  const isWorking = agent?.agentStatus === 'working';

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
            {loading && items.length === 0 ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--secondary)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                加载对话中…
              </div>
            ) : items.length > 0 ? (
              <TimelineView items={items} isActiveStream={Boolean(isWorking)} onOpenFileRef={onOpenFileRef} />
            ) : (
              <TimelineView
                items={[]}
                isActiveStream={false}
                emptyTitle="暂无记录"
                emptySubtitle="输入指令或点右上角终端接管"
              />
            )}

            <ConversationNoticePills notices={notices} onDismiss={onDismissNotice} />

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
