import { describe, it, expect } from 'vitest';
import { GlossaryResolver } from '../../src/services/glossary/GlossaryResolver';
import type { GlossaryEntry, GlossaryPack } from '../../src/types/config';

const sampleEntries: GlossaryEntry[] = [
  {
    id: '1',
    sourceText: 'ウルト',
    sourceLang: 'ja',
    targetText: 'Ultimate',
    targetLang: 'en',
    bidirectional: true,
  },
  {
    id: '2',
    sourceText: '草',
    sourceLang: 'ja',
    targetText: 'LOL',
    targetLang: 'en',
    bidirectional: false,
  },
];

const packV1: GlossaryPack = {
  id: 'pack-1',
  name: 'Gaming Pack',
  enabled: true,
  contents: [
    'pos\tja\ten\tko\tzh\nnoun\tウルト\tUltPack\t궁극기\t大招\nnoun\t味方\tAlly\t아군\t队友',
  ],
  rowCount: 2,
};

const disabledPack: GlossaryPack = {
  id: 'pack-2',
  name: 'Disabled Pack',
  enabled: false,
  contents: ['pos\tja\ten\tko\tzh\nnoun\t敵\tEnemy\t적\t敌人'],
  rowCount: 1,
};

describe('GlossaryResolver', () => {
  it('resolves unidirectional, bidirectional, and Unknown sourceLang user entries', () => {
    const resolver = new GlossaryResolver();

    // Forward ja -> en
    expect(
      resolver.resolveCombined(sampleEntries, undefined, 'ja', 'en', 'ウルト使う', true),
    ).toEqual([{ source: 'ウルト', target: 'Ultimate' }]);

    // Reverse en -> ja (bidirectional only)
    expect(
      resolver.resolveCombined(sampleEntries, undefined, 'en', 'ja', 'Ultimate ready', true),
    ).toEqual([{ source: 'Ultimate', target: 'ウルト' }]);

    // filterUserEntriesByText = false returns all matching entries for direction
    expect(
      resolver.resolveCombined(sampleEntries, undefined, 'Unknown', 'en', '関係ない文', false),
    ).toEqual([
      { source: 'ウルト', target: 'Ultimate' },
      { source: '草', target: 'LOL' },
    ]);
  });

  it('merges enabled TSV packs with user entries taking priority and ignores disabled packs', () => {
    const resolver = new GlossaryResolver();

    const combined = resolver.resolveCombined(
      sampleEntries,
      [packV1, disabledPack],
      'ja',
      'en',
      'ウルトと味方と敵',
      true,
    );

    expect(combined).toEqual([
      { source: 'ウルト', target: 'Ultimate' }, // User entry wins over UltPack
      { source: '味方', target: 'Ally', pos: 'noun' }, // From enabled pack
    ]);
  });

  it('rebuilds cached pack matcher when pack contents change', () => {
    const resolver = new GlossaryResolver();

    const first = resolver.resolveCombined([], [packV1], 'ja', 'en', '味方', true);
    expect(first).toEqual([{ source: '味方', target: 'Ally', pos: 'noun' }]);

    const packV2: GlossaryPack = {
      ...packV1,
      contents: ['pos\tja\ten\tko\tzh\nnoun\t味方\tTeammate\t아군\t队友'],
    };
    const second = resolver.resolveCombined([], [packV2], 'ja', 'en', '味方', true);
    expect(second).toEqual([{ source: '味方', target: 'Teammate', pos: 'noun' }]);
  });

  it('formats non-empty glossary block and returns empty string when nothing matches', () => {
    const resolver = new GlossaryResolver();

    expect(resolver.formatGlossaryBlock([], [], 'ja', 'en', 'こんにちは')).toBe('');
    expect(resolver.formatGlossaryBlock(sampleEntries, [packV1], 'ja', 'en', '味方')).toContain(
      '- 味方: Ally',
    );
  });
});
