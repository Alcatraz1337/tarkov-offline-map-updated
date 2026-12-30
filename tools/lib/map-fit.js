'use strict';

/**
 * 把中文 Wiki 互动地图的像素坐标 (px, py) 对齐到游戏世界坐标 (x, z)。
 *
 * Wiki 每张图用自己的画布尺寸与朝向，换算系数没有公开；但两边有大量"同一个东西"
 * （同 id 任务的点位、同名撤离点、同名地标），用它们做对应点即可反解：
 *   1) RANSAC 求相似变换，扛住"一个任务多个点、不知道谁对谁"的错配；
 *   2) 用内点最小二乘精修成仿射变换。
 * 拟合质量（内点数 / 中位误差）随结果返回，由调用方决定能不能用。
 */

const apply = (M, p) => ({
  x: M.X[0] * p.px + M.X[1] * p.py + M.X[2],
  z: M.Z[0] * p.px + M.Z[1] * p.py + M.Z[2],
});
const errorOf = (M, p) => { const g = apply(M, p); return Math.hypot(g.x - p.x, g.z - p.z); };

/**
 * 两对对应点确定一个相似变换。
 * 图片 y 轴朝下、游戏 z 轴朝北，所以换算必然带一次翻转（行列式为负）；
 * 地图本身从不镜像，把这一点定死，只有两个锚点的图（码头）也有唯一解。
 */
function similarity(a, b) {
  const flip = -1;
  const u = b.px - a.px, v = flip * (b.py - a.py), L = u * u + v * v;
  const dx = b.x - a.x, dz = b.z - a.z;
  const c = (dx * u + dz * v) / L, s = (dz * u - dx * v) / L;
  const X = [c, -s * flip, 0], Z = [s, c * flip, 0];
  X[2] = a.x - X[0] * a.px - X[1] * a.py;
  Z[2] = a.z - Z[0] * a.px - Z[1] * a.py;
  return { X, Z };
}

/** 最小二乘仿射（点太少或近乎共线时返回 null） */
function leastSquares(points) {
  const solve = (key) => {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
    for (const p of points) {
      const v = [p.px, p.py, 1];
      for (let i = 0; i < 3; i++) { b[i] += v[i] * p[key]; for (let j = 0; j < 3; j++) A[i][j] += v[i] * v[j]; }
    }
    for (let i = 0; i < 3; i++) {
      let r = i;
      for (let j = i + 1; j < 3; j++) if (Math.abs(A[j][i]) > Math.abs(A[r][i])) r = j;
      [A[i], A[r]] = [A[r], A[i]]; [b[i], b[r]] = [b[r], b[i]];
      if (Math.abs(A[i][i]) < 1e-6) return null;
      for (let j = 0; j < 3; j++) {
        if (j === i) continue;
        const f = A[j][i] / A[i][i];
        for (let c = i; c < 3; c++) A[j][c] -= f * A[i][c];
        b[j] -= f * b[i];
      }
    }
    return b.map((v, i) => v / A[i][i]);
  };
  const X = solve('x'), Z = solve('z');
  return X && Z ? { X, Z } : null;
}

/** 每个来源点只留误差最小、且在容差内的那条对应 */
function inliersOf(M, pairs, tol) {
  const best = new Map();
  for (const p of pairs) {
    const e = errorOf(M, p);
    if (e <= tol && (!best.has(p.src) || best.get(p.src).e > e)) best.set(p.src, { ...p, e });
  }
  return [...best.values()];
}

/**
 * @param {Array<{src:string,px:number,py:number,x:number,z:number}>} pairs 候选对应（可含错配）
 * @param {number} tol 内点容差（米）
 * @param {number} [min] 至少要有几个来源点
 * @returns {{M:object, inliers:Array, total:number, median:number}|null}
 */
function fitMap(pairs, tol, min = 3) {
  const total = new Set(pairs.map((p) => p.src)).size;
  if (total < min) return null;
  let seed = 7; // 固定种子：同样的输入每次得到同样的结果
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = () => pairs[Math.floor(rnd() * pairs.length)];
  const span = Math.hypot(
    Math.max(...pairs.map((p) => p.px)) - Math.min(...pairs.map((p) => p.px)),
    Math.max(...pairs.map((p) => p.py)) - Math.min(...pairs.map((p) => p.py)),
  );
  let best = null;
  for (let i = 0; i < 12000; i++) {
    const a = pick(), b = pick();
    if (Math.hypot(b.px - a.px, b.py - a.py) < span * 0.15 || Math.hypot(b.x - a.x, b.z - a.z) < 5) continue;
    const M = similarity(a, b);
    const n = inliersOf(M, pairs, tol).length;
    if (!best || n > best.n) best = { n, M };
  }
  if (!best) return null;
  // 精修：每轮只用误差不超过中位数 2.5 倍的点求解，把混进来的错配逐步剔掉
  let M = best.M;
  const median = (list) => list.map((p) => p.e).sort((a, b) => a - b)[list.length >> 1];
  let inliers = inliersOf(M, pairs, tol);
  for (let r = 0; r < 10 && inliers.length >= 6; r++) {
    const cut = Math.max(1, median(inliers) * 2.5);
    const next = leastSquares(inliers.filter((p) => p.e <= cut));
    if (!next) break;
    M = next;
    inliers = inliersOf(M, pairs, tol);
  }
  return { M, inliers, total, median: median(inliers) };
}

module.exports = { fitMap, apply };
