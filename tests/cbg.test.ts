import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CbgBrowserEvent } from '../src/shared/types';
import {
  CbgDictionaryManager,
  createCbgService,
  decodeEquipDescToSnapshot,
  extractJsonObjectFromJs,
  loadBundledSampleFixture,
  OFFLINE_FALLBACK_DICT,
  parseCbgUrl,
} from '../electron/services/cbg';
import type {
  ElectronCbgBrowserWindow,
  ElectronCbgRuntime,
} from '../electron/services/cbg/types';

const REAL_CBG_URL =
  'https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ?app_share_from=share&from_shareid=2409150701728-FG5O0JGTO0PJSESV&share_price=546600&refer_sn=dfa2a0a0-00e3-11f2-bb67-efb38f1b9560&view_loc=link_weixin%7Ctag_key%3A%7B%22from_shareid%22%3A%222409150701728-FG5O0JGTO0PJSESV%22%7D&is_check_wx_login=0';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhxy-cbg-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('CBG URL parser (parseCbgUrl)', () => {
  it('parses the real CBG mweb share URL with share_price in fen', () => {
    const parsed = parseCbgUrl(REAL_CBG_URL);
    expect(parsed.isValid).toBe(true);
    expect(parsed.serverId).toBe('832');
    expect(parsed.ordersn).toBe('202612200001716-832-SSQVRM7XQDOQ');
    expect(parsed.sharePriceFen).toBe(546600);
    expect(parsed.normalizedUrl).toBe(
      'https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ',
    );
  });

  it('extracts CBG link from messy WeChat/QQ share copy text', () => {
    const messyShare = `【梦幻西游手游藏宝阁】#梦幻手游资源鉴定# 帮看看这个89女儿村值不值！\n${REAL_CBG_URL}，谢谢大佬！`;
    const parsed = parseCbgUrl(messyShare);
    expect(parsed.isValid).toBe(true);
    expect(parsed.serverId).toBe('832');
    expect(parsed.ordersn).toBe('202612200001716-832-SSQVRM7XQDOQ');
    expect(parsed.sharePriceFen).toBe(546600);
  });

  it('parses short /cgi/mweb/e/{serverId}/{ordersn} links', () => {
    const parsed = parseCbgUrl(
      'https://my.cbg.163.com/cgi/mweb/e/832/202612200001716-832-SSQVRM7XQDOQ?share_price=398000',
    );
    expect(parsed.isValid).toBe(true);
    expect(parsed.serverId).toBe('832');
    expect(parsed.ordersn).toBe('202612200001716-832-SSQVRM7XQDOQ');
    expect(parsed.sharePriceFen).toBe(398000);
  });

  it('parses query-param / desktop URLs and infers serverId from ordersn when omitted', () => {
    const parsed = parseCbgUrl(
      'https://my.cbg.163.com/cgi-bin/equipquery.py?act=buy_show_equip_info&ordersn=202612200001716-832-SSQVRM7XQDOQ',
    );
    expect(parsed.isValid).toBe(true);
    expect(parsed.serverId).toBe('832');
    expect(parsed.ordersn).toBe('202612200001716-832-SSQVRM7XQDOQ');
    expect(parsed.sharePriceFen).toBeUndefined();
  });

  it('rejects empty, malformed, wrong-domain, and missing-id URLs cleanly', () => {
    expect(parseCbgUrl('').isValid).toBe(false);
    expect(parseCbgUrl('not a url at all').isValid).toBe(false);
    expect(parseCbgUrl('https://xyq.cbg.163.com/equip?s=1&eid=2').isValid).toBe(false);
    expect(parseCbgUrl('https://my.cbg.163.com/cgi/mweb/').isValid).toBe(false);
  });
});

