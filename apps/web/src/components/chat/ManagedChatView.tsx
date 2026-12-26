import type { AgentMode, AttachmentRef, ChatSession } from '@pocket-deck/shared';
import { ArrowLeft, Loader2, Terminal as TerminalIcon } from 'lucide-react';
import { useCallback } from 'react';
import type { PocketDeckApi } from '../../lib/api';
import type { TimelineItem } from '../../lib/chat-reducer';
import type { SlashCommandDef } from '../../lib/slash-commands';
import { TimelineView } from '../TimelineView';
import { SessionSettingsModal } from './ChatModals';
import { ConversationNoticePills, ScrollToBottomPill } from './ChatTimelineChrome';
import { type ChatToolsInitialView, ChatToolsSheet } from './ChatToolsSheet';
import { ComposerBar } from './ComposerBar';
import type { LocalConversationNotice } from './types';

export interface ManagedChatViewProps {
  api: PocketDeckApi;
  session: ChatSession | null;
  wsState: 'connecting' | 'connected' | 'reconnecting';
  timelineItems: TimelineItem[];
  notices: LocalConversationNotice[];
  onDismissNotice?: (id: string) => void;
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
  onAbort: () => void;
  toolsSheetOpen: boolean;
  toolsSheetView: ChatToolsInitialView;
  onOpenTools: (view?: ChatToolsInitialView) => void;
  onCloseTools: () => void;
  onRunClear: () => void;
  onSwitchManagedMode: (mode: AgentMode) => void;
  onToast?: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
  sessionSettingsOpen: boolean;
  editSessionMode: AgentMode;
  editSessionModel: string;
  savingSessionSettings: boolean;
  onOpenSettings: (session: ChatSession) => void;
  onChangeEditSessionMode: (mode: AgentMode) => void;
  onChangeEditSessionModel: (model: string) => void;
  onSaveSessionSettings: (e: React.FormEvent) => void;
  onCloseSessionSettings: () => void;
  onBack: () => void;
  onHandoffTmux: () => void;
  onOpenFileRef?: (filePath: string) => void;
}

export function ManagedChatView({
  api,
  session,
  wsState,
  timelineItems,
  notices,
  onDismissNotice,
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
  onAbort,
  toolsSheetOpen,
  toolsSheetView,
  onOpenTools,
  onCloseTools,
  onRunClear,
  onSwitchManagedMode,
  onToast,
  sessionSettingsOpen,
  editSessionMode,
  editSessionModel,
  savingSessionSettings,
  onOpenSettings,
  onChangeEditSessionMode,
  onChangeEditSessionModel,
  onSaveSessionSettings,
  onCloseSessionSettings,
  onBack,
  onHandoffTmux,
  onOpenFileRef,
}: ManagedChatViewProps) {
  const resolveImageUrl = useCallback(
    (filePath: string): string | undefined => {
      if (!filePath || !filePath.startsWith('/')) return undefined;
      const idx = filePath.lastIndexOf('/');
      if (idx <= 0 || idx === filePath.length - 1) return undefined;
      return api.getRawFileUrl(filePath.slice(0, idx), filePath.slice(idx + 1));
    },
    [api],
  );

  const isRunning = session?.status === 'running';

  return (
    <div className="flex h-full w-full min-w-0 max-w-full flex-col overflow-hidden bg-transparent">
      {/* Moshi-style 1-Line Chat Header */}
      <div className="pd-bar shrink-0 border-b px-3 py-2 md:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onBack}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              aria-label="返回列表"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${isRunning ? 'animate-pulse' : ''}`}
                  style={{
                    backgroundColor:
                      wsState !== 'connected' ? 'var(--warn)' : isRunning ? 'var(--accent)' : 'var(--ok)',
                  }}
                />
                <span className="font-head truncate text-[16px] font-bold text-[var(--primary)]">
                  {session?.title || '会话加载中…'}
                </span>
                {session && session.engine !== 'shell' && (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenSettings(session)}
                      className="max-w-[130px] shrink-0 truncate rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)] active:opacity-75"
                      title="点击切换模型或权限模式"
                    >
                      {session.model || session.engine}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenTools('main')}
                      className="max-w-[88px] shrink-0 truncate rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--secondary)] active:opacity-75"
                      title="点击切换执行模式"
                      aria-label={`当前模式 ${session.mode}`}
                    >
                      {session.mode}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={onHandoffTmux}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-[var(--code-bg)] px-2.5 text-xs font-medium text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
                title="切换到终端视图"
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                <span>终端</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Timeline */}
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
            {wsState === 'connecting' && timelineItems.length === 0 ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--secondary)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                加载对话中…
              </div>
            ) : (
              <TimelineView
                items={timelineItems}
                isActiveStream={Boolean(isRunning)}
                onOpenFileRef={onOpenFileRef}
                resolveImageUrl={resolveImageUrl}
              />
            )}
            <ConversationNoticePills notices={notices} onDismiss={onDismissNotice} />
          </div>
        </div>
        <ScrollToBottomPill visible={!stickToBottom} onClick={onScrollToBottom} />
      </div>

      {/* Composer */}
      <ComposerBar
        promptText={promptText}
        setPromptText={setPromptText}
        attachments={attachments}
        attachmentPreviews={attachmentPreviews}
        removeAttachment={removeAttachment}
        uploadingCount={uploadingCount}
        sending={sending}
        isRunning={Boolean(isRunning)}
        error={composerError}
        engine={session?.engine}
        textareaRef={textareaRef}
        fileInputRef={fileInputRef}
        onPickFiles={() => fileInputRef.current?.click()}
        onFileChange={onFileChange}
        onUploadFiles={onUploadFiles}
        onSelectSlashCommand={onSelectSlashCommand}
        onOpenTools={session && session.engine !== 'shell' ? () => onOpenTools('main') : undefined}
        onSend={onSend}
        onAbort={onAbort}
      />

      {/* Quick Tools & Permissions Bottom Sheet */}
      {session && session.engine !== 'shell' && (
        <ChatToolsSheet
          open={toolsSheetOpen}
          initialView={toolsSheetView}
          mode="managed"
          engine={session.engine}
          cwd={session.cwd}
          api={api}
          currentModelLabel={session.model || session.engine}
          currentManagedMode={session.mode}
          isWorking={Boolean(isRunning)}
          sending={sending}
          onClose={onCloseTools}
          onOpenModelPicker={() => onOpenSettings(session)}
          onRunClear={onRunClear}
          onSelectSlashCommand={onSelectSlashCommand}
          onSwitchManagedMode={onSwitchManagedMode}
          onToast={onToast}
        />
      )}

      {/* Managed Session Quick Settings Modal (triggered via /settings or /model) */}
      <SessionSettingsModal
        open={sessionSettingsOpen}
        session={session}
        mode={editSessionMode}
        model={editSessionModel}
        saving={savingSessionSettings}
        onChangeMode={onChangeEditSessionMode}
        onChangeModel={onChangeEditSessionModel}
        onSubmit={onSaveSessionSettings}
        onClose={onCloseSessionSettings}
      />
    </div>
  );
}
