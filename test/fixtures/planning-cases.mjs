export const roommateSource = '今天室友问我，老大你是不是搞基的，我问他为啥这么说。\n\n他：“那你为啥在厕所里喊我的名字，还喊得那么销魂。”\n\n卧槽，我这暴脾气过去就是一脚，你他妈听到了啊，老子没带纸喊了你半天都不来。';
export const roommateDirection = '第三视角现场戏，无叙述旁白，不加厕所闪回。宿舍双人中景，室友背对老大，犹豫后回头；切室友主观镜头，室友在画外问“老大，你是不是搞基的”，老大转头听完，固定镜头中反问“你为啥这么说”；切老大主观镜头看室友解释；回双人中景，老大边解释没带纸边用男生打闹的姿势踹一脚，室友慌乱挡一下后大笑。';

const event = (id, kind, text, speakerId, listenerId) => ({ id, kind, text, ...(speakerId && { speakerId }), ...(listenerId && { listenerId }) });
const beat = (id, eventIds, motivation, action, reaction, focus, duration) => ({ id, eventIds, motivation, action, reaction, focus, duration });

export const roommateAdaptation = {
  summary: '室友难以启齿的猜测引出误会，老大在打闹中揭示求助原因，室友大笑。', presentation: 'scene',
  characters: [{ id: 'a', name: '老大', relationship: '同寝好友' }, { id: 'b', name: '室友', relationship: '同寝好友' }],
  information: [{ id: 'truth', fact: '老大喊室友是因为没带纸，需要帮忙', knownBy: ['a'], revealEventId: 'e5' }],
  scenes: [{ id: 'dorm', episode: '第一集', title: '宿舍误会', locationId: 'dorm-room', timeId: 'afternoon', setting: '日 · 内 · 宿舍', events: [
    event('e0', 'action', '室友背对老大，犹豫片刻才回头，老大仍在收拾桌面。'),
    event('e1', 'dialogue', '老大，你是不是搞基的？', 'b', 'a'),
    event('e2', 'dialogue', '你为啥这么说？', 'a', 'b'),
    event('e3', 'dialogue', '那你为啥在厕所里喊我的名字，还喊得那么销魂。', 'b', 'a'),
    event('e4', 'action', '老大反应过来，气恼地做一次朋友打闹式踢腿，室友抬手阻挡。'),
    event('e5', 'dialogue', '你他妈听到了啊，老子没带纸喊了你半天都不来。', 'a', 'b'),
    event('e6', 'action', '室友挡过踢腿，忍不住大笑；老大收脚站稳。'),
  ] }],
};
export const roommatePerformance = { scenes: [{ sceneId: 'dorm', beats: [
  beat('b0', ['e0'], '尴尬问题难以启齿', '室友背对老大，犹豫后回头', '老大尚未察觉', '两人关系和室友的犹豫', 3),
  beat('b1', ['e1', 'e2'], '室友想确认猜测，老大想弄明白缘由', '室友发问，老大听见后转头、停顿再反问', '老大疑惑地观察室友', '听者老大的反应', 6),
  beat('b2', ['e3'], '室友解释猜测依据', '室友试探着解释', '老大在画外听完', '室友的试探表情', 7),
  beat('b3', ['e4', 'e5', 'e6'], '老大发现室友听到却没帮忙', '边解释边打闹式踢一次，收脚站稳', '室友慌乱挡一下，再大笑', '真相与双方反应', 9),
] }] };

