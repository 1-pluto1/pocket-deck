import { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { PocketDeckApi } from '../../lib/api';

export interface UsageFeedSettingsDrawerProps {
  api: PocketDeckApi;
  visible: boolean;
  onClose: () => void;
  onSaved: (savedFeedUrl: string) => void;
}

export function UsageFeedSettingsDrawer({
  api,
  visible,
  onClose,
  onSaved,
}: UsageFeedSettingsDrawerProps) {
  const [feedUrlDraft, setFeedUrlDraft] = useState('');
  const [savedFeedUrl, setSavedFeedUrl] = useState('');
  const [configLoading, setConfigLoading] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setConfigLoading(true);
    setConfigError(null);
    void api
      .getUsageConfig()
      .then((cfg) => {
        if (cancelled) return;
        setSavedFeedUrl(cfg.feedUrl);
        setFeedUrlDraft(cfg.feedUrl);
      })
      .catch((err) => {
        if (cancelled) return;
        setConfigError(err instanceof Error ? err.message : '读取数据源配置失败');
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, api]);

  const handleSaveFeedUrl = async (nextUrl: string) => {
    const trimmed = nextUrl.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      setConfigError('请输入以 http:// 或 https:// 开头的完整 URL，或留空清除');
      return;
    }
    setConfigSaving(true);
    setConfigError(null);
    try {
      const saved = await api.updateUsageConfig({ feedUrl: trimmed });
      setSavedFeedUrl(saved.feedUrl);
      setFeedUrlDraft(saved.feedUrl);
      setConfigSaving(false);
      onSaved(saved.feedUrl);
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : '保存失败');
      setConfigSaving(false);
    }
  };

  return (
    <form
      className="pd-usage-settings"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSaveFeedUrl(feedUrlDraft);
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-xs text-[var(--secondary)]">
        <span className="font-medium text-[var(--primary)]">
          远程用量源 (usage.json URL)
        </span>
        {configLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />}
      </div>
      <div className="pd-usage-settings-row">
        <input
          type="url"
          value={feedUrlDraft}
          onChange={(e) => {
            setFeedUrlDraft(e.target.value);
            if (configError) setConfigError(null);
          }}
          placeholder="https://example.com/usage.json"
          disabled={configLoading || configSaving}
          className="pd-usage-input"
          aria-label="远程 usage.json 地址"
        />
        <button
          type="submit"
          disabled={configLoading || configSaving}
          className="pd-usage-toggle is-primary"
        >
          {configSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          <span>保存</span>
        </button>
        <button
          type="button"
          disabled={configLoading || configSaving || (!feedUrlDraft.trim() && !savedFeedUrl)}
          onClick={() => void handleSaveFeedUrl('')}
          className="pd-usage-toggle"
        >
          清除
        </button>
        <button
          type="button"
          onClick={onClose}
          className="pd-usage-toggle"
          aria-label="关闭设置"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {configError && (
        <p className="mt-1.5 text-xs text-[var(--danger)]">{configError}</p>
      )}
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--secondary)]">
        配置远程 <code className="font-mono">usage.json</code> 地址可聚合多台设备的历史用量；留空则仅展示本机 CLI 日志扫描结果。
      </p>
    </form>
  );
}
