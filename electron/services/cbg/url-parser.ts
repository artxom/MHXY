/**
 * CBG URL parser for Fantasy Westward Journey Mobile (my.cbg.163.com).
 * Handles mweb share links, short `/e/` links, query-param/desktop links,
 * and messy WeChat/QQ/App share text wrapping the URL.
 */

import type { ParsedCbgUrl } from '../../../src/shared/types';

const URL_IN_TEXT_RE = /https?:\/\/(?:my\.)?cbg\.163\.com\/[^\s"'<>，。！？）】》]+/i;
const PATH_EQUIP_RE = /\/cgi\/mweb\/(?:equip|e)\/(\d+)\/([A-Za-z0-9_-]+)/i;
const ORDERSN_SERVER_RE = /^\d+-(\d+)-[A-Za-z0-9]+$/;

export function parseCbgUrl(input: string): ParsedCbgUrl {
  const rawInput = typeof input === 'string' ? input.trim() : '';
  if (!rawInput) {
    return {
      rawUrl: '',
      serverId: '',
      ordersn: '',
      normalizedUrl: '',
      isValid: false,
      error: '请输入梦幻西游手游藏宝阁角色链接',
    };
  }

  // Extract CBG URL from surrounding share copy text if present
  const extracted = rawInput.match(URL_IN_TEXT_RE);
  const candidateUrl = (extracted ? extracted[0] : rawInput).replace(/[.,;!?，。；！？）》】]+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return {
      rawUrl: rawInput,
      serverId: '',
      ordersn: '',
      normalizedUrl: '',
      isValid: false,
      error: '无效的 URL 格式，请粘贴完整的藏宝阁分享链接',
    };
  }

  if (!/^my\.cbg\.163\.com$/i.test(parsed.hostname)) {
    return {
      rawUrl: candidateUrl,
      serverId: '',
      ordersn: '',
      normalizedUrl: '',
      isValid: false,
      error: `仅支持梦幻西游手游藏宝阁 (my.cbg.163.com) 链接，当前域名为 ${parsed.hostname}`,
    };
  }

  let serverId = '';
  let ordersn = '';

  const pathMatch = parsed.pathname.match(PATH_EQUIP_RE);
  if (pathMatch) {
    serverId = pathMatch[1];
    ordersn = pathMatch[2];
  } else {
    ordersn =
      parsed.searchParams.get('ordersn') ||
      parsed.searchParams.get('game_ordersn') ||
      parsed.searchParams.get('equip_sn') ||
      '';
    serverId =
      parsed.searchParams.get('serverid') ||
      parsed.searchParams.get('serverId') ||
      parsed.searchParams.get('server_id') ||
      '';

    if (!serverId && ordersn) {
      const snMatch = ordersn.match(ORDERSN_SERVER_RE);
      if (snMatch) {
        serverId = snMatch[1];
      }
    }
  }

  if (!serverId || !ordersn) {
    return {
      rawUrl: candidateUrl,
      serverId,
      ordersn,
      normalizedUrl: '',
      isValid: false,
      error: '未能从链接中解析出区服 ID (serverId) 或商品编号 (ordersn)',
    };
  }

  const sharePriceRaw = parsed.searchParams.get('share_price');
  const sharePriceFen =
    sharePriceRaw && /^\d+$/.test(sharePriceRaw) ? Number(sharePriceRaw) : undefined;

  return {
    rawUrl: candidateUrl,
    serverId,
    ordersn,
    normalizedUrl: `https://my.cbg.163.com/cgi/mweb/equip/${serverId}/${ordersn}`,
    ...(sharePriceFen !== undefined ? { sharePriceFen } : {}),
    isValid: true,
  };
}
