import { Download, Plus, Sparkles, TriangleAlert } from 'lucide-react';
import { useApp } from '@/store/AppContext';

interface EmptyStateBannerProps {
  title?: string;
  description?: string;
  showCreateSquad?: boolean;
  showGoImport?: boolean;
}

export function PreviewModeBanner() {
  const { isElectron } = useApp();
  if (isElectron) return null;

  return (
    <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 flex items-center gap-2.5 text-xs text-amber-700 dark:text-amber-300">
      <TriangleAlert className="h-4 w-4 shrink-0" />
      <span>
        当前为 <strong>非 Electron 浏览器预览模式</strong>（未检测到 <code>window.mhxyApi</code>）。所有界面布局可正常预览，数据抓取、本地 SQLite 读写与 LLM 调用请在 Electron 桌面端使用。
      </span>
    </div>
  );
}

export function EmptyStateBanner({
  title = '开始你的梦幻五开分析',
  description = '粘贴任意藏宝阁角色分享链接、打开内置浏览器一键提取，或直接导入本地 JSON 样本，即可自动计算双槽宝石性价比、五开配速链、特技覆盖与低成本提升方案。',
  showCreateSquad = true,
  showGoImport = true,
}: EmptyStateBannerProps) {
  const { setActivePage, openCreateSquadModal } = useApp();

  return (
    <div className="app-card p-6 bg-gradient-to-br from-blue-500/5 via-transparent to-amber-500/5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
            <Sparkles className="h-3 w-3" />
            零 OCR 直连解析 · 确定性数值引擎 · AI 顾问
          </div>
          <h3 className="text-base font-bold">{title}</h3>
          <p className="text-xs app-secondary leading-relaxed">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {showGoImport && (
            <button
              type="button"
              onClick={() => setActivePage('import')}
              className="app-btn-primary"
            >
              <Download className="h-4 w-4" />
              前往藏宝阁导入
            </button>
          )}
          {showCreateSquad && (
            <button
              type="button"
              onClick={() => openCreateSquadModal(null)}
              className="app-btn-secondary"
            >
              <Plus className="h-4 w-4" />
              新建五开队伍
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
