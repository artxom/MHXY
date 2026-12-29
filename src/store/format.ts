import type {
  CurrencyBreakdown,
  EquipmentSlot,
  LevelBracket,
  LlmModelSlotConfig,
  LlmSlotKey,
  MemoryCategory,
  PetRoleTag,
  PlayGoal,
  RecommendationCategory,
  RecommendationPriority,
  RoleArchetype,
  SixiangType,
} from '@shared/types';

export const BRACKET_OPTIONS: Array<{ value: LevelBracket; label: string; shortLabel: string }> = [
  { value: 69, label: '精锐 69', shortLabel: '精锐69' },
  { value: 89, label: '勇武 89', shortLabel: '勇武89' },
  { value: 115, label: '神威 115', shortLabel: '神威115' },
];

export const GOAL_OPTIONS: Array<{ value: PlayGoal; label: string; desc: string }> = [
  { value: 'pve_hard', label: '难度 PVE', desc: '地煞 / 星官 / 泡泡王 / 紫微' },
  { value: 'pvp_arena', label: 'PVP 剑会/帮战', desc: '剑会 / 帮战 / 华山 / 比武' },
  { value: 'pve_daily', label: '日常一条', desc: '副本 / 秘境 / 抓鬼一条龙' },
  { value: 'balanced', label: '均衡兼顾', desc: '兼顾难度PVE与日常PVP' },
  { value: 'pvp_top', label: '巅峰 / 武神坛', desc: 'X9顶尖 / 巅峰赛配置' },
];

export const ROLE_LABELS: Record<RoleArchetype, string> = {
  seal: '封系',
  support: '辅助',
  physical: '物理',
  magic: '法系',
};

export const ROLE_BADGE_CLASS: Record<RoleArchetype, string> = {
  seal: 'bg-purple-500/15 text-purple-600 dark:text-purple-300 border-purple-500/30',
  support: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  physical: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  magic: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
};

export const SLOT_LABELS: Record<EquipmentSlot, string> = {
  weapon: '武器',
  helmet: '头盔',
  necklace: '项链',
  armor: '衣甲',
  belt: '腰带',
  boots: '鞋子',
};

export const SLOT_ORDER: EquipmentSlot[] = [
  'weapon',
  'helmet',
  'necklace',
  'armor',
  'belt',
  'boots',
];

export const SIXIANG_LABELS: Record<SixiangType, string> = {
  taiyang: '太阳 (3阳)',
  shaoyang: '少阳 (2阳1阴)',
  taiyin: '太阴 (3阴)',
  shaoyin: '少阴 (2阴1阳)',
  none: '未成四象',
};

export const PET_ROLE_LABELS: Record<PetRoleTag, string> = {
  starter_phys: '首发攻宠',
  starter_magic: '首发群法',
  speed_support: '配速血宠',
  turtle_revive: '龟速拉人',
  flash_magic: '瞬法收割',
  flash_phys: '瞬击点杀',
  anti_ghost: '驱鬼功能',
  other: '其他宠物',
};

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  budget: '预算约束',
  speed_goal: '配速目标',
  adopted_plan: '已采纳方案',
  shopping_list: '采购清单',
  milestone: '阶段里程碑',
  preference: '养成偏好',
  other: '其他备忘',
};

export const MEMORY_CATEGORY_BADGE: Record<MemoryCategory, string> = {
  budget: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  speed_goal: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
  adopted_plan: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  shopping_list: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  milestone: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  preference: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30',
  other: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30',
};

export const PRIORITY_LABELS: Record<RecommendationPriority, string> = {
  P0_free_silver: 'P0 零金币·纯银币立升',
  P1_high_roi: 'P1 高性价比金币',
  P2_squad_gap: 'P2 五开关键缺口',
  P3_long_term: 'P3 长期硬件规划',
};

export const PRIORITY_BADGE_CLASS: Record<RecommendationPriority, string> = {
  P0_free_silver: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  P1_high_roi: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  P2_squad_gap: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
  P3_long_term: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
};

export const CATEGORY_LABELS: Record<RecommendationCategory, string> = {
  gem: '宝石',
  cultivation: '修炼',
  fabao: '法宝',
  potentials: '潜能果',
  meridians: '经脉',
  equipment: '装备',
  stunt: '特技',
  qiling: '器灵',
  xingyin: '星印',
  lunhui: '轮回令',
  pet: '召唤灵',
  speed_tuning: '配速微调',
};

export function getBracketLabel(bracket: LevelBracket): string {
  return BRACKET_OPTIONS.find((b) => b.value === bracket)?.label ?? `${bracket}级`;
}

export function getGoalLabel(goal: PlayGoal): string {
  return GOAL_OPTIONS.find((g) => g.value === goal)?.label ?? goal;
}

export function formatCompactWan(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return '0';
  }
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 100_000_000) {
    return `${sign}${(abs / 100_000_000).toFixed(2)}亿`;
  }
  if (abs >= 10_000) {
    const wan = abs / 10_000;
    return `${sign}${wan >= 100 ? wan.toFixed(0) : wan.toFixed(1)}万`;
  }
  return `${sign}${Math.round(abs).toLocaleString('zh-CN')}`;
}

export function formatSilver(value: number | undefined | null): string {
  return `${formatCompactWan(value)} 银币`;
}

export function formatGold(value: number | undefined | null): string {
  return `${formatCompactWan(value)} 金币`;
}

export function formatRmb(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return '¥0';
  }
  return `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

export function formatCurrencyBreakdown(cost: CurrencyBreakdown): string {
  const parts: string[] = [];
  if (cost.silver > 0) parts.push(`${formatCompactWan(cost.silver)}银`);
  if (cost.gold > 0) parts.push(`${formatCompactWan(cost.gold)}金`);
  if (cost.rmb && cost.rmb > 0) parts.push(`¥${cost.rmb.toLocaleString('zh-CN')}`);
  if (parts.length === 0) return '0 成本 (免费)';
  return parts.join(' + ');
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface LlmProviderPreset {
  id: string;
  label: string;
  desc: string;
  baseUrl: string;
  defaultModel: Record<LlmSlotKey, string>;
}

export const LLM_PROVIDER_PRESETS: LlmProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    desc: '直连高性价比推理模型',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: {
      reasoning: 'deepseek-reasoner',
      fast: 'deepseek-chat',
    },
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    desc: '国内高速聚合 DeepSeek / Qwen',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: {
      reasoning: 'deepseek-ai/DeepSeek-R1',
      fast: 'deepseek-ai/DeepSeek-V3',
    },
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    desc: '海外多模型统一网关 (支持代理)',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: {
      reasoning: 'deepseek/deepseek-r1',
      fast: 'google/gemini-2.5-flash',
    },
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    desc: '中转站 / 本地 Ollama / vLLM',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: {
      reasoning: 'gpt-4.1',
      fast: 'gpt-4.1-mini',
    },
  },
];

export function createDefaultSlotConfig(slot: LlmSlotKey): LlmModelSlotConfig {
  const preset = LLM_PROVIDER_PRESETS[0];
  return {
    baseUrl: preset.baseUrl,
    apiKey: '',
    model: preset.defaultModel[slot],
    proxyUrl: '',
    temperature: slot === 'reasoning' ? 0.3 : 0.2,
    maxTokens: slot === 'reasoning' ? 4096 : 2048,
    timeoutMs: 120000,
  };
}
