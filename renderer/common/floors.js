/**
 * 楼层判定（纯函数，test/floors.test.js 覆盖）。
 *
 * floors: [{ key, name, extents: [{ height:[lo,hi], bounds?:[[[x1,z1],[x2,z2]], ...] }] }]，base 是默认层的 key。
 * 默认层没有 extents：凡是没落进其它层范围的都算默认层。
 */
const inBounds = (ext, x, z) => !ext.bounds || ext.bounds.some(([[x1, z1], [x2, z2]]) =>
  x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && z >= Math.min(z1, z2) && z <= Math.max(z1, z2));

/** 从 current 往上（dir=1）/ 往下（dir=-1）一层；到顶、到底就停在原层。floors 从下到上排 */
export function stepFloor(floors, current, dir) {
  const i = floors.findIndex((f) => f.key === current);
  const next = i < 0 ? null : floors[i + dir];
  return next ? next.key : current;
}

/** 某个高度属于哪一层 */
export function floorAt(floors, base, x, y, z) {
  for (const f of floors) {
    if (f.key === base) continue;
    if (f.extents.some((e) => y >= e.height[0] && y <= e.height[1] && inBounds(e, x, z))) return f.key;
  }
  return base;
}

/** 一段高度（楼里的地名、任务区域）碰到哪几层；只擦到一点边的不算 */
export function floorsInRange(floors, base, x, z, lo, hi) {
  const need = Math.min(1, (hi - lo) / 2);
  const out = new Set();
  let rest = [[lo, hi]]; // 还没被其它层占掉的高度，剩下的归默认层
  for (const f of floors) {
    if (f.key === base) continue;
    for (const e of f.extents) {
      if (!inBounds(e, x, z)) continue;
      const [a, b] = e.height;
      const overlap = Math.min(hi, b) - Math.max(lo, a);
      if (overlap > 0 && overlap >= need) out.add(f.key);
      rest = rest.flatMap(([p, q]) => [[p, Math.min(q, a)], [Math.max(p, b), q]].filter(([m, n]) => n > m));
    }
  }
  if (!out.size || rest.some(([p, q]) => q - p >= need)) out.add(base);
  return out;
}

/**
 * 一个点位出现在哪些层。
 * p.floor：数据里直接写明的楼层（中文 Wiki；任务点写的是楼层名）。该层没有高度范围时
 * （森林/灯塔的地下），"自动"永远切不过去，所以默认层也算上，免得一直是淡的。
 */
export function floorsOf(floors, base, p) {
  if (p.floor != null) {
    const f = floors.find((l) => l.key === String(p.floor) || l.name === p.floor);
    if (f) return new Set(f.key === base || f.extents.length ? [f.key] : [f.key, base]);
  }
  if (p.bottom != null || p.top != null) return floorsInRange(floors, base, p.x, p.z, p.bottom ?? -1e4, p.top ?? 1e4);
  return new Set([p.y == null ? base : floorAt(floors, base, p.x, p.y, p.z)]);
}
