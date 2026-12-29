import type { SearchQueryInput } from '../../../src/shared/ipc';
import type { SearchHit } from '../../../src/shared/types';
import type { SqlJsDatabase } from './db';

export type SearchSourceType = SearchHit['sourceType'];

export interface UpsertSearchDocInput {
  id: string;
  sourceType: SearchSourceType;
  sourceRef: string;
  squadId?: string | null;
  title: string;
  content: string;
  updatedAt?: string;
}

interface SearchDocRow {
  id: string;
  source_type: string;
  source_ref: string;
  squad_id: string | null;
  title: string;
  content: string;
  tokens: string;
  updated_at: string;
  [key: string]: string | number | Uint8Array | null;
}

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]+/g;
const LATIN_RUN_RE = /[a-z0-9_]+/g;

/**
 * Tokenize mixed Chinese + English/numeric text into CJK bigrams and
 * lowercase alphanumeric tokens (preserving frequency for BM25 TF).
 */
export function tokenizeCjk(text: string): string[] {
  const normalized = text.toLowerCase();
  const tokens: string[] = [];

  const latinMatches = normalized.match(LATIN_RUN_RE);
  if (latinMatches) {
    for (const token of latinMatches) {
      tokens.push(token);
    }
  }

  const cjkRuns = normalized.match(CJK_RUN_RE);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.push(run);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          tokens.push(run.slice(i, i + 2));
        }
      }
    }
  }

  return tokens;
}

function buildSnippet(content: string, rawQuery: string, queryTokens: string[]): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (clean.length <= 180) {
    return clean;
  }

  const lower = clean.toLowerCase();
  const trimmedQuery = rawQuery.trim().toLowerCase();
  let matchPos = trimmedQuery.length > 0 ? lower.indexOf(trimmedQuery) : -1;

  if (matchPos === -1) {
    for (const tok of queryTokens) {
      const idx = lower.indexOf(tok);
      if (idx !== -1) {
        matchPos = idx;
        break;
      }
    }
  }

  if (matchPos === -1) {
    return `${clean.slice(0, 177)}...`;
  }

  const start = Math.max(0, matchPos - 55);
  const end = Math.min(clean.length, start + 180);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < clean.length ? '...' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

export class CjkSearchIndex {
  private readonly db: SqlJsDatabase;

  constructor(db: SqlJsDatabase) {
    this.db = db;
  }

  upsert(doc: UpsertSearchDocInput): void {
    const combined = `${doc.title}\n${doc.content}`;
    const tokens = tokenizeCjk(combined).join(' ');
    const updatedAt = doc.updatedAt ?? new Date().toISOString();

    this.db.run(
      `INSERT INTO search_documents
        (id, source_type, source_ref, squad_id, title, content, tokens, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         source_type = excluded.source_type,
         source_ref = excluded.source_ref,
         squad_id = excluded.squad_id,
         title = excluded.title,
         content = excluded.content,
         tokens = excluded.tokens,
         updated_at = excluded.updated_at`,
      [
        doc.id,
        doc.sourceType,
        doc.sourceRef,
        doc.squadId ?? null,
        doc.title,
        doc.content,
        tokens,
        updatedAt,
      ],
    );
  }

  deleteById(id: string): void {
    this.db.run('DELETE FROM search_documents WHERE id = ?', [id]);
  }

  deleteByPrefix(prefix: string): void {
    this.db.run('DELETE FROM search_documents WHERE id LIKE ?', [`${prefix}%`]);
  }

  replaceByPrefix(prefix: string, docs: UpsertSearchDocInput[]): void {
    this.db.transaction(() => {
      this.db.run('DELETE FROM search_documents WHERE id LIKE ?', [`${prefix}%`]);
      for (const doc of docs) {
        this.upsert(doc);
      }
    });
  }

