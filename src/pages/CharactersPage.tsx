import { useMemo, useState } from 'react';
import { GitCompare, Scale, UserSquare2 } from 'lucide-react';
import { useApp } from '@/store/AppContext';
import { ROLE_LABELS } from '@/store/format';
import { CharacterProfileView } from '@/components/characters/CharacterProfileView';
import { SnapshotDiffView } from '@/components/characters/SnapshotDiffView';
import { CandidateCompareView } from '@/components/characters/CandidateCompareView';
import { EmptyStateBanner, PreviewModeBanner } from '@/components/EmptyStateBanner';

type CharactersSubTab = 'profile' | 'diff' | 'compare';

export function CharactersPage() {
  const { characters, selectedCharacterId, setSelectedCharacterId, activeSquad } = useApp();
  const [subTab, setSubTab] = useState<CharactersSubTab>('profile');

  const activeCharacter = useMemo(() => {
    if (characters.length === 0) return null;
    return characters.find((c) => c.id === selectedCharacterId) ?? characters[0];
  }, [characters, selectedCharacterId]);

  const squadChars = useMemo(() => {
    if (!activeSquad) return [];
    const set = new Set(activeSquad.memberIds);
    return characters.filter((c) => set.has(c.id) || c.squadId === activeSquad.id);
  }, [characters, activeSquad]);

  const candidateChars = useMemo(
    () => characters.filter((c) => c.isCandidate),
    [characters],
  );

  const otherChars = useMemo(() => {
    const used = new Set([...squadChars.map((c) => c.id), ...candidateChars.map((c) => c.id)]);
    return characters.filter((c) => !used.has(c.id));
  }, [characters, squadChars, candidateChars]);

  if (characters.length === 0) {
    return (
      <div className="p-5 max-w-6xl mx-auto space-y-5">
        <PreviewModeBanner />
        <EmptyStateBanner
          title="本地档案暂无角色数据"
          description="导入任意藏宝阁角色链接或本地 JSON 文件后，可在此深度查看双槽宝石、器灵、星印、轮回令、法宝四象、修炼与召唤灵，支持多版本快照对比与候选号 PK。"
        />
      </div>
    );
  }

  return (
    <div className="p-5 max-w-7xl mx-auto space-y-5">
      <PreviewModeBanner />

      {/* Top Sub-tab Bar & Character Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl p-1 app-card">
          {(
            [
              { id: 'profile', label: '角色深度档案', icon: UserSquare2 },
              { id: 'diff', label: '历史快照对比', icon: GitCompare },
              { id: 'compare', label: `藏宝阁候选号 PK (${candidateChars.length})`, icon: Scale },
            ] as Array<{ id: CharactersSubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
          ).map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                  active ? 'bg-blue-600 text-white shadow-sm' : 'app-secondary hover:text-current'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {subTab === 'profile' && (
          <div className="flex items-center gap-2">
            <span className="text-xs app-muted">切换角色：</span>
            <select
              value={activeCharacter?.id ?? ''}
              onChange={(e) => setSelectedCharacterId(e.target.value)}
              className="app-input py-1.5 text-xs font-medium min-w-[240px]"
            >
              {squadChars.length > 0 && (
                <optgroup label={`当前队伍 (${activeSquad?.name})`}>
                  {squadChars.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.alias || c.latestSnapshot?.basic.name || c.id} ·{' '}
                      {c.latestSnapshot?.basic.sect ?? ''} (
                      {ROLE_LABELS[c.roleOverride ?? c.latestSnapshot?.basic.role ?? 'support']})
                    </option>
                  ))}
                </optgroup>
              )}
              {candidateChars.length > 0 && (
                <optgroup label="藏宝阁候选号">
                  {candidateChars.map((c) => (
                    <option key={c.id} value={c.id}>
                      [候选] {c.alias || c.latestSnapshot?.basic.name || c.id} ·{' '}
                      {c.latestSnapshot?.basic.sect ?? ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {otherChars.length > 0 && (
                <optgroup label="其他归档角色">
                  {otherChars.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.alias || c.latestSnapshot?.basic.name || c.id} ·{' '}
                      {c.latestSnapshot?.basic.sect ?? ''}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        )}
      </div>

      {/* Sub-tab Body */}
      {subTab === 'profile' && activeCharacter && (
        <CharacterProfileView key={activeCharacter.id} character={activeCharacter} />
      )}
      {subTab === 'diff' && (
        <SnapshotDiffView characters={characters} initialCharacterId={activeCharacter?.id ?? null} />
      )}
      {subTab === 'compare' && <CandidateCompareView characters={characters} />}
    </div>
  );
}
