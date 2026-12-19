// 八纲正交合成器：寒热（三审）× 表里 × 虚实，独立评估后组合，含矛盾检测。
// 原则：三维度正交，不共用投票池；信息不足的维度禁止被其他维度高分掩盖；
// 去脉场景下虚实仅靠喜按/拒按/病程/体力，出现矛盾指标直接禁止定论。
// 互斥指标同现（喜按+拒按、便溏+便秘等）一律视为信息矛盾，禁止合成，提示澄清。
const MUTEX_PAIRS = [
  { a: ['喜按', '按之舒服', '揉揉好些', '按压减轻'], b: ['拒按', '按着更痛', '不能碰', '按压加重'], label: '喜按与拒按并见' },
  { a: ['便溏', '大便稀溏', '大便不成形'], b: ['大便干结', '便秘'], label: '便溏与便秘并见' },
  { a: ['畏寒', '怕冷', '恶寒'], b: ['恶热', '怕热'], label: '畏寒与恶热并见' },
  { a: ['口渴喜冷饮', '喜冷饮'], b: ['喜热饮', '喜喝热水'], label: '喜冷饮与喜热饮并见' },
]

export function synthesize({ coldHeat, coldHeatConfidence, extra, text = '' }) {
  const dims = extra?.bagang?.dimensions || {}
  const score = (dim) => (dims[dim] || []).reduce((s, e) => s + e.weight, 0)

  const xu = score('虚'), shi = score('实')
  const biao = score('表'), li = score('里'), banbiao = score('半表半里')

  const conflicts = []
  // 互斥指标优先判定：任何一对同现即信息矛盾，禁止合成（防高分掩盖）
  for (const p of MUTEX_PAIRS) {
    if (p.a.some(k => text.includes(k)) && p.b.some(k => text.includes(k))) {
      conflicts.push(`${p.label}：症状描述存在自相矛盾，须先向用户澄清，禁止定论`)
    }
  }

  // 虚实判定（阈值 3：至少一条高权重规则或两条普通规则）
  let xuShi = '不足'
  if (xu >= 3 && shi >= 3 && Math.abs(xu - shi) < 2) xuShi = '冲突'
  else if (xu >= 3 && xu - shi >= 2) xuShi = '虚'
  else if (shi >= 3 && shi - xu >= 2) xuShi = '实'
  else if (xu >= 3 && shi >= 3) xuShi = '错杂'

  let biaoLi = '不足'
  if (banbiao >= 3) biaoLi = '半表半里'
  else if (biao >= 3 && biao - li >= 2) biaoLi = '表'
  else if (li >= 3 && li - biao >= 2) biaoLi = '里'
  else if (biao >= 3 && li >= 3) biaoLi = '冲突'

  if (xuShi === '冲突') conflicts.push('虚与实指标同时显著（去脉场景下无法裁断），禁止虚实定论')
  if (biaoLi === '冲突') conflicts.push('表与里指标并见，可能表里同病或信息混乱，禁止表里定论')
  if (coldHeat === '热' && xu >= 3 && shi >= 3) conflicts.push('热证下虚实指标并见，警惕虚热误作实热（或反之）')

  // 合成规则：仅在无冲突且相关维度明确时给出组合倾向
  const combined = []
  const canCombine = conflicts.length === 0 && coldHeat && coldHeatConfidence !== 'none'

  if (canCombine) {
    if (coldHeat === '热' && xuShi === '虚') combined.push({
      pattern: '虚热倾向', note: '阴虚内热方向。警惕误用苦寒直折（实热治法）；针灸以补阴为主，忌大汗大泻。', basis: '三审热 + 虚（潮热盗汗/五心烦热类指标）',
    })
    if (coldHeat === '热' && xuShi === '实') combined.push({
      pattern: '实热', note: '里热炽盛方向。清热泻实为法，针灸泻法。', basis: '三审热 + 实（高热烦渴/便秘/拒按类指标）',
    })
    if (coldHeat === '寒' && xuShi === '虚') combined.push({
      pattern: '虚寒', note: '阳虚生外寒方向。温补为法，针灸补法酌灸。', basis: '三审寒 + 虚（畏寒喜温/喜按/便溏类指标）',
    })
    if (coldHeat === '寒' && xuShi === '实') combined.push({
      pattern: '实寒', note: '寒邪直中方向。温散为法，针灸泻法酌灸。', basis: '三审寒 + 实（冷痛剧烈/拒按/新起类指标）',
    })
    if (biaoLi === '表' && coldHeat === '寒' && xuShi === '实') combined.push({
      pattern: '表实寒', note: '经典表实寒方向线索（麻黄汤类证候的辨证方向，仅作理论标注，不开方）。', basis: '表 + 寒 + 实',
    })
    if (biaoLi === '表' && coldHeat === '热' && xuShi === '实') combined.push({
      pattern: '表实热', note: '表热方向线索（辛凉解表方向，仅作理论标注）。', basis: '表 + 热 + 实',
    })
    if (biaoLi === '表' && coldHeat === '寒' && xuShi === '虚') combined.push({
      pattern: '表虚', note: '表虚不固方向线索（营卫不和方向，仅作理论标注）。', basis: '表 + 寒 + 虚',
    })
  }

  // 合成结论的效力边界
  let verdict
  if (conflicts.length) verdict = '禁止定论：存在证据冲突，须补问诊澄清'
  else if (!coldHeat) verdict = '寒热未定，不合成八纲结论'
  else if (!combined.length) {
    const missing = [xuShi === '不足' ? '虚实' : null, biaoLi === '不足' ? '表里' : null].filter(Boolean)
    verdict = missing.length
      ? `${missing.join('、')}证据不足，不强行合成完整八纲结论（仅有寒热=${coldHeat}）`
      : `寒热=${coldHeat}，但组合条件未满足，保留单维度结论`
  } else {
    verdict = `合成倾向：${combined.map(c => c.pattern).join('、')}（理论推演，非诊断结论）`
  }

  return {
    coldHeat: { value: coldHeat, confidence: coldHeatConfidence },
    biaoLi: { value: biaoLi, scores: { 表: biao, 里: li, 半表半里: banbiao } },
    xuShi: { value: xuShi, scores: { 虚: xu, 实: shi } },
    combined,
    conflicts,
    verdict,
    boundary: '去脉场景：虚实主要依赖喜按/拒按/病程/体力，证据强度有限，任何合成结论均须标注不确定性。',
  }
}