describe('CBG full decoder vs golden fixtures (cbg-sample-raw.json -> cbg-sample.json)', () => {
  it('decodes fixtures/cbg-sample-raw.json matching fixtures/cbg-sample.json across all subsystems', () => {
    const { rawJson, snapshot: golden } = loadBundledSampleFixture();
    const parsedUrl = parseCbgUrl(REAL_CBG_URL);

    const { snapshot, warnings } = decodeEquipDescToSnapshot(rawJson, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_direct',
      sourceUrl: parsedUrl.rawUrl,
      serverId: parsedUrl.serverId,
      ordersn: parsedUrl.ordersn,
      sharePriceFen: parsedUrl.sharePriceFen,
      capturedAt: golden.capturedAt,
    });

    // Basic metadata & pricing
    expect(snapshot.basic.name).toBe('空白太黑');
    expect(snapshot.basic.serverId).toBe('832');
    expect(snapshot.basic.serverName).toBe('七区·佳人有约');
    expect(snapshot.basic.sect).toBe('女儿村');
    expect(snapshot.basic.race).toBe('human');
    expect(snapshot.basic.role).toBe('seal');
    expect(snapshot.basic.level).toBe(89);
    expect(snapshot.basic.bracket).toBe(89);
    expect(snapshot.basic.score).toBe(47215);
    expect(snapshot.basic.priceRmb).toBe(5466);
    expect(snapshot.basic.priceFen).toBe(546600);
    expect(snapshot.basic.gender).toBe('女');

    // Currency & panel stats
    expect(snapshot.currency).toEqual(golden.currency);
    expect(snapshot.panel).toEqual(golden.panel);

    // 7 Equipments (6 equipped + 1 warehouse) with strict dual gem slots
    expect(snapshot.equipments).toHaveLength(7);
    expect(snapshot.equipments).toEqual(golden.equipments);
    for (const eq of snapshot.equipments) {
      expect(eq.gems).toHaveLength(2);
      expect(eq.gems[0].slotIndex).toBe(1);
      expect(eq.gems[1].slotIndex).toBe(2);
    }
    const weapon = snapshot.equipments.find((e) => e.slot === 'weapon' && e.equipped)!;
    expect(weapon.name).toBe('乾坤');
    expect(weapon.level).toBe(90);
    expect(weapon.isSimple).toBe(true);
    expect(weapon.gems[0]).toMatchObject({ gemType: '红纹石', level: 12, statValue: 72 });
    expect(weapon.meltStats).toMatchObject({ 物理伤害: -12, 治疗强度: -4, 法术伤害: 13, 耐力: -1 });

    const helmet = snapshot.equipments.find((e) => e.slot === 'helmet' && e.equipped)!;
    expect(helmet.stunts).toEqual(['罗汉金钟']);

    const belt = snapshot.equipments.find((e) => e.slot === 'belt' && e.equipped)!;
    expect(belt.hasAngry).toBe(true);

    const wareBelt = snapshot.equipments.find((e) => !e.equipped)!;
    expect(wareBelt.name).toBe('圣王坠');
    expect(wareBelt.stunts).toEqual(['破血狂攻']);
    expect(wareBelt.gems).toEqual([
      { slotIndex: 1, gemType: null, level: 0 },
      { slotIndex: 2, gemType: null, level: 0 },
    ]);

    // Qiling, Star Chart / Xingyin, Lunhui Ling
    expect(snapshot.qiling).toEqual(golden.qiling);
    expect(snapshot.qiling.activeSetName).toBe('水火不侵·两件');
    expect(snapshot.qiling.activePieceCount).toBe(2);

    expect(snapshot.starChart).toEqual(golden.starChart);
    expect(snapshot.starChart.activeSkillName).toBe('锁千秋');
    expect(snapshot.starChart.xingyins).toHaveLength(4);

    expect(snapshot.lunhui).toEqual(golden.lunhui);
    expect(snapshot.lunhui).toHaveLength(6);
    expect(snapshot.lunhui[0].name).toBe('冲冠令');
    expect(snapshot.lunhui[0].mainStats).toEqual({
      '头部器灵物理防御(%)': 60.3,
      物理防御: 7,
    });
    expect(snapshot.lunhui[0].affixes).toEqual(['套装:开洞天', '通灵:6.45%']);

    // Fabao (33 total, verifying yin/yang & four-symbol decoding)
    expect(snapshot.fabao).toEqual(golden.fabao);
    expect(snapshot.fabao).toHaveLength(33);
    const schoolFabao = snapshot.fabao.find((f) => f.name === '沁香花藤')!;
    expect(schoolFabao.equipped).toBe(true);
    expect(schoolFabao.sixiang).toBe('taiyang');
    expect(schoolFabao.orbs.every((o) => o.polarity === 'yang')).toBe(true);

    const doupeng = snapshot.fabao.find((f) => f.name === '降魔斗篷')!;
    expect(doupeng.sixiang).toBe('taiyin');
    expect(doupeng.orbs.every((o) => o.polarity === 'yin')).toBe(true);

    // Pets (10 total, aptitudes growth / 1000, neidan tiers, pet equips + star stones)
    expect(snapshot.pets).toEqual(golden.pets);
    expect(snapshot.pets).toHaveLength(10);
    const topPet = snapshot.pets.find((p) => p.name === '瞪你咋的')!;
    expect(topPet.species).toBe('惊奇泡泡');
    expect(topPet.aptitudes.growth).toBe(1.3);
    expect(topPet.inferredRole).toBe('starter_magic');
    expect(topPet.exclusiveNeidan).toEqual({ name: '惊叹调', level: 5 });
    expect(topPet.neidan.find((n) => n.name === '通灵法')?.tier).toBe('high');
    expect(topPet.ornamentSetEffect).toBe('统御技能:不屈');

    // Cultivation, Skills, Meridians, Potentials, Mounts, Inventory
    expect(snapshot.cultivation).toEqual(golden.cultivation);
    expect(snapshot.cultivation.schoolSkills).toHaveLength(9);
    expect(snapshot.cultivation.schoolSkills?.[0]).toEqual({ name: '红袖添香', level: 89 });

    expect(snapshot.meridians).toEqual(golden.meridians);
    expect(snapshot.meridians.unlockedNodes).toBe(16);
    expect(snapshot.meridians.embeddedCrystals).toHaveLength(7);

    expect(snapshot.potentials).toEqual(golden.potentials);
    expect(snapshot.mounts).toEqual(golden.mounts);
    expect(snapshot.mounts).toHaveLength(13);
    // Verify duplicate mount ornament cProp stats are summed (not overwritten!)
    const baolong = snapshot.mounts?.find((m) => m.name === '暴龙兽')!;
    expect(baolong.ornaments?.[0].stats).toEqual({ 速度: 8, 气血: 160 });
    const xuanjia = snapshot.mounts?.find((m) => m.name === '玄甲麟')!;
    expect(xuanjia.ornaments?.[0].stats).toEqual({ 气血: 200 });
    const wangyue = snapshot.mounts?.find((m) => m.name === '望月吼')!;
    expect(wangyue.ornaments?.[0].stats).toEqual({ 法术防御: 12, 法术伤害结果: 4 });
    expect(snapshot.inventoryHighlights).toEqual(golden.inventoryHighlights);
    expect(snapshot.rawPayloadHash).toBe(golden.rawPayloadHash);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('decodes real CBG fixture cbg-166-raw.json accurately (iWear bag gear, xingpan attrs, partial xiu, pet roles, standalone qiling)', () => {
    const raw166Path = path.resolve(process.cwd(), 'fixtures', 'cbg-166-raw.json');
    const raw166 = fs.readFileSync(raw166Path, 'utf8');
    const url166 =
      'https://my.cbg.163.com/cgi/mweb/equip/166/202603140101716-166-JB6XOKEXEAQW?view_loc=my_collect';
    const parsedUrl = parseCbgUrl(url166);
    expect(parsedUrl.isValid).toBe(true);
    expect(parsedUrl.serverId).toBe('166');

    const { snapshot } = decodeEquipDescToSnapshot(raw166, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_direct',
      sourceUrl: parsedUrl.rawUrl,
      serverId: parsedUrl.serverId,
      ordersn: parsedUrl.ordersn,
    });

    expect(snapshot.basic.name).toBe('ζ林深鹿з');
    expect(snapshot.basic.sect).toBe('普陀山');
    expect(snapshot.basic.level).toBe(115);
    expect(snapshot.basic.bracket).toBe(115);

    // Must NOT emit "人宠满修" when only attack xiu is 25 while magDef=24 and antiSeal/pet defs=20
    expect(snapshot.basic.highlightTags).not.toContain('人宠满修');

    // Five attributes include 星盘:平衡之力 (+2 all stats via p*XingPan)
    expect(snapshot.panel.constitution).toBe(118); // 115 + 0 + 1 + 2
    expect(snapshot.panel.magic).toBe(117); // 115 + 0 + 0 + 2
    expect(snapshot.panel.strength).toBe(117); // 115 + 0 + 0 + 2
    expect(snapshot.panel.endurance).toBe(505); // 445 + 57 + 1 + 2
    expect(snapshot.panel.agility).toBe(488); // 426 + 51 + 9 + 2

    // Critical regression check: item_equip.equip_list has 6 iWear=1 items and 2 iWear=0 bag weapons!
    const worn = snapshot.equipments.filter((e) => e.equipped);
    const bag = snapshot.equipments.filter((e) => !e.equipped);
    expect(worn).toHaveLength(6);
    expect(bag).toHaveLength(2);
    expect(bag.map((e) => e.name).sort()).toEqual(['流云', '胭脂']);

    const wornWeapons = worn.filter((e) => e.slot === 'weapon');
    expect(wornWeapons).toHaveLength(1);
    expect(wornWeapons[0].name).toBe('丹阳');
    expect(wornWeapons[0].level).toBe(100);
    expect(wornWeapons[0].gems[0]).toMatchObject({ gemType: '昆仑玉', level: 11, statValue: 88 });
    expect(wornWeapons[0].gems[1]).toMatchObject({ gemType: '昆仑玉', level: 11, statValue: 88 });

    // Standalone unequipped qiling pieces from item_list / ware_item_list decoded with equipped=false
    const bagQilings = snapshot.qiling.pieces.filter((p) => !p.equipped);
    expect(bagQilings.length).toBeGreaterThanOrEqual(2);
    expect(bagQilings.map((p) => p.name)).toEqual(
      expect.arrayContaining(['九天仙绫·器灵', '珠翠玉环·器灵']),
    );

    // Pet role classification: 2101-speed 雾中仙 carrying certification 奔雷咒 MUST be speed_support, NOT starter_magic!
    const wuzhongxian = snapshot.pets.find((p) => p.name === '雾中仙')!;
    expect(wuzhongxian.inferredRole).toBe('speed_support');
    expect(wuzhongxian.skills.find((s) => s.name === '奔雷咒')?.isSpecial).toBe(false);

    // Lv93 turtle 蚌仙子 (3631 HP, 314 speed, 1534 def) classified as turtle_revive
    const turtle = snapshot.pets.find((p) => p.name === '龟')!;
    expect(turtle.inferredRole).toBe('turtle_revive');
  });

  it('handles edge cases: zero gem slots, legacy prop remap, Lunhui cExPercentProp/cExAddProp & suits, inactive qiling, simple non-weapon tags', () => {
    const edgeRaw = {
      basic: {
        cName: '边界测试号',
        iSchool: 2,
        iGrade: 89,
        iSex: 1,
        iTotalScore: 40000,
        iWeaponSpiritSuit: 25005,
        iEquipSpiritSuitLevel: 0, // weapon has qiling but suit NOT activated!
        iLRuneSuit: 1,
        iRRuneSuit: 2,
        iHp_Max: 4500,
        iMp_Max: 2000,
        iDamage: 800,
        iDefense: 1500,
        iMagDam: 500,
        iMagDef: 1100,
        iSpeed: 1300,
      },
      item_equip: {
        equip_list: [
          {
            iWear: 1,
            iType: 3510,
            exinfo: {
              iPos: 5,
              iLevel: 90,
              Effect: '8|9|0|',
              Special: '0|',
              Gem: '0:0|6:10',
              cProp: '1:700|4:50',
            },
          },
          {
            iWear: 0,
            iType: 2711,
            exinfo: { iPos: 3, iLevel: 100, Gem: '', cProp: '3:600' },
          },
        ],
        rune_list: [
          {
            iType: 43807,
            exinfo: {
              iSeason: 1,
              iPos: 832,
              iLevel: 85,
              iSuit: 1,
              cPercentProp: '4:50',
              cExPercentProp: '4:10',
              cAddProp: '4:500',
              cExAddProp: '4:200',
            },
          },
        ],
      },
      mount: {
        mount_list: [
          {
            info: {
              iType: 4101,
              iExpire: 0,
              iSkill: 703,
              warebeastList: [],
              badgeList: [
                {
                  iType: 6011,
                  iGrade: 3,
                  cProp: '13:100|12:50|1:40|1:40',
                },
              ],
            },
          },
        ],
      },
      summon_child: {},
      fabao: {},
      skill: {
        iAttackXiu: 20,
        iPhyDefXiu: 20,
        iMagDefXiu: 20,
        iReFengXiu: 20,
        iBBAttackXiu: 20,
        iBBPhyDefXiu: 20,
        iBBMagDefXiu: 20,
        iBBReFengXiu: 19,
      },
      jingmai: {},
    };

    const { snapshot } = decodeEquipDescToSnapshot(edgeRaw, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_json_import',
      serverId: '832',
      ordersn: 'edge-832-TEST',
    });

    // Zero gem slot cleaned to null/0, second slot preserved
    const belt = snapshot.equipments.find((e) => e.equipped && e.slot === 'belt')!;
    expect(belt.gems).toEqual([
      { slotIndex: 1, gemType: null, level: 0 },
      { slotIndex: 2, gemType: '黑宝石', level: 10, statName: '速度', statValue: 80 },
    ]);
    expect(belt.stunts).toEqual([]);
    expect(belt.specialEffects).toEqual(['简易', '愤怒']);

    // Simple belt emits 90简易腰带 (NOT 90简易武器!), partial xiu does NOT emit 人宠满修
    expect(snapshot.basic.highlightTags).toContain('90简易腰带');
    expect(snapshot.basic.highlightTags).not.toContain('90简易武器');
    expect(snapshot.basic.highlightTags).not.toContain('人宠满修');

    // Activated Lunhui suits emitted in highlightTags
    expect(snapshot.basic.highlightTags).toContain('轮回:开洞天');
    expect(snapshot.basic.highlightTags).toContain('轮回:承天命');

    // Inactive qiling suit (suitLevel=0) must NOT claim activeSetName
    expect(snapshot.qiling.activeSetName).toBeNull();
    expect(snapshot.qiling.activePieceCount).toBe(0);

    // Lunhui merged cExPercentProp (50+10=60 -> 60*9000/10000=54%) and cExAddProp (500+200=700 -> 7)
    expect(snapshot.lunhui[0].mainStats).toEqual({
      '头部器灵物理防御(%)': 54,
      物理防御: 7,
    });

    // Legacy 47307 prop remap + duplicate stat accumulation on mount ornament
    expect(snapshot.mounts?.[0].ornaments?.[0].level).toBe(3);
    expect(snapshot.mounts?.[0].ornaments?.[0].stats).toEqual({
      物理伤害结果: 1,
      物理抗暴: 1,
      气血: 80,
    });
  });

  it('computes 64-bit silver/exp with 1e9 high-part multiplier and crit rates / 30', () => {
    const minimalRaw = {
      basic: {
        cName: '大富翁测试',
        iSchool: 2,
        iGrade: 69,
        iSex: 1,
        iTotalScore: 30000,
        iSilverHi: 2,
        iSilver: 123456789,
        iUpExpHi: 1,
        iUpExp: 500000000,
        iGold: 100000,
        iHp_Max: 3500,
        iMp_Max: 1500,
        iDamage: 800,
        iDefense: 1200,
        iMagDam: 500,
        iMagDef: 900,
        iSpeed: 1050,
        iCritical: 90,
        iMagCritical: 45,
        iReCritical: 60,
        iReMagCritical: 30,
      },
      item_equip: {},
      summon_child: {},
      fabao: {},
      skill: {},
      jingmai: {},
      mount: {},
    };

    const { snapshot } = decodeEquipDescToSnapshot(minimalRaw, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_json_import',
      serverId: '4',
      ordersn: 'test-4-ABCD',
    });

    expect(snapshot.currency.silver).toBe(2_123_456_789);
    expect(snapshot.currency.jingYan).toBe(1_500_000_000);
    expect(snapshot.panel.physCrit).toBe(3);
    expect(snapshot.panel.magicCrit).toBe(1.5);
    expect(snapshot.panel.physCritResist).toBe(2);
    expect(snapshot.panel.magicCritResist).toBe(1);
    expect(snapshot.basic.sect).toBe('方寸山');
    expect(snapshot.basic.bracket).toBe(69);
    expect(snapshot.basic.serverName).toBe('一区·再续前缘');
  });
});

