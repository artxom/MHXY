/// <reference types="vite/client" />

import type { MhxyApi } from './shared/ipc';

declare global {
  interface Window {
    mhxyApi?: MhxyApi;
  }
}

export {};