const characters = [{ id: 'a', kind: 'character', name: '老大', description: '20岁男性，寸头，黑色T恤、深灰运动短裤' }, { id: 'b', kind: 'character', name: '室友', description: '20岁男性，蓬松短发，白T恤、蓝牛仔裤' }];
function shot(title, beatId, duration, visible, pov, speech, action, reveals = []) {
  return { title, description: action, duration, visualAssetIds: [...visible, 'dorm-room'], imagePrompt: `单幅中景，宿舍，${title}的动作准备状态。`, videoPrompt: action,
    shot: { number: beatId, dramaticSceneId: 'dorm', locationId: 'dorm-room', timeId: 'afternoon', beatIds: [beatId], visibleCharacterIds: visible,
      pov, speech, reveals, setting: '日 · 内 · 宿舍', transition: '反打', startState: `${title}：人物尚未完成本镜动作`, endState: `${title}：完成本镜表演，保持宿舍物件和人物位置`, framing: '中景', lens: '50mm 平视', camera: '固定', cameraPath: '固定机位', sound: '宿舍环境声' } };
}
export const roommateStoryboard = { style: '当代校园生活喜剧，日间宿舍，自然光，生活化表演',
  visualAssets: [...characters, { id: 'dorm-room', kind: 'location', name: '宿舍', description: '四人寝，上床下桌，日光从左侧窗户进入' }],
  episodes: [{ title: '第一集', scenes: [
    shot('会面与犹豫', 'b0', 3, ['a', 'b'], { type: 'objective' }, [], '室友先背对老大，犹豫后回头；老大在桌边。'),
    shot('老大听见问题并反问', 'b1', 6, ['a'], { type: 'subjective', characterId: 'b', reason: '从发问者眼睛观察听者的反应' }, [
      { eventId: 'e1', speakerId: 'b', listenerId: 'a', text: '老大，你是不是搞基的？', delivery: 'offscreen', start: 0.2, end: 2.7 },
      { eventId: 'e2', speakerId: 'a', listenerId: 'b', text: '你为啥这么说？', delivery: 'onscreen', start: 3.5, end: 5.2 },
    ], '固定在室友眼睛位置；老大听见问题后转头，看向代表室友的镜头，疑惑停顿后反问。'),
    shot('室友解释', 'b2', 7, ['b'], { type: 'subjective', characterId: 'a', reason: '从老大位置观察室友解释' }, [
      { eventId: 'e3', speakerId: 'b', listenerId: 'a', text: '那你为啥在厕所里喊我的名字，还喊得那么销魂。', delivery: 'onscreen', start: 0.3, end: 6.5 },
    ], '室友朝向代表老大的镜头，试探着解释，讲完等待回应。'),
    shot('打闹与真相', 'b3', 9, ['a', 'b'], { type: 'objective' }, [
      { eventId: 'e5', speakerId: 'a', listenerId: 'b', text: '你他妈听到了啊，老子没带纸喊了你半天都不来。', delivery: 'onscreen', start: 0.2, end: 6.5 },
    ], '固定双人中景。两人先双脚落地，老大说话同时打闹式踢一次，室友慌乱挡一下；老大收脚，室友大笑。', ['truth']),
  ] }],
};

export const trainCase = {
  script: '雨夜列车',
  adaptation: { summary: '雨夜列车进站。', presentation: 'scene', characters: [], information: [],
    scenes: [{ id: 'station', episode: '第一集', locationId: 'platform', timeId: 'night', events: [event('arrival', 'action', '列车开进站台')] }] },
  performance: { scenes: [{ sceneId: 'station', beats: [beat('arrival-beat', ['arrival'], '建立列车到站', '列车驶近', '制动停稳', '车门', 6)] }] },
  storyboard: { style: '写实雨夜', visualAssets: [], episodes: [{ title: '第一集', actionGroups: [{ id: 'arrival', name: '到站', setting: '夜 · 外 · 站台' }], scenes: [{ title: '到站', description: '列车开进站台', imagePrompt: '雨夜站台，远处列车', videoPrompt: '列车缓慢驶近后停稳', duration: 6, visualAssetIds: [], shot: {
    number: '1-1-1', group: 'arrival', camera: '缓慢推进', dramaticSceneId: 'station', locationId: 'platform', timeId: 'night', beatIds: ['arrival-beat'], visibleCharacterIds: [], pov: { type: 'objective' }, speech: [], reveals: [], startState: '列车在远处', endState: '列车停稳',
  } }] }] },
};

