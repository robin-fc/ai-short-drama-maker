import { DEFAULT_MODELS } from './providers.mjs';
import { shotPrompts } from './storyboard.mjs';

export const demoScript = `第一集　雨夜来信

外景·巷道·深夜。大雨冲洗着霓虹街灯。阿雨穿过空巷，在一家电子修理店前驻足。

内景·修理店·深夜。一台断电多年的收音机突然响起。沙沙的杂音后，一个熟悉的声音说：「去末班站台，我在那里等你。」阿雨认出了声音。

外景·高架站台·深夜。她赶到空无一人的站台。雾里驶来一趟本应早已停运的列车。车门缓缓打开。`;

export const planPrompt = '把自由文本作为创作素材，理解故事核心与人物关系，整理重复资料，丰富冲突、动机、选择和铺垫回收，改编为可表演的短剧。每集开场尽量用具体冲突、异常或情感悬念吸引观众，并在后续发展或回应；前十秒仅为节奏建议，超时不阻断改编。先完成创作纲领、开场钩子与结构化场景，再安排真实表演节拍及专业分镜；下游忠实执行改编对白、因果和揭示设计。遵守用户明确的保留要求，审查创作完整性、开场时长与连续性，通过后再生成素材和视频。';

// Upgrade only shipped defaults; creator-written requirements remain intact.
export const legacyPlanningPrompts = {
  plan: '按影视化改编 → 表演节拍 → 分镜拆解 → 语义校验的顺序规划。先识别原文叙述、转述、对白与动作，保留事实、人物关系和信息揭示顺序，将故事改编为可表演的场景；再安排动机、动作、倾听与回应，根据关注点选择客观、反应、过肩或主观机位。明确观察者、入镜人物、说话人与画外现场对白；按表演和对白估时。语义校验通过后才生成实际需要的素材，保持静态外观、真实空间及首尾状态一致。',
  review: '依据原文和导演要求审查事实、信息揭示及空间连续性，只把有具体证据的冲突列为错误。',
};

export const demoScenes = [
  { title: '雨夜巷道', description: '阿雨穿行在霓虹灯映照的雨夜巷道，走向亮着灯的电子修理店。', duration: 5, imagePrompt: '近未来城市雨夜，潮湿的狭窄巷道，青绿与紫色的霓虹倒影，穿深色雨衣的短发女子背影。35mm 电影质感，远景。', videoPrompt: '镜头低位缓慢前推，阿雨走向巷口，雨滴落入积水，霓虹倒影轻微晃动。' },
  { title: '失真的电波', description: '失修多年的旧收音机突然亮起，阿雨靠近，听见了熟悉的声音。', duration: 6, imagePrompt: '雨夜修理店，年轻短发女子注视黄铜收音机，钨丝台灯投下暖光，窗上流过青蓝色雨水。电影特写，浅景深。', videoPrompt: '从收音机的暖色指针缓慢拉焦到女子眼睛，窗外雨幕微微流动，她屏息倾听。' },
  { title: '末班列车', description: '阿雨奔到空无一人的高架站台，消失多年的列车从雾里驶来。', duration: 5, imagePrompt: '深夜的高架站台，雨衣女子背身面对雾中的银色复古列车，蓝紫雾气和琥珀色车灯，压低机位。', videoPrompt: '镜头在阿雨身后缓慢推进，列车驶近后制动，湿漉的站台反射车灯，车门缓缓打开。' },
];

export function planNode() {
  return { id: 'plan', title: '影视化改编', type: 'plan', planningStage: 'adaptation', prompt: planPrompt, ...DEFAULT_MODELS.plan, status: 'idle' };
}

export const planningTypes = ['plan', 'performance', 'storyboard', 'review'];
export const planningStage = node => node?.type === 'plan' ? 'adaptation' : planningTypes.includes(node?.type) ? node.type : undefined;
export function planningNodes() {
  return [planNode(), ...[
    ['performance', '表演节拍', '基于影视化改编安排动机、动作、倾听、理解和回应，保持事件顺序，按真实表演估时。'],
    ['storyboard', '分镜拆解', '基于改编和表演节拍设计镜头、人物位置、首尾状态、素材引用和结构化声音，不改写已确认对白。'],
    ['review', '语义校验', '依据创作纲领、核心设定和导演要求审查因果、开场节奏、信息揭示与连续性；十秒仅为建议，允许合理扩写，只阻断有证据的内容冲突。'],
  ].map(([type, title, prompt]) => ({ id: type, type, title, planningStage: type, prompt, ...DEFAULT_MODELS.plan, status: 'idle' }))];
}

export function sceneNodes(episodeId, scene, context) {
  const prompts = shotPrompts(scene, context);
  return ['image', 'video'].map((type) => ({ id: `${type}-${scene.id}`, episodeId, sceneId: scene.id,
    title: scene.title, type, prompt: prompts[`${type}Prompt`] || scene.description, ...DEFAULT_MODELS[type], status: 'idle' }));
}

export function demoProject() {
  const scenes = demoScenes.map((scene, index) => ({ ...scene, id: `s0${index + 1}`, demoIndex: index + 1 }));
  const episodes = [{ id: 'e01', title: '第一集 · 雨夜来信', scenes }];
  const nodes = [...planningNodes(), ...scenes.flatMap((scene) => sceneNodes('e01', scene))];
  for (const node of nodes) {
    node.status = 'done';
    if (planningStage(node)) continue;
    const scene = scenes.find((item) => item.id === node.sceneId);
    const poster = `/assets/demo-${scene.demoIndex}.jpg`;
    node.asset = node.type === 'image' ? { url: poster, demo: true }
      : { url: `/assets/demo-${scene.demoIndex}.mp4`, poster, duration: scene.duration, demo: true };
  }
  return { id: 'demo', title: '雨夜信号', script: demoScript, mode: 'demo', aspect: '16:9', episodes, nodes,
    job: { status: 'idle' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
}
