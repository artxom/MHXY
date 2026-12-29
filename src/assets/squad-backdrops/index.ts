import slot1NvcBackdrop from './slot-1-nvc.jpg';
import slot2DfBackdrop from './slot-2-df.jpg';
import slot3PtBackdrop from './slot-3-pt.jpg';
import slot4HgsBackdrop from './slot-4-hgs.jpg';
import slot5MwBackdrop from './slot-5-mw.jpg';

export type SquadBackdropSlotNumber = 1 | 2 | 3 | 4 | 5;
export type SquadSpeedLabel = '一速' | '二速' | '三速' | '四速' | '五速';
export type SquadRoleLabel = '封系' | '辅助' | '治疗' | '物理' | '法系';
export type SquadSectName = '女儿村' | '阴曹地府' | '普陀山' | '花果山' | '魔王寨';
export type SquadShortSectName = '女儿村' | '地府' | '普陀山' | '花果山' | '魔王';
export type SquadCharacterName = '长孙静' | '喵千岁' | '神天兵' | '龙太子' | '巨魔王';

export interface SquadInventorySlotMeta {
  readonly slot: SquadBackdropSlotNumber;
  readonly speedLabel: SquadSpeedLabel;
  readonly roleLabel: SquadRoleLabel;
  readonly sect: SquadSectName;
  readonly shortSect: SquadShortSectName;
  readonly characterName: SquadCharacterName;
  readonly displayTitle: string;
  readonly shortBadge: string;
  readonly accentColor: string;
  readonly accentBgClass: string;
  readonly accentTextClass: string;
  readonly accentBorderClass: string;
  readonly backdropTone: 'light' | 'dark';
  readonly backdropUrl: string;
}

export const SQUAD_INVENTORY_SLOTS: readonly SquadInventorySlotMeta[] = [
  {
    slot: 1,
    speedLabel: '一速',
    roleLabel: '封系',
    sect: '女儿村',
    shortSect: '女儿村',
    characterName: '长孙静',
    displayTitle: '一速（封系）· 女儿村 长孙静',
    shortBadge: '1速·女儿',
    accentColor: '#ec4899',
    accentBgClass: 'bg-pink-500/15 dark:bg-pink-400/15',
    accentTextClass: 'text-pink-700 dark:text-pink-300',
    accentBorderClass: 'border-pink-400/50 dark:border-pink-400/40',
    backdropTone: 'light',
    backdropUrl: slot1NvcBackdrop,
  },
  {
    slot: 2,
    speedLabel: '二速',
    roleLabel: '辅助',
    sect: '阴曹地府',
    shortSect: '地府',
    characterName: '喵千岁',
    displayTitle: '二速（辅助）· 地府 喵千岁',
    shortBadge: '2速·地府',
    accentColor: '#8b5cf6',
    accentBgClass: 'bg-violet-500/15 dark:bg-violet-400/15',
    accentTextClass: 'text-violet-700 dark:text-violet-300',
    accentBorderClass: 'border-violet-400/50 dark:border-violet-400/40',
    backdropTone: 'dark',
    backdropUrl: slot2DfBackdrop,
  },
  {
    slot: 3,
    speedLabel: '三速',
    roleLabel: '治疗',
    sect: '普陀山',
    shortSect: '普陀山',
    characterName: '神天兵',
    displayTitle: '三速（治疗）· 普陀山 神天兵',
    shortBadge: '3速·普陀',
    accentColor: '#eab308',
    accentBgClass: 'bg-amber-500/15 dark:bg-amber-400/15',
    accentTextClass: 'text-amber-700 dark:text-amber-300',
    accentBorderClass: 'border-amber-400/50 dark:border-amber-400/40',
    backdropTone: 'light',
    backdropUrl: slot3PtBackdrop,
  },
  {
    slot: 4,
    speedLabel: '四速',
    roleLabel: '物理',
    sect: '花果山',
    shortSect: '花果山',
    characterName: '龙太子',
    displayTitle: '四速（物理）· 花果山 龙太子',
    shortBadge: '4速·花果',
    accentColor: '#0ea5e9',
    accentBgClass: 'bg-sky-500/15 dark:bg-sky-400/15',
    accentTextClass: 'text-sky-700 dark:text-sky-300',
    accentBorderClass: 'border-sky-400/50 dark:border-sky-400/40',
    backdropTone: 'light',
    backdropUrl: slot4HgsBackdrop,
  },
  {
    slot: 5,
    speedLabel: '五速',
    roleLabel: '法系',
    sect: '魔王寨',
    shortSect: '魔王',
    characterName: '巨魔王',
    displayTitle: '五速（法系）· 魔王 巨魔王',
    shortBadge: '5速·魔王',
    accentColor: '#ef4444',
    accentBgClass: 'bg-red-500/15 dark:bg-red-500/15',
    accentTextClass: 'text-red-700 dark:text-red-300',
    accentBorderClass: 'border-red-500/50 dark:border-red-400/40',
    backdropTone: 'dark',
    backdropUrl: slot5MwBackdrop,
  },
] as const;

export const SQUAD_SLOT_BY_NUMBER: Readonly<
  Record<SquadBackdropSlotNumber, SquadInventorySlotMeta>
> = {
  1: SQUAD_INVENTORY_SLOTS[0],
  2: SQUAD_INVENTORY_SLOTS[1],
  3: SQUAD_INVENTORY_SLOTS[2],
  4: SQUAD_INVENTORY_SLOTS[3],
  5: SQUAD_INVENTORY_SLOTS[4],
};

export function getSquadSlotMeta(slot: number): SquadInventorySlotMeta {
  const matched = SQUAD_INVENTORY_SLOTS.find((item) => item.slot === slot);
  return matched ?? SQUAD_INVENTORY_SLOTS[0];
}
