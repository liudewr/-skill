// 本地文献检索（SQLite LIKE 精确子串，效果优先）
// 检索返回完整条目原文 + locator，不做省 token 的摘要裁剪。
// 多关键词：AND 关系，全部命中的条目优先。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DB_FILE = process.env.QIHUANG_DB_FILE || join(__dirname, '..', '..', 'data', 'index.db')

export function dbReady() { return existsSync(DB_FILE) }

// 无本地库时的云端降级包：不硬报错，引导宿主 AI 用自身知识/联网检索回答，
// 但输出与证据登记必须标"未经本地校勘库核验"，verified=false（发布前须人工核对原文）。
// 服务器不自行联网：无统一中医文献 API，来源与许可不可控，云端判断交给宿主 AI 并留痕。
function cloudFallback(kind, query) {
  return {
    ready: false,
    mode: 'CLOUD_FALLBACK',
    keyword: query,
    hits: [],
    count: 0,
    instructions: [
      `本地校勘文献库未安装（${kind}：${query || '（空）'}）。按以下降级流程处理：`,
      '1. 你可以用自身知识或联网检索回答该文献需求（如《针灸甲乙经》相关条文），但必须逐条标注【云端/模型知识，未经本地校勘库核验】。',
      '2. 不得把模型记忆冒充古籍原文；无法给出确切原文时，只给学术综述并明说"原文未核"。',
      '3. 若登记证据（qihuang_evidence_add），必须 verified=false 并注明来源网址/出处；verify_citations 会按"待核实"拦截发布，须人工核对原文后才能转为 verified=true。',
      '4. 需要与本库相同的精细检索/整章还原能力时，按 scripts/ 管线自行下载数据建库（data/index.db），即可获得 T1 校勘本定位能力。',
    ].join('\n'),
  }
}

/**
 * 检索本地文献。
 * @param {string} keyword 关键词，空格分隔多词（AND）
 * @param {object} opts
 * @param {string} opts.book 限定书名（模糊匹配）
 * @param {number} opts.limit 最多返回条数，默认 10，上限 20
 * @param {string} opts.mode passage=只返回命中条文（默认）；chapter=另附首条命中所在的整章原文
 * @returns {{ready:boolean, hits:object[], count:number, total:number, chapterBlock?:object}}
 *
 * chapter 模式定位规则：取 tier 排序后的首条命中，按 (book, chapter) 取该章全部条目，
 * 依 id 升序还原原篇。T1 校勘本（伤寒论篇·条结构）可精确还原；T2 语料的章名是语料标题，
 * 同标题聚合不保证原文相邻，返回时以 note 标注。
 */
export function searchLiterature(keyword, { book = null, limit = 10, mode = 'passage' } = {}) {
  if (!dbReady()) return cloudFallback('检索', keyword)

  const terms = String(keyword || '').split(/[\s,，、]+/).filter(t => t.length >= 1)
  if (!terms.length) return { ready: true, hits: [], count: 0, total: 0, error: '关键词为空' }

  const n = Math.min(Math.max(Number(limit) || 10, 1), 20)
  const db = new DatabaseSync(DB_FILE, { readOnly: true })

  // 关键词同时匹配正文与篇名（篇名只在 chapter 字段，如「上古天真」不出现在正文）
  const where = terms.map(() => '(text LIKE ? OR chapter LIKE ?)').join(' AND ')
  const params = terms.flatMap(t => [`%${t}%`, `%${t}%`])
  let sql = `SELECT id, book, chapter, text, chars, tier, edition FROM passages WHERE ${where} AND book != '__META__'`
  if (book) { sql += ' AND book LIKE ?'; params.push(`%${book}%`) }

  // H4：候选选取必须先在 SQL 内按 tier 排序（T1 字典序在 T2 前）再截断。
  // 旧实现先 LIMIT 300 再内存排序——T2 行号在前，常用词的前 300 候选被 T2 占满，T1 永远进不了候选。
  sql += ' ORDER BY tier, id LIMIT 600'
  const rows = db.prepare(sql).all(...params)

  const scored = rows.map(r => {
    let score = 0
    for (const t of terms) score += (r.text.split(t).length - 1)
    return { ...r, score }
  }).sort((a, b) =>
    (a.tier === b.tier ? b.score - a.score || b.chars - a.chars : a.tier === 'T1' ? -1 : 1))

  // chapter 模式：首条命中所在的整章
  let chapterBlock = null
  if (mode === 'chapter' && scored.length) {
    const first = scored[0]
    if (!first.chapter) {
      chapterBlock = { error: '首条命中无章节标注，无法取整章', book: first.book, chapter: '' }
    } else {
      const chRows = db.prepare(
        'SELECT id, book, chapter, text, tier FROM passages WHERE book = ? AND chapter = ? ORDER BY id'
      ).all(first.book, first.chapter)
      chapterBlock = {
        book: first.book,
        chapter: first.chapter,
        tier: first.tier || 'T2',
        count: chRows.length,
        note: first.tier === 'T1' ? 'T1 校勘本，整章按原篇顺序精确还原' : 'T2 扩展语料，同标题聚合，不保证原文相邻',
        passages: chRows.map(r => ({
          id: r.id,
          locator: `${r.book}·${r.chapter}`,
          text: r.text,
        })),
      }
    }
  }

  const total = db.prepare('SELECT COUNT(*) AS n FROM passages WHERE book != ?').get('__META__').n
  db.close()

  const hits = scored.slice(0, n).map(r => ({
    id: r.id,
    book: r.book,
    chapter: r.chapter,
    tier: r.tier || 'T2',
    edition: r.edition || '',
    locator: `${r.book}${r.chapter ? `·${r.chapter}` : ''}`,
    text: r.text,
    score: r.score,
  }))

  const result = { ready: true, hits, count: hits.length, total }
  if (mode === 'chapter') result.chapterBlock = chapterBlock
  return result
}

/**
 * 按定位取原文：id 精确取，或 (book, chapter) 取整章。
 * 供证据登记挂链、原文核验使用。
 */
export function getLiterature({ id = null, book = null, chapter = null } = {}) {
  if (!dbReady()) return cloudFallback('取原文', book ? `${book}·${chapter || ''}` : `id=${id}`)
  const db = new DatabaseSync(DB_FILE, { readOnly: true })
  let rows
  if (id != null) {
    rows = db.prepare(
      "SELECT id, book, chapter, text, chars, tier, edition FROM passages WHERE id = ? AND book != '__META__'"
    ).all(Number(id))
  } else if (book && chapter) {
    rows = db.prepare(
      "SELECT id, book, chapter, text, chars, tier, edition FROM passages WHERE book = ? AND chapter = ? ORDER BY id"
    ).all(book, chapter)
  } else {
    db.close()
    return { ready: true, error: '需给 id，或 book+chapter 组合', passages: [] }
  }
  db.close()
  const passages = rows.map(r => ({
    id: r.id,
    locator: `${r.book}${r.chapter ? `·${r.chapter}` : ''}`,
    tier: r.tier || 'T2',
    edition: r.edition || '',
    text: r.text,
    chars: r.chars,
  }))
  return { ready: true, count: passages.length, passages }
}