  /**
   * Pure-TS Okapi BM25 over CJK bigrams + alphanumeric tokens with exact-phrase
   * and title boosts.
   */
  search(input: SearchQueryInput): SearchHit[] {
    const rawQuery = input.query.trim();
    if (!rawQuery) {
      return [];
    }

    const topK = Math.max(1, Math.min(input.topK ?? 8, 50));
    const queryTokens = Array.from(new Set(tokenizeCjk(rawQuery)));
    if (queryTokens.length === 0) {
      return [];
    }

    const whereClauses: string[] = [];
    const params: Array<string> = [];

    if (input.sourceTypes && input.sourceTypes.length > 0) {
      const placeholders = input.sourceTypes.map(() => '?').join(', ');
      whereClauses.push(`source_type IN (${placeholders})`);
      params.push(...input.sourceTypes);
    }

    if (input.squadId) {
      // Include docs scoped to this squad AND global docs (knowledge / global memory)
      whereClauses.push('(squad_id = ? OR squad_id IS NULL)');
      params.push(input.squadId);
    }

    const whereSql =
      whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = this.db.all<SearchDocRow>(
      `SELECT id, source_type, source_ref, squad_id, title, content, tokens, updated_at
       FROM search_documents
       ${whereSql}`,
      params,
    );

    if (rows.length === 0) {
      return [];
    }

    // Build per-doc term frequency maps and corpus document frequencies
    const docData = rows.map((row) => {
      const tokenList = row.tokens ? row.tokens.split(' ') : [];
      const tf = new Map<string, number>();
      for (const t of tokenList) {
        if (!t) continue;
        tf.set(t, (tf.get(t) ?? 0) + 1);
      }
      return {
        row,
        tf,
        length: Math.max(1, tokenList.length),
      };
    });

    const N = docData.length;
    const avgdl =
      docData.reduce((acc, item) => acc + item.length, 0) / Math.max(1, N);

    const df = new Map<string, number>();
    for (const qt of queryTokens) {
      let count = 0;
      for (const d of docData) {
        if (d.tf.has(qt)) {
          count += 1;
        }
      }
      df.set(qt, count);
    }

    const k1 = 1.5;
    const b = 0.75;
    const lowerQuery = rawQuery.toLowerCase();
    const subTerms = lowerQuery
      .split(/[\s,，。、；;!?！？/|]+/)
      .filter((part) => part.length >= 2);

    const scored: SearchHit[] = [];

    for (const d of docData) {
      let bm25 = 0;
      let matchedTerms = 0;

      for (const qt of queryTokens) {
        const freq = d.tf.get(qt) ?? 0;
        if (freq === 0) continue;
        matchedTerms += 1;
        const docFreq = df.get(qt) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + (b * d.length) / avgdl);
        bm25 += idf * ((freq * (k1 + 1)) / denom);
      }

      if (matchedTerms === 0) {
        continue;
      }

      // Coverage & exact-phrase / title boosts
      const coverage = matchedTerms / queryTokens.length;
      const lowerTitle = d.row.title.toLowerCase();
      const lowerContent = d.row.content.toLowerCase();

      let boost = 1 + coverage * 0.4;
      if (lowerTitle.includes(lowerQuery)) {
        boost += 1.25;
      } else if (lowerContent.includes(lowerQuery)) {
        boost += 0.65;
      } else if (subTerms.length > 0) {
        let subMatches = 0;
        for (const sub of subTerms) {
          if (lowerTitle.includes(sub) || lowerContent.includes(sub)) {
            subMatches += 1;
          }
        }
        boost += (subMatches / subTerms.length) * 0.45;
      }

      const finalScore = Number((bm25 * boost).toFixed(4));
      scored.push({
        id: d.row.id,
        sourceType: d.row.source_type as SearchSourceType,
        title: d.row.title,
        snippet: buildSnippet(d.row.content, rawQuery, queryTokens),
        score: finalScore,
        sourceRef: d.row.source_ref,
        timestamp: d.row.updated_at,
      });
    }

    scored.sort((a, bHit) => bHit.score - a.score);
    return scored.slice(0, topK);
  }
}