export const roommateCase = { script: roommateSource, directorNotes: roommateDirection, adaptation: roommateAdaptation, performance: roommatePerformance, storyboard: roommateStoryboard };
export const quietCase = {
  script: '我把信收进抽屉。心想：“就让它留在这里吧。”', directorNotes: '保留第一人称旁白和明确的内心独白，客观固定镜头，沉默的开放结尾。',
  adaptation: { summary: '收好信后留在沉默中。', presentation: 'mixed', characters: [{ id: 'writer', name: '写信人' }], information: [],
    scenes: [{ id: 'study', episode: '独幕', locationId: 'study-room', timeId: 'dusk', events: [
      event('narrate', 'voiceover', '我把信收进抽屉。', 'writer'), event('put-away', 'action', '写信人把信收进抽屉。'), event('thought', 'innerVoice', '就让它留在这里吧。', 'writer'),
    ] }] },
  performance: { scenes: [{ sceneId: 'study', beats: [beat('put-beat', ['narrate', 'put-away'], '收好往事', '把信放入抽屉', '手停在抽屉边', '手与信', 5), beat('quiet-beat', ['thought'], '没有说出口的念头', '静坐不语', '没有外部回应，留在沉默中', '人物的停顿', 5)] }] },
  storyboard: { style: '写实日暮，克制的开放结尾', visualAssets: [{ id: 'writer', kind: 'character', name: '写信人', description: '中年女性，短发，灰色棉衫' }], episodes: [{ title: '独幕', scenes: [
    { title: '收信', description: '人物收起信', duration: 5, visualAssetIds: ['writer'], imagePrompt: '人物手持信，桌面抽屉打开', videoPrompt: '人物把信放入抽屉，手停住', shot: { dramaticSceneId: 'study', locationId: 'study-room', timeId: 'dusk', beatIds: ['put-beat'], visibleCharacterIds: ['writer'], pov: { type: 'objective' }, reveals: [], startState: '手持信', endState: '信收好', speech: [{ eventId: 'narrate', speakerId: 'writer', text: '我把信收进抽屉。', delivery: 'voiceover', start: 0.3, end: 3.5 }] } },
    { title: '沉默', description: '人物静坐', duration: 5, visualAssetIds: ['writer'], imagePrompt: '人物静坐，嘴唇闭合', videoPrompt: '人物保持沉默，固定镜头停留', shot: { dramaticSceneId: 'study', locationId: 'study-room', timeId: 'dusk', beatIds: ['quiet-beat'], visibleCharacterIds: ['writer'], pov: { type: 'objective' }, reveals: [], startState: '人物静坐', endState: '人物继续沉默', speech: [{ eventId: 'thought', speakerId: 'writer', text: '就让它留在这里吧。', delivery: 'innerVoice', start: 0.3, end: 3.5 }] } },
  ] }] },
};
export const passingReview = { summary: '原文事实、表演因果、视角与信息揭示一致。', issues: [] };
for (const [fixture, premise, conflict, arc, opening, promise] of [
  [roommateCase, '室友间的求助误会', '打趣质疑与被误解的委屈', '困惑到澄清后释然', ['e0', 'e1', 'e2'], '室友为什么有这种猜测，后续揭示没带纸的真相'],
  [trainCase, '雨夜列车到站', '列车即将到来带来等待感', '从等待到抵达', ['arrival'], '列车将带来什么，进站动作回应到站期待'],
  [quietCase, '写信人封存往事', '想说与不能说之间的选择', '从犹豫到留在沉默', ['narrate', 'put-away'], '为什么把信藏起，内心独白回应克制的情绪悬念'],
]) {
  fixture.adaptation.creativeBrief = { premise, centralConflict: conflict, characterArc: arc, retainedElements: [premise], enhancements: ['把叙述转为有动机、可表演的事件'] };
  fixture.adaptation.openingHooks = [{ episode: fixture.adaptation.scenes[0].episode, eventIds: opening, promise }];
}
export function stageFromSystem(system) {
  return system.includes('当前阶段：影视化改编') ? 'adaptation' : system.includes('当前阶段：表演节拍') ? 'performance' : system.includes('当前阶段：分镜拆解') ? 'storyboard' : system.includes('当前阶段：独立语义校验') ? 'review' : system.includes('当前阶段：校验复核') ? 'verification' : undefined;
}
export function confirmedVerification(content) {
  const context = typeof content === 'string' ? JSON.parse(content) : content;
  return { summary: '复核确认产物存在明确冲突。', decisions: context.findings.map(({ index }) => ({ index, verdict: 'confirmed', reason: '原文与镜头产物存在冲突。', references: [
    { path: ['source'], quote: context.source },
    { path: ['storyboard', 'episodes', 0, 'scenes', 0, 'imagePrompt'], quote: context.storyboard.episodes[0].scenes[0].imagePrompt },
  ] })) };
}
export function replyFor(system, fixture = roommateCase) {
  const stage = stageFromSystem(system);
  if (!stage) throw new Error('未知规划阶段');
  return structuredClone(stage === 'review' ? passingReview : fixture[stage]);
}
