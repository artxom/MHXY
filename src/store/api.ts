import type { MhxyApi } from '@shared/ipc';

export function isElectronApiReady(): boolean {
  return typeof window !== 'undefined' && Boolean(window.mhxyApi);
}

export function getMhxyApi(): MhxyApi | null {
  if (typeof window === 'undefined' || !window.mhxyApi) {
    return null;
  }
  return window.mhxyApi;
}

export function requireMhxyApi(): MhxyApi {
  const api = getMhxyApi();
  if (!api) {
    throw new Error('当前处于浏览器预览模式，未连接到 Electron 桌面后端 (window.mhxyApi 不可用)。请通过桌面客户端运行。');
  }
  return api;
}

export function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'string') {
    return err;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return '未知错误';
  }
}
