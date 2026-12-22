import { applyArtifactPatches } from './json-patch.mjs';

// Paths originate from our validator. The model sees target IDs and values,
// never has to calculate indices or author mutation operations.
export function fieldRepairTargets(candidate, issues) {
  const targets = [];
  for (const issue of issues) {
    let path = issue.evidence;
    if (typeof path !== 'string') return [];
    if (!path.startsWith('/')) {
      if (!/^[A-Za-z]\w*(?:\[\d+\]|\.\w+)*$/u.test(path)) return [];
      path = '/' + path.replace(/\[(\d+)\]/g, '/$1').replace(/\./g, '/');
    }
    let value = candidate;
    for (const key of path.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return [];
      value = value[key];
    }
    let target = targets.find(target => target.path === path);
    if (!target) {
      target = { targetId: `field_${targets.length + 1}`, path, currentValue: value, valueType: Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value, issues: [] };
      targets.push(target);
    }
    target.issues.push({ code: issue.code, message: issue.message, suggestion: issue.suggestion });
  }
  return targets;
}

export function applyFieldUpdates(candidate, targets, updates) {
  if (!Array.isArray(updates) || updates.length !== targets.length || !targets.length) throw new Error('updates 必须为每个修订目标提供一次完整值');
  const seen = new Set();
  const patches = updates.map(update => {
    const target = targets.find(target => target.targetId === update?.targetId);
    if (!target || seen.has(target.targetId) || !Object.hasOwn(update, 'value')) throw new Error('修订目标缺失、重复或未知');
    seen.add(target.targetId);
    const valueType = Array.isArray(update.value) ? 'array' : update.value === null ? 'null' : typeof update.value;
    if (target.valueType !== 'null' && valueType !== target.valueType) throw new Error(`${target.targetId} 的值类型应为 ${target.valueType}`);
    return { op: 'replace', path: target.path, value: update.value };
  });
  return applyArtifactPatches(candidate, patches);
}
