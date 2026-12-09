import { DEFAULT_MODELS } from './providers.mjs';

export const demoScript = `第一集　雨夜来信

外景·巷道·深夜。大雨冲洗着霓虹街灯。阿雨穿过空巷，在一家电子修理店前驻足。

内景·修理店·深夜。一台断电多年的收音机突然响起。沙沙的杂音后，一个熟悉的声音说：「去末班站台，我在那里等你。」阿雨认出了声音。

外景·高架站台·深夜。她赶到空无一人的站台。雾里驶来一趟本应早已停运的列车。车门缓缓打开。`;

export const planPrompt = '将剧本拆解为可独立生成的短镜头。保留原剧情与分集结构，统一人物外观、场景色调和关键道具。每个分镜提供可拍摄的画面、关键帧提示词、镜头运动与视频提示词。';

export const demoScenes = [
  { title: '雨夜巷道', description: '阿雨穿行在霓虹灯映照的雨夜巷道，走向亮着灯的电子修理店。', duration: 5, imagePrompt: '近未来城市雨夜，潮湿的狭窄巷道，青绿与紫色的霓虹倒影，穿深色雨衣的短发女子背影。35mm 电影质感，远景。', videoPrompt: '镜头低位缓慢前推，阿雨走向巷口，雨滴落入积水，霓虹倒影轻微晃动。' },
  { title: '失真的电波', description: '失修多年的旧收音机突然亮起，阿雨靠近，听见了熟悉的声音。', duration: 6, imagePrompt: '雨夜修理店，年轻短发女子注视黄铜收音机，钨丝台灯投下暖光，窗上流过青蓝色雨水。电影特写，浅景深。', videoPrompt: '从收音机的暖色指针缓慢拉焦到女子眼睛，窗外雨幕微微流动，她屏息倾听。' },
  { title: '末班列车', description: '阿雨奔到空无一人的高架站台，消失多年的列车从雾里驶来。', duration: 5, imagePrompt: '深夜的高架站台，雨衣女子背身面对雾中的银色复古列车，蓝紫雾气和琥珀色车灯，压低机位。', videoPrompt: '镜头在阿雨身后缓慢推进，列车驶近后制动，湿漉的站台反射车灯，车门缓缓打开。' },
];

export function planNode() {
  return { id: 'plan', title: '剧本拆解', type: 'plan', prompt: planPrompt, ...DEFAULT_MODELS.plan, status: 'idle' };
}

export function sceneNodes(episodeId, scene) {
  return ['image', 'video'].map((type) => ({ id: `${type}-${scene.id}`, episodeId, sceneId: scene.id,
    title: scene.title, type, prompt: scene[`${type}Prompt`] || scene.description, ...DEFAULT_MODELS[type], status: 'idle' }));
}

export function demoProject() {
  const scenes = demoScenes.map((scene, index) => ({ ...scene, id: `s0${index + 1}`, demoIndex: index + 1 }));
  const episodes = [{ id: 'e01', title: '第一集 · 雨夜来信', scenes }];
  const nodes = [planNode(), ...scenes.flatMap((scene) => sceneNodes('e01', scene))];
  for (const node of nodes) {
    node.status = 'done';
    if (node.type === 'plan') continue;
    const scene = scenes.find((item) => item.id === node.sceneId);
    const poster = `/assets/demo-${scene.demoIndex}.jpg`;
    node.asset = node.type === 'image' ? { url: poster, demo: true }
      : { url: `/assets/demo-${scene.demoIndex}.mp4`, poster, duration: scene.duration, demo: true };
  }
  return { id: 'demo', title: '雨夜信号', script: demoScript, mode: 'demo', aspect: '16:9', episodes, nodes,
    job: { status: 'idle' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
}
