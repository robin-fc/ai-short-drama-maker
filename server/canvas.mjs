import { randomUUID } from 'node:crypto';
import { sceneNodes } from './demo.mjs';

export function removeNodes(project, nodes, invalidateDownstream, { preserveScenes = true } = {}) {
  const removed = new Set(nodes.map(({ id }) => id));
  // Invalidate all dependencies before removing any reference or node.
  for (const node of nodes) invalidateDownstream(project, node);
  const scenes = new Set(nodes.filter(({ type }) => type === 'image').map(({ sceneId }) => sceneId));
  const assets = new Set(nodes.filter(({ type }) => type === 'asset').map(({ visualAssetId }) => visualAssetId));
  for (const node of project.nodes) if (scenes.has(node.sceneId)) removed.add(node.id);
  // Keep the creator's settings, but never restore deleted output or task state.
  if (preserveScenes) {
    for (const episode of project.episodes) for (const scene of episode.scenes) {
      for (const node of project.nodes.filter(node => node.sceneId === scene.id && removed.has(node.id))) {
        if (!['image', 'video'].includes(node.type)) continue;
        (scene.mediaSettings ??= {})[node.type] = Object.fromEntries(
          ['prompt', 'inputText', 'provider', 'model', 'x', 'y', 'groupId']
            .filter(key => node[key] !== undefined).map(key => [key, node[key]]));
      }
    }
  }
  project.nodes = project.nodes.filter(({ id }) => !removed.has(id));
  project.visualAssets = (project.visualAssets ?? []).filter(({ id }) => !assets.has(id));
  for (const episode of project.episodes) {
    if (!preserveScenes) episode.scenes = episode.scenes.filter((scene) => !scenes.has(scene.id) && project.nodes.some(({ sceneId }) => sceneId === scene.id));
    for (const scene of episode.scenes) scene.visualAssetIds = (scene.visualAssetIds ?? []).filter((id) => !assets.has(id));
  }
  for (const node of project.nodes) {
    if (node.asset?.referenceSceneIds) node.asset.referenceSceneIds = node.asset.referenceSceneIds.filter((id) => !scenes.has(id));
  }
  project.job = { status: 'idle' };
}

export function pasteNodes(project, source, nodes, episodeId) {
  const episode = project.episodes.find(({ id }) => id === episodeId);
  if (!episode) throw new Error('请选择粘贴到的剧集。');
  const sceneIds = new Set(nodes.filter(({ sceneId }) => sceneId).map(({ sceneId }) => sceneId));
  if (episode.scenes.length + sceneIds.size > 60) throw new Error('一集最多支持 60 个分镜。');
  const sourceScenes = source.episodes.flatMap(({ scenes }) => scenes).filter(({ id }) => sceneIds.has(id));
  const assetIds = new Set([...nodes.filter(({ type }) => type === 'asset').map(({ visualAssetId }) => visualAssetId),
    ...sourceScenes.flatMap(({ visualAssetIds }) => visualAssetIds ?? [])]);
  const assetMap = new Map();
  const inserted = [];
  const explicitAssets = new Set(nodes.filter(({ type }) => type === 'asset').map(({ visualAssetId }) => visualAssetId));
  for (const asset of source.visualAssets ?? []) {
    if (!assetIds.has(asset.id)) continue;
    const existing = source.id === project.id && !explicitAssets.has(asset.id) && project.visualAssets?.find(({ id }) => id === asset.id);
    if (existing) { assetMap.set(asset.id, asset.id); continue; }
    const id = randomUUID();
    assetMap.set(asset.id, id);
    (project.visualAssets ??= []).push({ ...structuredClone(asset), id });
    const original = source.nodes.find((node) => node.type === 'asset' && node.visualAssetId === asset.id);
    if (original) {
      const node = { ...structuredClone(original), id: `asset-${randomUUID()}`, visualAssetId: id };
      delete node.groupId;
      node.x = (original.x ?? 278) + 48; node.y = (original.y ?? 0) + 48;
      inserted.push(node); project.nodes.push(node);
    }
  }
  const sceneMap = new Map();
  for (const original of sourceScenes) {
    const scene = { ...structuredClone(original), id: randomUUID(), title: `${original.title} · 副本`,
      visualAssetIds: (original.visualAssetIds ?? []).map((id) => assetMap.get(id)).filter(Boolean) };
    if (scene.shot) {
      const remap = id => assetMap.get(id) ?? id;
      if (Array.isArray(scene.shot.visibleCharacterIds)) scene.shot.visibleCharacterIds = scene.shot.visibleCharacterIds.map(remap);
      if (scene.shot.pov?.characterId) scene.shot.pov.characterId = remap(scene.shot.pov.characterId);
      for (const speech of scene.shot.speech ?? []) {
        if (speech.speakerId) speech.speakerId = remap(speech.speakerId);
        if (speech.listenerId) speech.listenerId = remap(speech.listenerId);
      }
    }
    sceneMap.set(original.id, scene.id);
    episode.scenes.push(scene);
    for (const fallback of sceneNodes(episode.id, scene)) {
      const old = source.nodes.find((node) => node.sceneId === original.id && node.type === fallback.type);
      const node = old ? { ...structuredClone(old), id: fallback.id, episodeId: episode.id, sceneId: scene.id, title: scene.title } : fallback;
      delete node.groupId;
      node.x = (old?.x ?? (node.type === 'image' ? 556 : 834)) + 48;
      node.y = (old?.y ?? Math.max(0, episode.scenes.length - 2) * 232) + 48;
      inserted.push(node); project.nodes.push(node);
    }
  }
  for (const node of inserted) {
    if (node.status === 'running' || node.status === 'queued') node.status = node.asset ? 'stale' : 'idle';
    if (node.asset?.referenceSceneIds) node.asset.referenceSceneIds = node.asset.referenceSceneIds.map((id) => sceneMap.get(id) ?? (source.id === project.id ? id : null)).filter(Boolean);
  }
  return inserted.map(({ id }) => id);
}
