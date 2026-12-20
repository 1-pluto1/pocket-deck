import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  filterGpuTargets,
  formatGpuMemoryGiB,
  formatShortGpuModel,
  formatSshEndpoint,
  GpuMachinePickerModal,
  GpuSection,
  type GpuTargetOption,
  summarizeGpuOptionStatus,
} from '../components/servers/GpuSection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeCleanups: Array<() => void> = [];

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
});

function mount(node: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  activeCleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return host;
}

describe('GPU section helpers and Pluto selector UI', () => {
  const options: GpuTargetOption[] = [
    { id: 'local', label: '主力机', kind: 'local' },
    {
      id: 'ssh:A40',
      label: 'A40',
      kind: 'ssh',
      sshAlias: 'A40',
      host: {
        alias: 'A40',
        otherAliases: ['gpu'],
        hostname: '10.0.1.20',
        user: 'dev',
        port: 2220,
        proxyJump: 'jump_server',
        isJumpHost: false,
        isGpuLikely: true,
      },
    },
    {
      id: 'ssh:H100',
      label: 'H100',
      kind: 'ssh',
      sshAlias: 'H100',
      host: {
        alias: 'H100',
        otherAliases: [],
        hostname: '10.0.1.21',
        user: 'root',
        isJumpHost: false,
        isGpuLikely: true,
      },
    },
  ];

  it('formats GPU model names, memory GiB, SSH endpoints, and filters targets', () => {
    expect(formatShortGpuModel('NVIDIA GeForce RTX 4090')).toBe('RTX 4090');
    expect(formatShortGpuModel('NVIDIA A100-SXM4-80GB')).toBe('A100-SXM4-80GB');
    expect(formatGpuMemoryGiB(24576, 49152)).toBe('24.0/48 GiB');
    expect(formatGpuMemoryGiB(5120, 11264)).toBe('5.0/11 GiB');
    expect(formatGpuMemoryGiB(5120, 11776)).toBe('5.0/11.5 GiB');
    expect(formatSshEndpoint(options[1]!.host, 'A40')).toBe('dev@10.0.1.20:2220');
    expect(formatSshEndpoint(options[2]!.host, 'H100')).toBe('root@10.0.1.21');

    expect(filterGpuTargets(options, 'jump_server').map((o) => o.id)).toEqual(['ssh:A40']);
    expect(filterGpuTargets(options, 'gpu').map((o) => o.id)).toEqual(['ssh:A40']);
    expect(filterGpuTargets(options, '10.0.1.21').map((o) => o.id)).toEqual(['ssh:H100']);
  });

  it('summarizes local, loading, offline, and online remote GPU states consistently', () => {
    const localSummary = summarizeGpuOptionStatus(
      options[0]!,
      [{ index: 0, name: 'NVIDIA RTX 4090', utilPercent: 42, memUsedMiB: 8192, memTotalMiB: 24576 }],
      {},
      null,
    );
    expect(localSummary).toEqual({ tone: 'ok', statusLabel: '1 卡', gpuCount: 1, avgUtil: 42 });

    expect(summarizeGpuOptionStatus(options[1]!, [], {}, 'A40').tone).toBe('warn');
    expect(summarizeGpuOptionStatus(options[1]!, [], {}, null).statusLabel).toBe('待查询');
    expect(
      summarizeGpuOptionStatus(
        options[1]!,
        [],
        {
          A40: {
            alias: 'A40',
            online: false,
            gpus: [],
            processes: [],
            checkedAt: '2026-12-17T01:00:00.000Z',
            error: 'timeout',
          },
        },
        null,
      ),
    ).toEqual({ tone: 'danger', statusLabel: '离线', gpuCount: 0, avgUtil: null });
  });

  it('renders GpuSection without native <select> and triggers picker, terminal, and refresh', () => {
    const onOpenPicker = vi.fn();
    const onOpenSshTerminal = vi.fn();
    const onRefresh = vi.fn();

    const remoteGpu = {
      alias: 'A40',
      online: true,
      gpus: [
        {
          index: 0,
          name: 'NVIDIA A40',
          utilPercent: 86,
          memUsedMiB: 38912,
          memTotalMiB: 49152,
          tempC: 67,
        },
      ],
      processes: [{ pid: 41208, name: 'python3', usedMemMiB: 36864 }],
      checkedAt: '2026-12-17T01:30:00.000Z',
    };

    const host = mount(
      createElement(GpuSection, {
        options,
        selected: options[1]!,
        localGpus: [],
        displayedGpus: remoteGpu.gpus,
        remoteGpuMap: { A40: remoteGpu },
        selectedRemoteGpu: remoteGpu,
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker,
        onOpenSshTerminal,
        onRefresh,
      }),
    );

    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).toContain('A40');
    expect(host.textContent).toContain('dev@10.0.1.20:2220 · via jump_server');
    expect(host.textContent).toContain('38.0/48 GiB');
    expect(host.textContent).toContain('运行中进程');
    expect(host.textContent).toContain('python3');
    expect(host.textContent).toContain('36.0G');

    const pickerBtn = host.querySelector('button[aria-label="选择 GPU 机器"]') as HTMLButtonElement;
    expect(pickerBtn).not.toBeNull();
    act(() => pickerBtn.click());
    expect(onOpenPicker).toHaveBeenCalledTimes(1);

    const termBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('终端'),
    ) as HTMLButtonElement;
    expect(termBtn).toBeDefined();
    act(() => termBtn.click());
    expect(onOpenSshTerminal).toHaveBeenCalledWith('A40');
  });

  it('renders GpuMachinePickerModal bottom sheet and selects target cleanly', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const host = mount(
      createElement(GpuMachinePickerModal, {
        open: true,
        options,
        selectedId: 'local',
        localGpus: [
          { index: 0, name: 'NVIDIA RTX 4090', utilPercent: 12, memUsedMiB: 2048, memTotalMiB: 24576 },
        ],
        remoteGpuMap: {
          A40: {
            alias: 'A40',
            online: true,
            gpus: [
              {
                index: 0,
                name: 'NVIDIA A40',
                utilPercent: 50,
                memUsedMiB: 16384,
                memTotalMiB: 49152,
              },
            ],
            processes: [],
            checkedAt: '2026-12-17T01:30:00.000Z',
          },
        },
        loadingAlias: null,
        onSelect,
        onClose,
      }),
    );

    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).toContain('选择 GPU 机器');
    expect(host.textContent).toContain('3 台');
    expect(host.textContent).toContain('主力机');
    expect(host.textContent).toContain('A40');
    expect(host.textContent).toContain('gpu');
    expect(host.textContent).toContain('1 卡 · 50%');

    const a40Btn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('dev@10.0.1.20:2220'),
    ) as HTMLButtonElement;
    expect(a40Btn).toBeDefined();
    act(() => a40Btn.click());
    expect(onSelect).toHaveBeenCalledWith('ssh:A40');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders error banner with 1-tap retry button in GpuSection', () => {
    const onRefresh = vi.fn();
    const errorRemote = {
      alias: 'H100',
      online: false,
      gpus: [],
      processes: [],
      checkedAt: '2026-12-17T01:30:00.000Z',
      error: 'ssh: connect to host 10.0.1.21 timed out',
    };

    const host = mount(
      createElement(GpuSection, {
        options,
        selected: options[2]!,
        localGpus: [],
        displayedGpus: [],
        remoteGpuMap: { H100: errorRemote },
        selectedRemoteGpu: errorRemote,
        loadingAlias: null,
        isSelectedLoading: false,
        onOpenPicker: vi.fn(),
        onOpenSshTerminal: vi.fn(),
        onRefresh,
      }),
    );

    expect(host.textContent).toContain('timed out');
    const retryBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重试'),
    ) as HTMLButtonElement;
    expect(retryBtn).toBeDefined();
    act(() => retryBtn.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
