import {
  Bot,
  Coins,
  Database,
  Download,
  Moon,
  Plus,
  Radar,
  Settings,
  Shield,
  Sun,
  Users,
  UserSquare2,
  AlertTriangle,
  Globe,
} from 'lucide-react';
import { useApp, type NavPageId } from '@/store/AppContext';
import { getBracketLabel, getGoalLabel } from '@/store/format';

interface NavItemConfig {
  id: NavPageId;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: 'import', label: '藏宝阁导入', sublabel: '链接 / 浏览器 / JSON', icon: Download },
  { id: 'squad', label: '五开协同总览', sublabel: '配速 / 特技 / 宠池 / ROI', icon: Users },
  { id: 'characters', label: '角色档案与对比', sublabel: '深度面板 / 快照 / 候选PK', icon: UserSquare2 },
  { id: 'advisor', label: 'AI 策略顾问', sublabel: '工具调用 / 长期记忆账本', icon: Bot },
  { id: 'workspace', label: '物价与知识库', sublabel: '同步目录 / CJK 检索', icon: Database },
  { id: 'stall-monitor', label: '摆摊空位监控', sublabel: '本服巡检 / Bark 推送', icon: Radar },
  { id: 'cbg-gold', label: '金币号监控', sublabel: '藏宝阁比价 / 道具免解锁', icon: Coins },
  { id: 'settings', label: '模型与设置', sublabel: '双槽位 LLM / 诊断', icon: Settings },
];

export function Sidebar() {
  const {
    activePage,
    setActivePage,
    squads,
    activeSquadId,
    activeSquad,
    setActiveSquadId,
    openCreateSquadModal,
    characters,
    workspaceStatus,
    cbgBrowserState,
    stallMonitorStatus,
    cbgGoldStatus,
    cbgGoldLatest,
    theme,
    toggleTheme,
    isElectron,
    appInfo,
  } = useApp();

  const activeMemberCount = activeSquad
    ? characters.filter((c) => activeSquad.memberIds.includes(c.id) || c.squadId === activeSquad.id).length
    : 0;
  const candidateCount = characters.filter((c) => c.isCandidate).length;
  const parseErrorCount = workspaceStatus?.parseErrors.length ?? 0;

  return (
    <aside
      className="w-64 shrink-0 flex flex-col border-r select-none"
      style={{
        backgroundColor: 'var(--app-surface)',
        borderColor: 'var(--app-border)',
      }}
    >
      {/* Brand header */}
      <div
        className="px-4 py-3.5 border-b flex items-center gap-2.5"
        style={{ borderColor: 'var(--app-border)' }}
      >
        <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 flex items-center justify-center shadow-sm shrink-0">
          <Shield className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-bold tracking-tight truncate">梦幻五开分析顾问</div>
          <div className="text-[11px] app-muted truncate">MHXY CBG Squad Analyzer</div>
        </div>
      </div>

      {/* Active Squad Selector */}
      <div
        className="p-3 border-b space-y-2"
        style={{ borderColor: 'var(--app-border)' }}
      >
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider app-muted">
            当前激活队伍
          </span>
          <button
            type="button"
            onClick={() => openCreateSquadModal(null)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-500 hover:text-blue-400 transition-colors"
          >
            <Plus className="h-3 w-3" />
            新建队伍
          </button>
        </div>

        <select
          value={activeSquadId ?? ''}
          onChange={(e) => setActiveSquadId(e.target.value || null)}
          className="app-input w-full py-1.5 text-xs font-medium"
          aria-label="选择当前队伍"
        >
          {squads.length === 0 ? (
            <option value="">暂无队伍（点击上方新建）</option>
          ) : (
            squads.map((sq) => (
              <option key={sq.id} value={sq.id}>
                {sq.name} · {getBracketLabel(sq.bracket)}
              </option>
            ))
          )}
        </select>

        {activeSquad && (
          <div className="flex items-center justify-between text-[11px] app-muted px-0.5">
            <span className="truncate">{getGoalLabel(activeSquad.goal)}</span>
            <span className="shrink-0 font-medium">
              {activeMemberCount} 人{activeSquad.serverName ? ` · ${activeSquad.serverName}` : ''}
            </span>
          </div>
        )}
      </div>

      {/* Main Navigation Rail */}
      <nav className="flex-1 overflow-y-auto p-2.5 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActivePage(item.id)}
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center gap-2.5 transition-all ${
                active
                  ? 'bg-blue-600/15 text-blue-600 dark:text-blue-300 border border-blue-500/30 shadow-sm'
                  : 'border border-transparent hover:bg-slate-500/10'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? 'text-blue-500 dark:text-blue-400' : 'app-muted'
                }`}
              />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-medium leading-tight truncate flex items-center gap-1.5">
                  <span>{item.label}</span>
                </div>
                <div className="text-[11px] app-muted truncate mt-0.5">{item.sublabel}</div>
              </div>

              {/* Dynamic right-side status badges */}
              {item.id === 'import' && cbgBrowserState?.isOpen && (
                <span
                  title="内置藏宝阁浏览器已打开"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30"
                >
                  <Globe className="h-2.5 w-2.5" />
                  开
                </span>
              )}
              {item.id === 'squad' && activeMemberCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-500/15 app-secondary">
                  {activeMemberCount}/5
                </span>
              )}
              {item.id === 'characters' && characters.length > 0 && (
                <span
                  title={`共 ${characters.length} 个角色（含 ${candidateCount} 个候选号）`}
                  className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-500/15 app-secondary"
                >
                  {characters.length}
                </span>
              )}
              {item.id === 'workspace' && parseErrorCount > 0 && (
                <span
                  title={`${parseErrorCount} 个同步目录文件解析异常`}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/15 text-red-500 border border-red-500/30"
                >
                  <AlertTriangle className="h-2.5 w-2.5" />
                  {parseErrorCount}
                </span>
              )}
              {item.id === 'stall-monitor' && stallMonitorStatus?.scanning && (
                <span
                  title="正在执行本服摆摊全量扫描..."
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30 shrink-0"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse" />
                  扫
                </span>
              )}
              {item.id === 'stall-monitor' &&
                !stallMonitorStatus?.scanning &&
                stallMonitorStatus?.pollingActive && (
                  <span
                    title={`定时轮询运行中（每 ${stallMonitorStatus.intervalMinutes} 分钟）`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 shrink-0"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    巡
                  </span>
                )}
              {item.id === 'cbg-gold' && cbgGoldStatus?.scanning && (
                <span
                  title="正在扫描藏宝阁金币号..."
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30 shrink-0"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                  扫
                </span>
              )}
              {item.id === 'cbg-gold' &&
                !cbgGoldStatus?.scanning &&
                (cbgGoldLatest?.scan.qualified_count ?? 0) > 0 && (
                  <span
                    title={`当前 ${cbgGoldLatest?.scan.qualified_count} 个达标金币号`}
                    className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 shrink-0 tabular-nums"
                  >
                    {cbgGoldLatest?.scan.qualified_count}
                  </span>
                )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Footer: Theme toggle & Runtime status */}
      <div
        className="p-3 border-t flex items-center justify-between gap-2 text-xs"
        style={{ borderColor: 'var(--app-border)' }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${
              isElectron ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <span className="text-[11px] app-muted truncate">
            {isElectron
              ? `v${appInfo?.version ?? '0.1.0'} · 桌面就绪`
              : '浏览器预览模式'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="app-btn-secondary px-2 py-1 text-xs"
          title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5 text-slate-600" />}
        </button>
      </div>
    </aside>
  );
}
