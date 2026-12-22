import { assetSheetPrompt } from './storyboard.mjs';

// Only editable visual text is synchronized; IDs, dialogue, source script and media remain intact.
const textFields = new Set(['title', 'name', 'description', 'prompt', 'inputText', 'imagePrompt', 'videoPrompt', 'startState', 'endState', 'setting', 'positive', 'negative', 'groupPositive', 'groupNegative', 'purpose', 'cameraPath']);
export function syncVisualAsset(project, definition, { name, description, image }) {
  const oldName = definition.name, oldDescription = definition.description;
  const changed = name !== oldName || description !== oldDescription;
  if (!changed && !image) return;
  const pairs = [[oldDescription, description], [oldName, name]].filter(([a,b]) => a && a !== b).sort((a,b) => b[0].length - a[0].length);
  const replace = value => {
    if (!pairs.length) return value;
    const pattern = new RegExp(pairs.map(([a]) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return value.replace(pattern, match => pairs.find(([a]) => a === match)[1]);
  };
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string' && textFields.has(key)) value[key] = replace(child);
      else if (child && typeof child === 'object' && !['asset', 'speech', 'reveals'].includes(key)) visit(child);
    }
  };
  const scenes = project.episodes.flatMap(ep => ep.scenes).filter(scene => scene.visualAssetIds?.includes(definition.id));
  const ids = new Set(scenes.map(scene => scene.id));
  for (const scene of scenes) visit(scene);
  for (const node of project.nodes) {
    if (ids.has(node.sceneId)) {
      visit(node);
      if (node.asset) node.visualAssetUpdated = true;
    }
    if (node.type === 'asset' && node.visualAssetId === definition.id) {
      node.title = name;
      node.prompt = node.prompt ? replace(node.prompt) : assetSheetPrompt({ ...definition, name, description });
      if (image) { node.asset = image; node.status = 'done'; delete node.error; }
      else if (changed) node.status = node.asset ? 'stale' : 'idle';
    }
  }
  // Keep the accepted storyboard snapshot consistent for subsequent manual revisions.
  const storyboard = project.planning?.storyboard;
  if (storyboard) {
    const asset = storyboard.visualAssets?.find(item => item.id === definition.id);
    if (asset) Object.assign(asset, { name, description });
    for (const episode of storyboard.episodes || []) for (const scene of episode.scenes || []) {
      if (scene.visualAssetIds?.includes(definition.id)) visit(scene);
    }
  }
  Object.assign(definition, { name, description });
}
