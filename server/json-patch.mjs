// A deliberately small JSON Patch subset for editing an existing model artifact.
// Never merge arbitrary objects or resolve inherited JavaScript properties.
export function applyArtifactPatches(candidate, patches) {
  if (!Array.isArray(patches) || !patches.length || patches.length > 256) throw new Error('patches 必须包含 1–256 项字段修改');
  const result = structuredClone(candidate);
  for (const [patchIndex, patch] of patches.entries()) {
    try {
      if (!patch || !['add', 'replace', 'remove'].includes(patch.op) || typeof patch.path !== 'string' || !patch.path.startsWith('/')) throw new Error('补丁需要 add/replace/remove 与 JSON Pointer 路径');
      const parts = patch.path.slice(1).split('/').map(part => {
        if (/~(?![01])/u.test(part)) throw new Error('补丁路径转义无效');
        const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
        if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('补丁路径包含禁止字段');
        return key;
      });
      if (parts.length > 40) throw new Error('补丁路径过深');
      let parent = result;
      const keyFor = (object, key, append = false) => {
        if (!object || typeof object !== 'object') throw new Error('补丁路径父节点不是对象');
        if (!Array.isArray(object)) return key;
        if (append && key === '-') return object.length;
        if (!/^(0|[1-9]\d*)$/u.test(key)) throw new Error('补丁数组索引无效');
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index >= object.length + (append ? 1 : 0)) throw new Error('补丁数组索引越界');
        return index;
      };
      for (const part of parts.slice(0, -1)) {
        const key = keyFor(parent, part);
        if (!Object.hasOwn(parent, key)) throw new Error('补丁路径不存在');
        parent = parent[key];
      }
      const key = keyFor(parent, parts.at(-1), patch.op === 'add');
      if (patch.op !== 'add' && !Object.hasOwn(parent, key)) throw new Error('待修改字段不存在');
      if (patch.op !== 'remove' && !Object.hasOwn(patch, 'value')) throw new Error('补丁缺少 value');
      if (Array.isArray(parent)) {
        if (patch.op === 'add') parent.splice(key, 0, structuredClone(patch.value));
        else if (patch.op === 'remove') parent.splice(key, 1);
        else parent[key] = structuredClone(patch.value);
      } else if (patch.op === 'remove') delete parent[key];
      else Object.defineProperty(parent, key, { value: structuredClone(patch.value), enumerable: true, configurable: true, writable: true });
    } catch (error) {
      throw new Error(`patches[${patchIndex}] ${typeof patch?.path === 'string' ? patch.path : '（无路径）'}：${error.message}`);
    }
  }
  return result;
}