describe('CBG Dictionary Manager & JS JSON extraction', () => {
  it('safely extracts JSON object from JS var assignment without eval', () => {
    const extracted = extractJsonObjectFromJs('var product_name="my"; var server_data = {"1":{"area_name":"一区"}};');
    expect(extracted).toEqual({ '1': { area_name: '一区' } });
    expect(() => extractJsonObjectFromJs('no braces here')).toThrow();
  });

  it('caches CDN dictionaries to disk and falls back gracefully offline', async () => {
    const cacheDir = makeTempDir();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('all_server_list.js')) {
        return new Response(
          'var server_data = {"99":{"area_name":"测试区","servers":[{"serverid":9999,"server_name":"测试服"}]}};',
          { status: 200, headers: { etag: '"srv-v1"' } },
        );
      }
      if (url.includes('game_auto_config.js')) {
        return new Response('var CBG_GAME_CONFIG = {"info_school":[[1,"大唐官府"],[11,"女儿村"]]};', {
          status: 200,
          headers: { etag: '"cfg-v1"' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const mgr = new CbgDictionaryManager({
      cacheDir,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const first = await mgr.getDictionaries({ allowNetwork: true });
    expect(first.warnings).toHaveLength(0);
    expect(first.dict.servers['9999']).toBe('测试区·测试服');
    expect(first.dict.servers['832']).toBe('七区·佳人有约'); // merged with offline fallback
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second call hits in-memory TTL cache -> zero additional fetches
    const second = await mgr.getDictionaries({ allowNetwork: true });
    expect(second.dict.servers['9999']).toBe('测试区·测试服');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // New manager instance with failing network loads persisted disk cache cleanly
    const failingFetch = vi.fn(async () => {
      throw new Error('offline');
    });
    const mgr2 = new CbgDictionaryManager({
      cacheDir,
      fetchFn: failingFetch as unknown as typeof fetch,
    });
    const third = await mgr2.getDictionaries({ allowNetwork: true });
    expect(third.dict.servers['9999']).toBe('测试区·测试服');
    expect(failingFetch).not.toHaveBeenCalled(); // disk cache still fresh
  });
});

describe('CbgService: importDirect, importJson, and error handling', () => {
  it('importDirect fetches get_equip_desc and decodes full CharacterSnapshot', async () => {
    const { rawJson } = loadBundledSampleFixture();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain('/cgi/api/get_equip_desc?serverid=832&ordersn=202612200001716-832-SSQVRM7XQDOQ');
      return new Response(rawJson, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const res = await svc.cbg.importDirect(REAL_CBG_URL);
    expect(res.ok).toBe(true);
    expect(res.snapshot?.sourceType).toBe('cbg_direct');
    expect(res.snapshot?.basic.name).toBe('空白太黑');
    expect(res.snapshot?.basic.priceRmb).toBe(5466);
    expect(res.snapshot?.equipments).toHaveLength(7);
    await svc.dispose();
  });

  it('importDirect gracefully flags requiresBrowser on SESSION_TIMEOUT, 404, 403, or HTML response', async () => {
    const scenarios = [
      new Response(JSON.stringify({ status: 2, status_code: 'SESSION_TIMEOUT', msg: '请先登录再查看' }), {
        status: 200,
      }),
      new Response('Not Found', { status: 404 }),
      new Response('Forbidden', { status: 403 }),
      new Response('<html><body>请登录</body></html>', { status: 200 }),
    ];

    for (const mockRes of scenarios) {
      const svc = createCbgService({
        cacheDir: makeTempDir(),
        disableCdnDictionaries: true,
        fetchFn: (async () => mockRes) as unknown as typeof fetch,
      });
      const res = await svc.cbg.importDirect(REAL_CBG_URL);
      expect(res.ok).toBe(false);
      expect(res.requiresBrowser).toBe(true);
      expect(res.error).toBeTruthy();
      await svc.dispose();
    }
  });

  it('importJson supports raw equip_desc, get_equip_detail envelope, and already-decoded CharacterSnapshot', async () => {
    const { rawJson, snapshot: golden } = loadBundledSampleFixture();
    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
    });

    // 1. Raw equip_desc JSON string + sourceUrl
    const rawRes = await svc.cbg.importJson(rawJson, REAL_CBG_URL);
    expect(rawRes.ok).toBe(true);
    expect(rawRes.snapshot?.sourceType).toBe('cbg_json_import');
    expect(rawRes.snapshot?.basic.name).toBe('空白太黑');
    expect(rawRes.snapshot?.basic.priceRmb).toBe(5466);

    // 2. get_equip_detail envelope (live price overrides share_price, highlights merged)
    const rawOuter = JSON.parse(rawJson) as { equip_desc: string };
    const detailEnvelopePayload = {
      status: 1,
      equip: {
        serverid: 832,
        server_name: '佳人有约',
        ordersn: '202612200001716-832-SSQVRM7XQDOQ',
        price: 520000,
        highlights: ['官服热门区', '满修女儿村'],
        equip_desc: rawOuter.equip_desc,
      },
    };
    const detailRes = await svc.cbg.importJson(detailEnvelopePayload);
    expect(detailRes.ok).toBe(true);
    expect(detailRes.snapshot?.basic.priceRmb).toBe(5200);
    expect(detailRes.snapshot?.basic.priceFen).toBe(520000);
    expect(detailRes.snapshot?.basic.highlightTags).toContain('官服热门区');

    // 3. Already-decoded CharacterSnapshot JSON
    const decodedRes = await svc.cbg.importJson(golden as unknown as Record<string, unknown>);
    expect(decodedRes.ok).toBe(true);
    expect(decodedRes.snapshot?.sourceType).toBe('cbg_json_import');
    expect(decodedRes.snapshot?.basic.name).toBe('空白太黑');

    // 4. Invalid inputs
    const badSyntax = await svc.cbg.importJson('{invalid json');
    expect(badSyntax.ok).toBe(false);
    expect(badSyntax.error).toContain('JSON 解析失败');

    const badArray = await svc.cbg.importJson('[1,2,3]');
    expect(badArray.ok).toBe(false);

    const badObj = await svc.cbg.importJson({ hello: 'world' });
    expect(badObj.ok).toBe(false);

    await svc.dispose();
  });
});

describe('CbgService Tier-2 embedded BrowserWindow + CDP capture', () => {
  it('captures get_equip_detail + equipdesc JSON via CDP and extracts with live price', async () => {
    const { rawJson } = loadBundledSampleFixture();
    const emittedEvents: CbgBrowserEvent[] = [];

    const mockState: {
      debuggerMessageHandler:
        | ((_e: unknown, method: string, params: Record<string, unknown>) => void)
        | null;
      navHandler: ((_e: unknown, url: string) => void) | null;
      closedHandler: (() => void) | null;
      attached: boolean;
      destroyed: boolean;
      loadedUrl: string;
      capturedWindowOptions: Record<string, unknown> | null;
    } = {
      debuggerMessageHandler: null,
      navHandler: null,
      closedHandler: null,
      attached: false,
      destroyed: false,
      loadedUrl: '',
      capturedWindowOptions: null,
    };

    const responseBodies: Record<string, string> = {
      'req-detail': JSON.stringify({
        status: 1,
        equip: {
          serverid: 832,
          server_name: '七区·佳人有约',
          ordersn: '202612200001716-832-SSQVRM7XQDOQ',
          price: 518800,
          highlights: ['实时降价', '90简易12段'],
        },
      }),
      'req-desc': rawJson,
    };

    class MockBrowserWindow implements ElectronCbgBrowserWindow {
      webContents = {
        debugger: {
          attach: vi.fn(() => {
            mockState.attached = true;
          }),
          detach: vi.fn(() => {
            mockState.attached = false;
          }),
          isAttached: () => mockState.attached,
          sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
            if (method === 'Network.getResponseBody') {
              const id = String(params?.requestId ?? '');
              return { body: responseBodies[id] ?? '', base64Encoded: false };
            }
            return {};
          }),
          on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
            if (event === 'message') {
              mockState.debuggerMessageHandler =
                listener as typeof mockState.debuggerMessageHandler;
            }
          }),
        },
        getURL: () => mockState.loadedUrl,
        executeJavaScript: vi.fn(async () => ({
          href: mockState.loadedUrl,
          title: '藏宝阁',
          priceText: '5188',
        })),
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          if (event === 'did-navigate') {
            mockState.navHandler = listener as typeof mockState.navHandler;
          }
        }),
      };

      constructor(opts: Record<string, unknown>) {
        mockState.capturedWindowOptions = opts;
      }

      isDestroyed = () => mockState.destroyed;
      loadURL = vi.fn(async (url: string) => {
        mockState.loadedUrl = url;
        mockState.navHandler?.({}, url);
      });
      show = vi.fn();
      focus = vi.fn();
      close = vi.fn(() => {
        mockState.destroyed = true;
        mockState.closedHandler?.();
      });
      on = vi.fn((event: string, listener: () => void) => {
        if (event === 'closed') mockState.closedHandler = listener;
      });
    }

    const mockRuntime: ElectronCbgRuntime = {
      BrowserWindow: MockBrowserWindow,
    };

    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      electronRuntime: mockRuntime,
      events: {
        emitCbgBrowserEvent: (ev) => emittedEvents.push(ev),
      },
    });

    const openState = await svc.cbg.openBrowser(REAL_CBG_URL);
    expect(openState.isOpen).toBe(true);
    expect(openState.detectedServerId).toBe('832');
    expect(openState.detectedOrdersn).toBe('202612200001716-832-SSQVRM7XQDOQ');
    const webPrefs = mockState.capturedWindowOptions?.webPreferences as Record<string, unknown>;
    expect(webPrefs).toMatchObject({
      partition: 'persist:cbg',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
    expect(mockState.attached).toBe(true);

    // Simulate CDP capturing get_equip_detail and CDN equipdesc/*.json
    mockState.debuggerMessageHandler?.({}, 'Network.responseReceived', {
      requestId: 'req-detail',
      response: { url: 'https://my.cbg.163.com/cgi/api/get_equip_detail', status: 200 },
    });
    mockState.debuggerMessageHandler?.({}, 'Network.loadingFinished', { requestId: 'req-detail' });

    mockState.debuggerMessageHandler?.({}, 'Network.responseReceived', {
      requestId: 'req-desc',
      response: {
        url: 'https://cbg-other-desc.res.netease.com/my/static/equipdesc/202612200001716-832-SSQVRM7XQDOQ.json',
        status: 200,
      },
    });
    mockState.debuggerMessageHandler?.({}, 'Network.loadingFinished', { requestId: 'req-desc' });

    // Wait a microtask tick for async Network.getResponseBody handlers
    await new Promise((r) => setTimeout(r, 20));

    const readyState = await svc.cbg.getBrowserState();
    expect(readyState.canExtract).toBe(true);
    expect(emittedEvents.some((e) => e.type === 'ready_to_extract')).toBe(true);

    const extracted = await svc.cbg.extractFromBrowser();
    expect(extracted.ok).toBe(true);
    expect(extracted.snapshot?.sourceType).toBe('cbg_browser');
    expect(extracted.snapshot?.basic.name).toBe('空白太黑');
    expect(extracted.snapshot?.basic.priceRmb).toBe(5188);
    expect(extracted.snapshot?.basic.priceFen).toBe(518800);
    expect(extracted.snapshot?.basic.highlightTags).toContain('实时降价');
    expect(emittedEvents.some((e) => e.type === 'extracted')).toBe(true);

    await svc.dispose();
    expect(mockState.attached).toBe(false);
    expect((await svc.cbg.getBrowserState()).isOpen).toBe(false);
  });

  it('returns clear Chinese error when extractFromBrowser is called without an open browser', async () => {
    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      electronRuntime: null,
    });
    const res = await svc.cbg.extractFromBrowser();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('尚未打开');
    await svc.dispose();
  });

  it('blocks file://, javascript:, data:, and non-NetEase URLs in openBrowser without calling loadURL', async () => {
    const loadSpy = vi.fn();
    let windowCtorCalls = 0;

    class SpyWindow implements ElectronCbgBrowserWindow {
      webContents = {
        debugger: {
          attach: vi.fn(),
          detach: vi.fn(),
          isAttached: () => false,
          sendCommand: vi.fn(async () => ({})),
          on: vi.fn(),
        },
        getURL: () => '',
        executeJavaScript: vi.fn(async () => null),
        on: vi.fn(),
      };
      constructor() {
        windowCtorCalls++;
      }
      isDestroyed = () => false;
      loadURL = loadSpy;
      show = vi.fn();
      focus = vi.fn();
      close = vi.fn();
      on = vi.fn();
    }

    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      electronRuntime: { BrowserWindow: SpyWindow },
    });

    await expect(svc.cbg.openBrowser('file:///etc/passwd')).rejects.toThrow('非 HTTP(S)');
    await expect(svc.cbg.openBrowser('file:///C:/Windows/win.ini')).rejects.toThrow('非 HTTP(S)');
    await expect(svc.cbg.openBrowser('javascript:alert(1)')).rejects.toThrow('非 HTTP(S)');
    await expect(svc.cbg.openBrowser('data:text/html,<script>alert(1)</script>')).rejects.toThrow(
      '非 HTTP(S)',
    );
    await expect(svc.cbg.openBrowser('https://evil.example.com/steal')).rejects.toThrow(
      '网易藏宝阁域名',
    );

    expect(windowCtorCalls).toBe(0);
    expect(loadSpy).not.toHaveBeenCalled();
    await svc.dispose();
  });

  it('handles plain non-URL text gracefully and enforces setWindowOpenHandler + will-navigate guards', async () => {
    const loadedUrls: string[] = [];
    let popupHandler: ((details: { url: string }) => { action: 'allow' | 'deny' }) | null = null;
    let willNavigateHandler:
      | ((event: { preventDefault?: () => void }, url: string) => void)
      | null = null;
    let capturedPrefs: Record<string, unknown> | null = null;

    class GuardedWindow implements ElectronCbgBrowserWindow {
      webContents = {
        debugger: {
          attach: vi.fn(),
          detach: vi.fn(),
          isAttached: () => false,
          sendCommand: vi.fn(async () => ({})),
          on: vi.fn(),
        },
        getURL: () => loadedUrls[loadedUrls.length - 1] ?? '',
        executeJavaScript: vi.fn(async () => null),
        setWindowOpenHandler: vi.fn(
          (handler: (details: { url: string }) => { action: 'allow' | 'deny' }) => {
            popupHandler = handler;
          },
        ),
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          if (event === 'will-navigate') {
            willNavigateHandler = listener as typeof willNavigateHandler;
          }
        }),
      };
      constructor(opts: Record<string, unknown>) {
        capturedPrefs = (opts.webPreferences as Record<string, unknown>) ?? null;
      }
      isDestroyed = () => false;
      loadURL = vi.fn(async (u: string) => {
        loadedUrls.push(u);
      });
      show = vi.fn();
      focus = vi.fn();
      close = vi.fn();
      on = vi.fn();
    }

    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      electronRuntime: { BrowserWindow: GuardedWindow },
    });

    // Plain non-URL text falls back to CBG home cleanly without throwing ERR_INVALID_URL
    const state = await svc.cbg.openBrowser('帮我看看这个89女儿村值不值得买');
    expect(state.isOpen).toBe(true);
    expect(loadedUrls[0]).toBe('https://my.cbg.163.com/cgi/mweb/');
    expect(capturedPrefs).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: 'persist:cbg',
    });

    // setWindowOpenHandler always denies child popups, navigates safe CBG URLs in-window, ignores bad URLs
    expect(popupHandler).toBeTruthy();
    const safePopupDecision = popupHandler!({
      url: 'https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ',
    });
    expect(safePopupDecision).toEqual({ action: 'deny' });
    expect(loadedUrls[loadedUrls.length - 1]).toBe(
      'https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ',
    );

    const countBeforeBadPopup = loadedUrls.length;
    expect(popupHandler!({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    expect(popupHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(popupHandler!({ url: 'https://evil.example.com' })).toEqual({ action: 'deny' });
    expect(loadedUrls).toHaveLength(countBeforeBadPopup);

    // will-navigate blocks non-HTTP(S) schemes
    expect(willNavigateHandler).toBeTruthy();
    const preventFile = vi.fn();
    willNavigateHandler!({ preventDefault: preventFile }, 'file:///etc/passwd');
    expect(preventFile).toHaveBeenCalledTimes(1);

    const preventHttps = vi.fn();
    willNavigateHandler!({ preventDefault: preventHttps }, 'https://my.cbg.163.com/cgi/mweb/');
    expect(preventHttps).not.toHaveBeenCalled();

    await svc.dispose();
  });

  it('ignores stale captured detail/equip_desc when browser URL switches to a different ordersn', async () => {
    const { rawJson: raw832 } = loadBundledSampleFixture();
    const raw166 = fs.readFileSync(
      path.resolve(process.cwd(), 'fixtures', 'cbg-166-raw.json'),
      'utf8',
    );
    const url166 =
      'https://my.cbg.163.com/cgi/mweb/equip/166/202603140101716-166-JB6XOKEXEAQW';

    const mockState = {
      attached: false,
      destroyed: false,
      loadedUrl: '',
      debuggerMessageHandler: null as
        | ((ev: unknown, method: string, params: Record<string, unknown>) => void)
        | null,
    };

    const responseBodies: Record<string, string> = {
      'req-detail-832': JSON.stringify({
        status: 1,
        equip: {
          serverid: 832,
          server_name: '七区·佳人有约',
          ordersn: '202612200001716-832-SSQVRM7XQDOQ',
          price: 518800,
          highlights: ['旧角色标签'],
        },
      }),
      'req-desc-832': raw832,
    };

    class StaleGuardWindow implements ElectronCbgBrowserWindow {
      webContents = {
        debugger: {
          attach: vi.fn(() => {
            mockState.attached = true;
          }),
          detach: vi.fn(() => {
            mockState.attached = false;
          }),
          isAttached: () => mockState.attached,
          sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
            if (method === 'Network.getResponseBody') {
              return { body: responseBodies[String(params?.requestId ?? '')] ?? '', base64Encoded: false };
            }
            return {};
          }),
          on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
            if (event === 'message') {
              mockState.debuggerMessageHandler =
                listener as typeof mockState.debuggerMessageHandler;
            }
          }),
        },
        getURL: () => mockState.loadedUrl,
        executeJavaScript: vi.fn(async () => ({
          href: mockState.loadedUrl,
          title: '藏宝阁',
        })),
        on: vi.fn(),
      };
      isDestroyed = () => mockState.destroyed;
      loadURL = vi.fn(async (url: string) => {
        mockState.loadedUrl = url;
      });
      show = vi.fn();
      focus = vi.fn();
      close = vi.fn(() => {
        mockState.destroyed = true;
      });
      on = vi.fn();
    }

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('202603140101716-166-JB6XOKEXEAQW')) {
        return new Response(raw166, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const svc = createCbgService({
      cacheDir: makeTempDir(),
      disableCdnDictionaries: true,
      electronRuntime: { BrowserWindow: StaleGuardWindow },
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    // Open character A (832) and capture its CDP responses
    await svc.cbg.openBrowser(REAL_CBG_URL);
    mockState.debuggerMessageHandler?.({}, 'Network.responseReceived', {
      requestId: 'req-detail-832',
      response: { url: 'https://my.cbg.163.com/cgi/api/get_equip_detail', status: 200 },
    });
    mockState.debuggerMessageHandler?.({}, 'Network.loadingFinished', {
      requestId: 'req-detail-832',
    });
    mockState.debuggerMessageHandler?.({}, 'Network.responseReceived', {
      requestId: 'req-desc-832',
      response: {
        url: 'https://my.cbg.163.com/cgi/api/get_equip_desc?serverid=832&ordersn=202612200001716-832-SSQVRM7XQDOQ',
        status: 200,
      },
    });
    mockState.debuggerMessageHandler?.({}, 'Network.loadingFinished', {
      requestId: 'req-desc-832',
    });
    await new Promise((r) => setTimeout(r, 20));

    // Simulate SPA route jump directly to character B (166) without did-navigate firing
    mockState.loadedUrl = url166;

    const extracted = await svc.cbg.extractFromBrowser();
    expect(extracted.ok).toBe(true);
    expect(extracted.snapshot?.basic.ordersn).toBe('202603140101716-166-JB6XOKEXEAQW');
    expect(extracted.snapshot?.basic.name).toBe('ζ林深鹿з');
    // Must NOT carry stale price or highlights from character A (832)!
    expect(extracted.snapshot?.basic.priceFen).not.toBe(518800);
    expect(extracted.snapshot?.basic.highlightTags ?? []).not.toContain('旧角色标签');

    await svc.dispose();
  });
});
