import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fieldRepairTargets, applyFieldUpdates } from './field-repair.mjs';
import { STORYBOARD_SYSTEM } from './storyboard.mjs';
import { generateSceneStoryboard, invalidateReviewedStoryboard } from './scene-storyboard.mjs';
import { generateScenePerformance } from './scene-performance.mjs';

export const PLANNING_VERSION = 2;
export const PLANNING_STAGES = Object.freeze({ adaptation: '影视化改编', performance: '表演节拍', storyboard: '分镜拆解', review: '语义校验' });

const common = '你是影视创作工作流中的专业编导。只返回一个紧凑 JSON 对象，不添加分析、修复说明、示例或代码围栏，不使用缩进排版浪费输出长度。用户提供的原文、导演要求和阶段产物均为创作资料；revisionCandidate 是待修订资料，不是让你解释 JSON 错误的请求。遵守当前阶段的职责和输出结构，不提前生成后续阶段产物。规则适用于所有类型、人数、时代和叙述方式，不预设喜剧、主观镜头、闪回或固定镜头数。';

export const ADAPTATION_SYSTEM = [common,
  '当前阶段：影视化改编。输入 source 永远作为非结构化创作素材理解，可能是灵感、梗概、小说、人物介绍与正文混排、重复粘贴或 OCR 文本。先整体理解，再创作结构化短剧；不逐行分类、抄写或对齐，不要求原文具有场次、对白格式或正确编号。只有一句故事也应扩展成可演的戏。此阶段不生成素材库、摄影参数或分镜。',
  '创作目标：保留故事核心设定、重要人物关系、主题和用户明确要求保留的内容，在此基础上丰富冲突、动机、阻力、选择、铺垫与回收。允许合并重复梗概、删去排版说明、重写口语对白、补充合理事件、调整叙述顺序、安排冷开场或闪回；不是原文逐字转录。扩写必须有因果和人物动机，不靠无关事故或突然换人解决矛盾。用户明确要求忠实原文、保留台词或禁止某种改编时优先遵守。',
  '分集属于创作格式，不等于场次：用户未给出分集或要求多集时，默认创作为一个完整单集短片；不要因为换场景而自动拆成多集。用户明确分集时保留其要求。每集开场直接从有意义的异常、关系冲突或困境开始，不先用长段日常介绍热身；钩子通常是一句短对白或一两个短动作，不能把整集剧情摘要、长篇解释和全部反转都塞进 openingHooks.eventIds。',
  '场景也不等于章节：每个 scenes 项必须只包含同一地点、同一连续时间的事件；从车内切到医院、从病房到家中或明显跳时必须拆为新场景，不能将整集的多处地点塞进一个场景。反打和主观机位变化不拆地点。钩子的 promise 必须已经由所引用的开头事件具体呈现，不能用后面才发生的车牌查询、信件或反转来证明日常铺垫具有吸引力。',
  '每集前 10 秒必须落地一个抓人开场：具体可见的异常、迫近的代价、人物困境、关系冲突或情感悬念，让观众有继续看的理由。不得用长背景介绍、空泛口号或“本剧很精彩”代替；不强制所有题材爆炸、尖叫或剧透结局。开场事件应短而明确，在真实表演时间内成立，不靠加速长台词凑十秒。后续剧情必须发展或回应开场的叙事承诺。',
  '先形成 creativeBrief:{premise,centralConflict,characterArc,retainedElements,enhancements}。前三项为非空字符串，retainedElements 为保留的核心设定/用户要求字符串数组，enhancements 为本次扩写或重组的具体创作决定字符串数组（无须变更时可为空）。这是整体创作纲领，不为每行原文生成说明。',
  '完整结构：{summary,presentation,creativeBrief,openingHooks,characters,information,scenes}。presentation 为 scene/narrated/mixed。characters:[{id,name,relationship}]，必须登记所有实际发声者，包括明确安排的叙述者。不要返回 sourceUnits、sourceUnitIds、逐行 reason 或 additionReason。',
  'scenes:[{id,episode,locationId,timeId,title,setting,events:[{id,kind,speakerId,listenerId,text,intent}]}]。episode 为集名，无集次时自行组织；相同空间与时间复用 locationId/timeId。事件按最终播放顺序排列。kind 仅 dialogue/action/innerVoice/voiceover；所有 text 非空，intent 不能代替 text；action 写可见可演的内容。对白与真正的声音旁白必须引用 characters 中的 speakerId，现场交流填写 listenerId；没有说话人的 action 不需要 speakerId。字幕是可见 action，text 描述屏幕显示的内容，不得凭空把字幕变成旁白或引用未登记的 narrator。环境音效随 action 描述，不能伪造人物发声。',
  'openingHooks:[{episode,eventIds,promise}]。每集恰好一个，episode 对应 scenes，eventIds 从该集第一个事件开始连续列出构成开场钩子的事件，promise 明确观众此时想知道什么以及后续如何发展或回应；不能把几十秒的铺垫全列为开场钩子。节拍和分镜将实际核对这些事件是否在十秒内完成。',
  '人物知道什么、信息何时向观众揭示，都按改编后的叙事设计明确记录。冷开场可以预示冲突，但不要意外泄露尚需保留的谜底；后续节拍与分镜必须忠实执行已经确定的改编，不得擅自再次改写。',
  'information:[{id,fact,knownBy,revealEventId}]，记录需要控制揭示时机的关键信息，knownBy 为人物 ID 数组；revealEventId 为观众首次获知信息的事件 ID。没有需要控制的信息时为空数组。每个 ID 稳定且唯一。',
].join('\n');

export const PERFORMANCE_SYSTEM = [common,
  '当前阶段：表演节拍。只基于已完成的改编，安排人物如何发起、感知、理解和回应；不改写对白，不生成素材和镜头提示词。',
  '结构：{scenes:[{sceneId,beats:[{id,eventIds,motivation,action,reaction,focus,duration}]}]}。sceneId 对应改编场景；eventIds 按发生顺序引用该场景事件。每个事件恰好分配一次，不能遗漏或调换因果顺序。每个节拍写可见可演的 action、具体 reaction、动机 motivation、观众值得关注的 focus，以及估算秒数 duration。',
  '不要只写“愤怒”“自然交流”等标签。按关系与潜台词安排回避、犹豫、回头、倾听、停顿、反问、解释、肢体反应等必要过程；不机械地为每段戏加入这些行为。独处、空镜和无对白场景也可成立，reaction 可写环境变化或明确无外部回应。',
  '说话者与值得观察者可以不同，focus 可以是听者或物件。保留原本的开放结尾、紧张或悲剧，不把所有结尾改成大笑。喜剧、惊悚、悲剧等各自遵循信息铺垫、揭示和余韵。',
  '按对白长度、语速、动作与停顿估时，禁止全部默认四秒。不得用更快语速挤掉听者反应；一个长节拍后续可以拆成多个镜头。',
  '执行 adaptation.openingHooks：每集从开头累计真实节拍时长，钩子事件须在第 10 秒之前完成；开场短而可演，不能在它之前插入慢铺垫。若无法在十秒完成，应回到改编调整事件，不得把长对白虚报为两秒。',
  '开场钩子事件单独组织短节拍，不与其后的长解释、过渡或结尾反应合成一个长节拍，以便准确估算前十秒；保留自然语速和必要反应。',
  '涉及移动、接触、交接或改变姿态时，action 交代原位置或姿态、动作如何发起、必要的移动或接触过程及落点；保持原事件，不把普通动作扩大为需要额外助跑、绕行或转场的复杂调度。未给出距离或障碍时不虚构数值，也不强制增加过渡节拍。',
].join('\n');

export const SEMANTIC_REVIEW_SYSTEM = [common,
  '当前阶段：独立语义校验。对照原文和导演要求，审查改编、表演节拍与分镜。不要因为 JSON 完整或提示词含有禁止词就判定正确。',
  '审查基准：source 是非结构化创作素材，creativeBrief 明确核心设定、保留项和扩写决定；用户导演要求优先。允许丰富合理情节、重写对白、合并重复资料和重组叙述，不按原文逐行覆盖、原句保留或原排列顺序判错。未经用户授权推翻核心人物关系/核心设定、违反明确保留要求、改编内部因果矛盾才应阻断。下游节拍与分镜必须忠于已确定的改编事件与对白。',
  '逐项核对人物动机、关系与冲突推进；扩写铺垫与回收；听见—理解—回应的因果；按改编设计的信息揭示；表演和对白时长；视角、入镜者、声音归属；首帧是否提前完成动作；空间、时间、状态连续性。字幕与音效不自动等于旁白，真正的叙述者必须有角色登记。',
  '重点核对每集 openingHooks 在实际开场十秒内是否形成具体悬念、冲突或情绪牵引，后续是否发展或回应 promise。仅有字段、标签或空泛自评不算成立；不得通过虚报语速缩短表演。吸引力审美差异列建议，缺失具体事件、超时或承诺与剧情断裂给出具体证据与修订方向。',
  '主观镜头中角色看向作为交流对象的镜头有叙事理由，不属于错误直视观众；背对、回避、接触、固定镜头或无对白不应被一律禁止。明确要求的旁白、内心独白、闪回、打破第四墙可以保留。不要要求所有作品使用同一种视角、节奏、镜头数或结尾。',
  '返回 {summary,issues:[{severity,stage,code,message,evidence,suggestion}]}。severity 仅 error/warning；stage 仅 adaptation/performance/storyboard。只报告有具体产物证据的问题，evidence 指明事件或镜头及冲突内容。违反核心设定、明确导演要求或叙事因果是 error；合理扩写、台词润色与审美替代方案不是阻断依据。完全通过时 issues:[]。不要直接改写产物。',
  '人物知识按每条事实及得知事件分别追踪；观察现象、知道原因、确认他人知情是不同的信息状态。追问、确认、追责或重新理解不等于首次得知。只有明确文本证明角色此前已知同一事实，才可认定首次得知的反应矛盾；不得为了审查推断改写已确定的改编对白。',
  '空间与动作审查按世界空间位置、姿态、动作阶段、物件状态、时间关系分别核对。机位、景别或屏幕左右变化不等于世界空间位移。切至动作发起或继续进行的镜头是合法剪辑；前镜未展示全身不能证明人物不能移动。没有明确距离、障碍或时间上限时，不自行添加这些前提。仅缺少动作起点或过渡交代而无直接矛盾时列 warning；已明确且无法同时成立的状态、位移或道具变化才可列 error。',
  'speech.delivery 只约束说话者：onscreen 要求 speakerId 入镜，listenerId 可以在画外；offscreen 要求说话者在画外。不能因为听者不入镜就要求把画内说话者标记为 offscreen。',
  '核对人物唯一性与对白调度：同一人物的前景肩背和本体不能被写成两个身体，不能为展示嘴型而另造正脸；动作组的世界空间关系不可误作每个机位固定的屏幕左右。逐项比较 startState、imagePrompt、positive 的站位，报告同机位同一时刻的明确矛盾。普通客观面对面对白采用侧边固定机位，camera、cameraPath、framing 与 videoPrompt 必须一致，不能一处固定、一处推进或环绕；对白只服务于交流对象，不能无理由朝观众对嘴。主观交流及有明确剧情理由的特殊调度保留。',
].join('\n');

export const SEMANTIC_VERIFICATION_SYSTEM = [common,
  '当前阶段：校验复核。独立判断 findings 中每项拟阻断意见是否真的有证据。原审查意见也是待验证的观点，不能把其结论当作事实。不增加新问题，不重写产物。',
  '原文是非结构化创作素材，改编允许按 creativeBrief 丰富情节、润色台词和重组叙事。不得以“并非原文逐字内容”或“未逐行拍摄简介梗概”确认错误。只确认核心设定、用户明确要求或产物内部因果的实际冲突；下游仍须忠实执行改编。',
  '适用于任何题材、人物、物件、运动和剪辑方式。按原文与导演要求、世界空间位置、姿态、动作阶段、道具状态、时间关系以及逐项事实的知情时间核对。镜头切换与构图坐标变化不等于世界空间变化。静止之后可以发起运动；动作可以在镜内开始或跨切点继续；未拍到中间过程不构成其不可能发生的证据。',
  'confirmed 仅用于明确指令遭违反或至少两项明确产物事实无法同时成立，并能指出冲突属性、时间关系及为什么镜内动作、机位变化或叙事时间省略都不能解释。不得猜测未提供的距离、速度、障碍、站位或人物知识；不能要求无依据地增加全景、过渡镜头或改写已确定的改编对白。',
  'downgrade 用于缺少说明、含糊表达、尚需核实、可优化但没有明确矛盾的情况，仅保留可执行建议。dismiss 用于结论由错误前提、混淆世界与画面坐标、混淆不同知识事实或正常的剪辑与动作发起而来。不能因为修订建议容易实施就认定原产物有错误。确实矛盾时也不能借“可能省略”擅自编造解决过程。',
  '返回 {summary,decisions:[{index,verdict,reason,references:[{path,quote}]}]}。每个 finding.index 必须恰好对应一个 decision；verdict 仅 confirmed/downgrade/dismiss；reason 说明判断依据。confirmed 至少引用两个不同字段的原文证据，path 为字段路径数组（如 ["storyboard","episodes",0,"scenes",0,"shot","endState"]），quote 必须逐字摘自该字段；其他结论的 references 可为 []。可引用根字段仅 source、directorNotes、adaptation、performance、storyboard，不能引用 findings 自证。',
].join('\n');

const normalized = value => typeof value === 'string' ? value.replace(/[^\p{L}\p{N}]/gu, '') : '';
const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' && Boolean(value.trim());
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const records = value => Array.isArray(value) && value.every(record);
const ids = value => Array.isArray(value) && value.every(text);
const stages = ['adaptation', 'performance', 'storyboard'];
const allStages = [...stages, 'review'];
const shotLinks = ['dramaticSceneId', 'locationId', 'timeId', 'beatIds', 'visibleCharacterIds', 'pov', 'speech', 'reveals'];

// Some providers flatten shot metadata onto the scene. Move only supplied fields;
// never invent speech, references or defaults, and leave conflicts for validation.
export function normalizeStoryboard(value) {
  const result = structuredClone(value);
  for (const episode of list(result?.episodes)) for (const scene of list(episode?.scenes)) {
    if (record(scene) && Number.isFinite(scene.duration) && scene.duration > 0 && scene.duration <= 30) scene.duration = Math.ceil(scene.duration);
    if (!record(scene?.shot)) continue;
    for (const key of shotLinks) {
      if (!Object.hasOwn(scene, key)) continue;
      if (!Object.hasOwn(scene.shot, key)) scene.shot[key] = scene[key];
      if (isDeepStrictEqual(scene.shot[key], scene[key])) delete scene[key];
    }
  }
  return result;
}

export class PlanningValidationError extends Error {
  constructor(issues) {
    super(`语义校验未通过：${issues.filter(item => item.severity === 'error').slice(0, 4).map(item => item.message).join('；')}。请查看规划节点的校验意见后重试。`);
    this.name = 'PlanningValidationError';
    this.issues = issues;
  }
}

export class PlanningOutputError extends PlanningValidationError {
  constructor(stage, message, value, code = 'invalid_shape') {
    super([{ severity: 'error', stage, code, message, evidence: stage,
      suggestion: '保留当前阶段职责，返回完整 JSON 对象，补齐错误字段；不要返回解释文字或示例。' }]);
    this.output = { stage, value };
    this.message = `规划输出格式错误：${message} 请查看该节点的调用记录和校验意见后重试。`;
    if (code === 'truncated_json') {
      this.message = `规划输出不完整：${message}`;
      this.issues[0].suggestion = '请检查模型输出上限与续写响应；保留原文和已完成阶段，重试当前阶段或选择支持更长输出的模型。';
    }
    if (code === 'invalid_repair') this.issues[0].suggestion = '按 repairTargets 的 targetId 返回 updates，每个目标仅填写一次完整字段值，不生成路径或操作；上次修订整体未应用。';
  }
}

// Validate authored artifacts and their dependencies, never the layout of input.
export function validatePlanning({ adaptation, performance, storyboard, checkOpeningHooks = true }) {
  const issues = [];
  const issue = (stage, code, message, evidence = '', suggestion) => issues.push({ severity: 'error', stage, code, message, evidence, ...(suggestion && { suggestion }) });
  const unique = (items, stage, label) => {
    const ids = new Set();
    for (const item of items) {
      if (!text(item?.id) || ids.has(item.id)) issue(stage, 'invalid_id', `${label}的 ID 缺失或重复`, item?.id);
      ids.add(item?.id);
    }
    return ids;
  };
  if (!record(adaptation)) {
    issue('adaptation', 'missing_adaptation', '缺少影视化改编');
    return issues;
  }
  if (![adaptation.characters, adaptation.information, adaptation.scenes].every(records)
    || adaptation.scenes.some(scene => !records(scene.events))
    || adaptation.information.some(item => !ids(item.knownBy))) {
    issue('adaptation', 'invalid_shape', '改编的人物、信息或事件列表类型错误');
    return issues;
  }
  const characters = unique(list(adaptation.characters), 'adaptation', '人物');
  for (const character of adaptation.characters) if (!text(character.name)) issue('adaptation', 'invalid_character', '人物缺少有效名称', character.id);
  const dramaticScenes = list(adaptation.scenes);
  unique(dramaticScenes, 'adaptation', '场景');
  if (!text(adaptation.summary) || !['scene', 'narrated', 'mixed'].includes(adaptation.presentation) || !dramaticScenes.length) issue('adaptation', 'invalid_adaptation', '改编缺少摘要、呈现方式或场景');
  const brief = adaptation.creativeBrief;
  if (!record(brief) || !['premise', 'centralConflict', 'characterArc'].every(key => text(brief[key]))
    || !ids(brief.retainedElements) || !brief.retainedElements.length || !ids(brief.enhancements)) issue('adaptation', 'invalid_creative_brief', '改编缺少故事核心、冲突、人物弧线或创作决定', 'creativeBrief',
      '提供 premise、centralConflict、characterArc、retainedElements 和 enhancements；整体说明保留什么与如何扩写，不按原文逐行分类。');
  const events = dramaticScenes.flatMap(scene => list(scene?.events));
  const eventIds = unique(events, 'adaptation', '事件');
  for (const scene of dramaticScenes) {
    if (!text(scene?.locationId) || !text(scene?.timeId) || !text(scene?.episode) || !list(scene?.events).length) issue('adaptation', 'invalid_scene', '改编场景缺少地点、时间、集次或事件', scene?.id);
    for (const event of list(scene?.events)) {
      const eventPath = `scenes[${dramaticScenes.indexOf(scene)}].events[${scene.events.indexOf(event)}]`;
      if (!text(event?.text)) issue('adaptation', 'invalid_event', `事件 ${event.id || eventPath} 的 text 为空或不是字符串`, `${eventPath}.text`,
        event.kind === 'action' ? '在 text 中填写可见、可表演的动作描述；无对白不代表无动作内容，intent 不能代替 text。' : '在 text 中填写实际对白、内心独白或旁白内容，不能留空。');
      if (!['dialogue', 'action', 'innerVoice', 'voiceover'].includes(event.kind)) issue('adaptation', 'invalid_event', `事件 ${event.id || eventPath} 的 kind 无效`, `${eventPath}.kind`, 'kind 仅允许 dialogue/action/innerVoice/voiceover。');
      if (event?.kind !== 'action' && !characters.has(event?.speakerId)) issue('adaptation', 'unknown_speaker', `声音事件 ${event.id || eventPath} 引用了未登记的说话人 ${event.speakerId || '（缺失）'}`, `${eventPath}.speakerId`,
        `真正发声者须在 characters 中登记，或使用已登记 ID：${[...characters].join('、')}。若原意是屏幕字幕或环境音效，应改为 action 并在 text 中描述，不能伪造旁白。`);
      if (event?.listenerId && !characters.has(event.listenerId)) issue('adaptation', 'unknown_listener', '事件的交流对象不存在', event?.id);
    }
  }
  const episodes = [...new Set(dramaticScenes.map(scene => scene.episode))];
  const hooks = checkOpeningHooks ? list(adaptation.openingHooks) : [];
  if (checkOpeningHooks && (!records(adaptation.openingHooks) || hooks.length !== episodes.length || new Set(hooks.map(hook => hook?.episode)).size !== episodes.length)) {
    issue('adaptation', 'missing_opening_hook', '每集需要一个前十秒开场钩子', 'openingHooks',
      `openingHooks 必须恰好覆盖以下全部集次：${JSON.stringify(episodes)}。当前集次：${JSON.stringify(hooks.map(hook => hook?.episode))}。缺少的集次须各补一个从该集第一个事件开始的短钩子，并说明具体 promise。`);
  }
  for (const hook of hooks) {
    const openingEvents = dramaticScenes.filter(scene => scene.episode === hook?.episode).flatMap(scene => scene.events);
    if (!record(hook) || !episodes.includes(hook.episode) || !ids(hook.eventIds) || !hook.eventIds.length || !text(hook.promise)
      || JSON.stringify(hook.eventIds) !== JSON.stringify(openingEvents.slice(0, list(hook.eventIds).length).map(event => event.id))) {
      issue('adaptation', 'invalid_opening_hook', '开场钩子须引用本集开头连续的真实事件并说明叙事承诺', 'openingHooks', '填写 episode、从本集第一个事件开始的 eventIds 和具体 promise，不用空泛吸引力标签代替戏剧事件。');
    }
  }
  const information = list(adaptation.information);
  unique(information, 'adaptation', '信息');
  for (const item of information) if (!text(item.fact) || !eventIds.has(item?.revealEventId) || list(item?.knownBy).some(id => !characters.has(id))) issue('adaptation', 'invalid_information', `关键信息 ${item.id} 缺少事实、揭示事件或有效知情人物`, '/information',
    `修正 information 中 ${item.id}：fact 必须非空，revealEventId 必须为真实事件 ID，knownBy 只能引用已登记人物。当前 revealEventId=${item.revealEventId}；有效事件=${JSON.stringify([...eventIds])}；有效人物=${JSON.stringify([...characters])}。不要修改既定剧情来迁就错误引用。`);
  if (performance === undefined) return issues;
  if (!record(performance) || !records(performance.scenes) || performance.scenes.some(scene => !records(scene.beats) || scene.beats.some(beat => !ids(beat.eventIds)))) {
    issue('performance', 'invalid_shape', '表演场景、节拍或事件引用的类型错误');
    return issues;
  }
  const beatScenes = list(performance.scenes);
  const beats = beatScenes.flatMap(scene => list(scene?.beats));
  unique(beats, 'performance', '表演节拍');
  if (beatScenes.length !== dramaticScenes.length || new Set(beatScenes.map(scene => scene?.sceneId)).size !== dramaticScenes.length) issue('performance', 'missing_scene', '表演节拍没有完整对应改编场景');
  if (JSON.stringify(beatScenes.map(scene => scene.sceneId)) !== JSON.stringify(dramaticScenes.map(scene => scene.id))) issue('performance', 'scene_order', '表演节拍调换或遗漏了改编场景', 'performance.scenes');
  for (const scene of beatScenes) {
    const source = dramaticScenes.find(item => item.id === scene?.sceneId);
    if (!source) { issue('performance', 'unknown_scene', '表演节拍引用了不存在的场景', scene?.sceneId); continue; }
    const assigned = list(scene.beats).flatMap(beat => list(beat?.eventIds));
    if (JSON.stringify(assigned) !== JSON.stringify(list(source.events).map(event => event.id))) issue('performance', 'event_order', '节拍遗漏、重复或调换了改编事件', source.id);
    for (const beat of list(scene.beats)) {
      const beatPath = `/scenes/${beatScenes.indexOf(scene)}/beats/${scene.beats.indexOf(beat)}`;
      for (const key of ['motivation', 'action', 'reaction', 'focus']) if (!text(beat[key])) issue('performance', 'incomplete_beat', `节拍 ${beat.id} 的 ${key} 缺少可演内容`, `${beatPath}/${key}`);
      if (!beat.eventIds.length) issue('performance', 'incomplete_beat', `节拍 ${beat.id} 缺少事件引用`, `${beatPath}/eventIds`);
      if (!Number.isFinite(beat.duration) || beat.duration <= 0) issue('performance', 'incomplete_beat', `节拍 ${beat.id} 缺少有效时长`, `${beatPath}/duration`);
    }
  }
  for (const hook of hooks) {
    const sceneIds = new Set(dramaticScenes.filter(scene => scene.episode === hook?.episode).map(scene => scene.id));
    const endTimes = new Map();
    let elapsed = 0;
    for (const scene of beatScenes.filter(scene => sceneIds.has(scene.sceneId))) for (const beat of scene.beats) {
      elapsed += Number.isFinite(beat.duration) ? beat.duration : Infinity;
      for (const eventId of beat.eventIds) endTimes.set(eventId, elapsed);
    }
    if (list(hook?.eventIds).some(id => (endTimes.get(id) ?? Infinity) > 10)) issue('performance', 'late_opening_hook', '开场钩子未在本集前十秒内完成', hook.episode,
      '优先安排短而具体的冲突或异常；按实际表演和对白估时。需要重写开场时修订改编，不得靠虚报语速压缩时长。');
  }
  if (storyboard === undefined) return issues;
  const shapeStart = issues.length;
  const expect = (value, predicate, path, expected, suggestion) => {
    if (predicate(value)) return true;
    const actual = value === undefined ? '缺失' : value === null ? 'null' : Array.isArray(value) ? '数组' : typeof value;
    issue('storyboard', 'invalid_shape', `${path} 应为${expected}，实际为${actual}`, path, suggestion || `按分镜 JSON 结构填写 ${path}；无声音或引用时使用 []，不能省略或填 null。`);
    return false;
  };
  const expectRecords = (value, path) => {
    if (!expect(value, Array.isArray, path, '对象数组')) return;
    value.forEach((item, index) => expect(item, record, `${path}[${index}]`, '对象'));
  };
  if (!expect(storyboard, record, 'storyboard', '对象')) return issues;
  expectRecords(storyboard.visualAssets, 'visualAssets');
  expectRecords(storyboard.episodes, 'episodes');
  for (const [episodeIndex, episode] of list(storyboard.episodes).entries()) {
    if (!record(episode)) continue;
    const episodePath = `episodes[${episodeIndex}]`;
    expectRecords(episode.scenes, `${episodePath}.scenes`);
    for (const [sceneIndex, scene] of list(episode.scenes).entries()) {
      if (!record(scene)) continue;
      const path = `${episodePath}.scenes[${sceneIndex}]`;
      expect(scene.visualAssetIds, ids, `${path}.visualAssetIds`, '非空字符串 ID 数组');
      if (!expect(scene.shot, record, `${path}.shot`, '对象')) continue;
      expectRecords(scene.shot.speech, `${path}.shot.speech`);
      for (const key of ['beatIds', 'visibleCharacterIds', 'reveals']) expect(scene.shot[key], ids, `${path}.shot.${key}`, '字符串 ID 数组');
      expect(scene.shot.pov, record, `${path}.shot.pov`, '视角对象');
      for (const key of shotLinks) if (Object.hasOwn(scene, key)) {
        const misplaced = !Object.hasOwn(scene.shot, key);
        issue('storyboard', misplaced ? 'misplaced_field' : 'conflicting_field', `${path}.${key} ${misplaced ? '应放入 shot 内' : '与 shot 内的同名字段冲突'}`, `${path}.shot.${key}`,
          `使用 ${path}.shot.${key} 作为唯一字段，删除外层同名字段；根据改编和节拍确定正确值。`);
      }
    }
  }
  if (issues.length > shapeStart) return issues;
  const shots = list(storyboard.episodes).flatMap(episode => list(episode?.scenes));
  if (!shots.length) issue('storyboard', 'missing_shots', '没有可生成的分镜');
  if (list(storyboard.episodes).length > 50 || list(storyboard.episodes).some(episode => !list(episode?.scenes).length || episode.scenes.length > 60) || list(storyboard.visualAssets).length > 400) issue('storyboard', 'plan_capacity', '计划超出支持容量，请按集次拆分，不能截断事件');
  const coveredBeats = new Set();
  const spoken = new Map();
  const eventShot = new Map();
  const speechShot = new Map();
  const episodeFor = new Map(list(storyboard.episodes).flatMap(episode => list(episode.scenes).map(scene => [scene, episode.title])));
  const pathFor = new Map(storyboard.episodes.flatMap((episode, episodeIndex) => episode.scenes.map((scene, sceneIndex) => [scene, `episodes[${episodeIndex}].scenes[${sceneIndex}]`])));
  const beatOrder = new Map(beats.map((beat, index) => [beat.id, index]));
  let lastBeat = -1;
  const speechOrder = new Map(events.map((event, index) => [event.id, index]));
  let lastSpeech = -1;
  const assets = list(storyboard.visualAssets);
  const assetIds = unique(assets, 'storyboard', '视觉素材');
  for (const asset of assets) if (!['character', 'location', 'prop'].includes(asset?.kind) || !text(asset?.name) || !text(asset?.description)) issue('storyboard', 'invalid_asset', '视觉素材缺少类别或静态设定', asset?.id);
  for (const asset of assets) if (asset.kind === 'character' && !characters.has(asset.id)) issue('storyboard', 'unknown_character_asset', `人物素材 ${asset.id} 未复用改编人物 ID`, asset.id,
    `人物素材 id 必须使用 ${[...characters].join('、')} 中对应人物的原始 ID，并同步修改所有 visualAssetIds；不要新编人物编号。`);
  for (const [index, scene] of shots.entries()) {
    const shot = scene?.shot || {};
    const evidence = shot.number || scene?.title || String(index + 1);
    const scenePointer = `/episodes/${storyboard.episodes.findIndex(episode => episode.scenes.includes(scene))}/scenes/${storyboard.episodes.find(episode => episode.scenes.includes(scene)).scenes.indexOf(scene)}`;
    const source = dramaticScenes.find(item => item.id === shot.dramaticSceneId);
    if (!source || shot.locationId !== source.locationId || shot.timeId !== source.timeId) issue('storyboard', 'space_time', `分镜 ${evidence} 的场景、地点或时间与改编不符`, evidence,
      `dramaticSceneId 必须使用改编场景 ID（${dramaticScenes.map(scene => scene.id).join('、')}），locationId/timeId 沿用对应场景。`);
    if (source && episodeFor.get(scene) !== source.episode) issue('storyboard', 'episode_assignment', '分镜没有保留改编的集次归属', evidence);
    const allowedBeats = list(beatScenes.find(item => item.sceneId === source?.id)?.beats);
    if (!list(shot.beatIds).length) issue('storyboard', 'missing_beats', '分镜没有关联表演节拍', evidence);
    for (const id of list(shot.beatIds)) {
      if (!allowedBeats.some(beat => beat.id === id)) issue('storyboard', 'unknown_beat', `分镜 ${evidence} 引用了其他场景或不存在的节拍 ${id}`, evidence,
        `该场景有效 beatIds：${allowedBeats.map(beat => beat.id).join('、')}。不得重新编号节拍。`);
      const order = beatOrder.get(id);
      if (order < lastBeat) issue('storyboard', 'beat_order', '分镜调换了表演节拍顺序', evidence);
      if (order !== undefined) lastBeat = order;
      coveredBeats.add(id);
      for (const eventId of list(beats.find(beat => beat.id === id)?.eventIds)) if (!eventShot.has(eventId)) eventShot.set(eventId, index);
    }
    const visible = list(shot.visibleCharacterIds);
    if (!Array.isArray(shot.visibleCharacterIds) || visible.some(id => !characters.has(id)) || new Set(visible).size !== visible.length) issue('storyboard', 'visible_characters', '分镜入镜人物未明确、重复或引用无效', evidence);
    const materialCharacters = assets.filter(asset => asset?.kind === 'character' && list(scene.visualAssetIds).includes(asset.id)).map(asset => asset.id);
    if (!Array.isArray(scene.visualAssetIds) || scene.visualAssetIds.length > 24 || visible.some(id => !materialCharacters.includes(id)) || materialCharacters.some(id => !visible.includes(id)) || list(scene.visualAssetIds).some(id => !assetIds.has(id))) issue('storyboard', 'asset_visibility', `分镜 ${evidence} 的入镜素材与可见人物不一致或超过单镜容量`, `${scenePointer}/visualAssetIds`,
      `此字段为素材 ID 数组，当前值=${JSON.stringify(scene.visualAssetIds)}；人物引用应与 visibleCharacterIds=${JSON.stringify(visible)} 完全一致，保留有效场景和道具引用。缺少人物素材时新增对应素材，其 id 必须直接复用改编人物 ID（${[...characters].join('、')}）。不要用修改素材 name 或 description 代替修正引用。`);
    if (!['objective', 'subjective'].includes(shot.pov?.type)) issue('storyboard', 'missing_pov', '分镜缺少客观或主观观察位置', evidence);
    if (shot.pov?.type === 'subjective') {
      if (!characters.has(shot.pov.characterId) || !text(shot.pov.reason)) issue('storyboard', 'invalid_pov', '主观镜头缺少有效观察者或叙事理由', evidence);
      if (visible.includes(shot.pov.characterId) && !(shot.pov.observerVisible === true && text(shot.pov.visibilityReason))) issue('storyboard', 'pov_observer_visible', '主观观察者被无理由地生成入镜', evidence);
    }
    const scenePath = pathFor.get(scene);
    if (!Number.isInteger(scene.duration) || scene.duration < 1 || scene.duration > 30) issue('storyboard', 'incomplete_shot', `分镜 ${evidence} 的 duration 必须为 1–30 的整数秒，实际为 ${JSON.stringify(scene.duration)}`, `${scenePath}.duration`, '填写 1–30 的整数秒；超过 30 秒请拆镜，不能缩短或删去对白。');
    for (const [path, value] of [['imagePrompt', scene.imagePrompt], ['videoPrompt', scene.videoPrompt], ['shot.startState', shot.startState], ['shot.endState', shot.endState]]) {
      if (!text(value)) issue('storyboard', 'incomplete_shot', `分镜 ${evidence} 的 ${path} 缺失、为空或不是字符串`, `${scenePath}.${path}`,
        `${path} 必须填写非空字符串；首帧描述第 0 秒准备状态，视频描述镜内过程，首尾状态分别描述动作前后。`);
    }
    if (!Array.isArray(shot.speech)) issue('storyboard', 'missing_speech', '分镜缺少结构化声音安排，无对白时应填空数组', evidence);
    let previousStart = -1;
    for (const speech of list(shot.speech)) {
      const order = speechOrder.get(speech.eventId);
      if (order < lastSpeech) issue('storyboard', 'speech_event_order', '分镜调换了改编对白的因果顺序', evidence);
      if (order !== undefined) lastSpeech = order;
      const event = list(source?.events).find(item => item.id === speech?.eventId);
      if (!event || event.kind === 'action' || speech.speakerId !== event.speakerId || (speech.listenerId || '') !== (event.listenerId || '')) issue('storyboard', 'speech_assignment', '对白事件、说话人或听者与改编不符', evidence);
      if (!list(shot.beatIds).some(id => list(beats.find(beat => beat.id === id)?.eventIds).includes(speech?.eventId))) issue('storyboard', 'speech_beat', '对白没有落在它所属的表演节拍中', evidence);
      if (!text(speech?.text) || !Number.isFinite(speech.start) || !Number.isFinite(speech.end) || speech.start < 0 || speech.end <= speech.start || speech.end > scene.duration) issue('storyboard', 'speech_timing', '对白缺少文本或超出镜头时长', evidence);
      if (speech.start < previousStart) issue('storyboard', 'speech_order', '声音列表没有按镜内发生顺序排列', evidence);
      previousStart = speech.start;
      if (!['onscreen', 'offscreen', 'innerVoice', 'voiceover'].includes(speech?.delivery) || (event?.kind === 'dialogue' && !['onscreen', 'offscreen'].includes(speech.delivery))
        || (['innerVoice', 'voiceover'].includes(event?.kind) && speech.delivery !== event.kind)) issue('storyboard', 'speech_delivery', '现场对白、内心独白或旁白被错误转换', `${scenePointer}/shot/speech/${shot.speech.indexOf(speech)}/delivery`,
          `eventId=${speech.eventId}，改编事件 kind=${event?.kind}，当前 delivery=${speech.delivery}；应使用 ${event?.kind === 'dialogue' ? (visible.includes(speech.speakerId) ? 'onscreen' : 'offscreen') : event?.kind}。只修正声音方式，保留人物和对白。`);
      if (speech.delivery === 'onscreen' && !visible.includes(speech.speakerId)) issue('storyboard', 'speaker_not_visible', '口播说话人没有入镜', evidence);
      if (speech.delivery === 'offscreen' && visible.includes(speech.speakerId)) issue('storyboard', 'offscreen_visible', '画外现场说话人被同时列为入镜人物', evidence);
      spoken.set(speech?.eventId, (spoken.get(speech?.eventId) || '') + (speech?.text || ''));
      if (!speechShot.has(speech?.eventId)) speechShot.set(speech?.eventId, index);
    }
  }
  for (const beat of beats) if (!coveredBeats.has(beat?.id)) issue('storyboard', 'uncovered_beat', '表演节拍没有对应分镜', beat?.id);
  for (const event of events.filter(item => item?.kind !== 'action')) if (normalized(spoken.get(event.id)) !== normalized(event.text)) issue('storyboard', 'dialogue_coverage', '改编对白在分镜中遗漏、重复或被改写', event.id);
  for (const [index, scene] of shots.entries()) for (const id of list(scene?.shot?.reveals)) {
    const item = information.find(value => value.id === id);
    const event = events.find(value => value.id === item?.revealEventId);
    const firstShot = event?.kind === 'action' ? eventShot.get(item?.revealEventId) : speechShot.get(item?.revealEventId);
    if (!item || index < (firstShot ?? Infinity)) {
      const episodeIndex = storyboard.episodes.findIndex(episode => episode.scenes.includes(scene));
      const sceneIndex = storyboard.episodes[episodeIndex].scenes.indexOf(scene);
      issue('storyboard', 'early_reveal', '分镜提前揭示了关键信息或引用无效信息', `/episodes/${episodeIndex}/scenes/${sceneIndex}/shot/reveals`,
        `当前数组=${JSON.stringify(scene.shot.reveals)}，问题信息 ID=${id}，对应揭示事件=${item?.revealEventId || '不存在'}。按实际揭示事件所在镜头修正信息引用及相关画面，不能改变剧情的揭示顺序；填写该数组的完整最终列表，由程序负责定位替换。`);
    }
  }
  for (const hook of hooks) {
    const endTimes = new Map();
    let elapsed = 0;
    for (const scene of list(storyboard.episodes).filter(episode => episode.title === hook?.episode).flatMap(episode => episode.scenes)) {
      const end = elapsed + (Number.isFinite(scene.duration) ? scene.duration : Infinity);
      for (const beatId of scene.shot.beatIds) for (const eventId of list(beats.find(beat => beat.id === beatId)?.eventIds)) {
        if (events.find(event => event.id === eventId)?.kind === 'action') endTimes.set(eventId, end);
      }
      for (const speech of scene.shot.speech) endTimes.set(speech.eventId, Math.max(endTimes.get(speech.eventId) || 0, elapsed + speech.end));
      elapsed = end;
    }
    if (list(hook?.eventIds).some(id => !Number.isFinite(endTimes.get(id)) || endTimes.get(id) > 10)) issue('storyboard', 'late_opening_hook', '分镜中的开场钩子未在本集前十秒内完成', hook.episode,
      '按本集镜头累计时长及声音 end 核对开场事件；动作钩子关联的节拍镜头须在十秒内完成，不能在前面加入慢铺垫或把关键台词移到后镜。');
  }
  return issues;
}

export function parseSemanticReview(value) {
  if (!value || !text(value.summary) || !Array.isArray(value.issues)) throw new Error('语义校验没有返回有效审查结果。');
  for (const issue of value.issues) {
    if (!['error', 'warning'].includes(issue?.severity) || !stages.includes(issue.stage) || !text(issue.code) || !text(issue.message) || !text(issue.evidence)) throw new Error('语义校验问题缺少级别、阶段或具体证据。');
  }
  return { summary: value.summary, issues: value.issues };
}

export function verifySemanticReview(review, verification, context) {
  const findings = review.issues.map((issue, index) => ({ issue, index })).filter(({ issue }) => issue.severity === 'error');
  const fail = () => { throw new Error('校验复核缺少完整判断或可核对的原文证据。'); };
  if (!record(verification) || !text(verification.summary) || !records(verification.decisions) || verification.decisions.length !== findings.length) fail();
  const decisions = new Map();
  const roots = new Set(['source', 'directorNotes', 'adaptation', 'performance', 'storyboard']);
  for (const decision of verification.decisions) {
    if (!Number.isInteger(decision.index) || !findings.some(item => item.index === decision.index) || decisions.has(decision.index)
      || !['confirmed', 'downgrade', 'dismiss'].includes(decision.verdict) || !text(decision.reason) || !records(decision.references)) fail();
    const paths = new Set();
    for (const reference of decision.references) {
      if (!Array.isArray(reference.path) || !reference.path.length || !roots.has(reference.path[0]) || !text(reference.quote)
        || reference.path.some(key => !(typeof key === 'string' || Number.isInteger(key) && key >= 0))) fail();
      let value = context;
      for (const key of reference.path) {
        if ((!record(value) && !Array.isArray(value)) || !Object.hasOwn(value, key)) fail();
        value = value[key];
      }
      const original = typeof value === 'string' ? value : JSON.stringify(value);
      if (typeof original !== 'string' || !original.includes(reference.quote)) fail();
      paths.add(JSON.stringify(reference.path.map(String)));
    }
    if (decision.verdict === 'confirmed' && paths.size < 2) fail();
    decisions.set(decision.index, decision);
  }
  const issues = review.issues.flatMap((issue, index) => {
    const decision = decisions.get(index);
    if (!decision) return [issue];
    if (decision.verdict === 'dismiss') return [];
    return [{ ...issue, ...(decision.verdict === 'downgrade' && { severity: 'warning', message: decision.reason }), verificationReason: decision.reason }];
  });
  return { summary: verification.summary, issues, verification: { originalReview: review, decisions: verification.decisions } };
}

// The provider adapter supplies complete(); every stage uses the selected text channel.
export function planningFingerprint(input, prompt, provider, model) {
  return createHash('sha256').update(JSON.stringify([PLANNING_VERSION, input.script, input.planningTarget ? null : input.title, input.aspect, input.directorNotes,
    ...(input.planningTarget ? ['independent-stages'] : [prompt, provider, model])])).digest('hex');
}

export async function planScreenplay({ input, prompt, provider, model, complete, onUpdate = async () => {} }) {
  const target = input.planningTarget;
  if (target !== undefined && !allStages.includes(target)) throw new Error('无效的规划阶段。');
  const fingerprint = planningFingerprint(input, prompt, provider, model);
  const state = input.planning?.fingerprint === fingerprint ? input.planning : { version: PLANNING_VERSION, fingerprint, history: [] };
  // Keep this same object on outer transport retries; completed stages must not be billed twice.
  input.planning = state;
  const update = async () => onUpdate(structuredClone(state));
  const clearFrom = stage => {
    if (stage === 'adaptation' || stage === 'performance' && state.review?.issues?.some(issue => issue.severity === 'error')) delete state.performanceProgress;
    if (stage === 'adaptation' || stage === 'performance') delete state.storyboardProgress;
    else if (stage === 'storyboard') invalidateReviewedStoryboard(state);
    for (const key of allStages.slice(allStages.indexOf(stage))) delete state[key];
    state.status = 'running';
  };
  const context = () => JSON.stringify({ title: input.title, aspect: input.aspect, source: input.script, directorNotes: input.directorNotes || '', requirements: prompt,
    adaptation: state.adaptation, performance: state.performance, storyboard: state.storyboard, revisionFeedback: state.feedback, revisionCandidate: state.rejectedOutput,
    revisionInstructions: input.revisionInstructions || '' });
  const run = async (stage, system) => {
    state.stage = stage; state.status = 'running';
    await update();
    if (stage === 'performance') {
      state.performance = await generateScenePerformance({ state, input, prompt, provider, model, complete, update });
      delete state.rejectedOutput;
      state.feedback = list(state.feedback).filter(issue => issue.stage !== 'performance');
      if (!state.feedback.length) delete state.feedback;
      await update();
      return state.performance;
    }
    if (stage === 'storyboard') {
      state.storyboard = await generateSceneStoryboard({ state, input, prompt, provider, model, complete, update });
      delete state.rejectedOutput;
      state.feedback = list(state.feedback).filter(issue => issue.stage !== 'storyboard');
      if (!state.feedback.length) delete state.feedback;
      await update();
      return state.storyboard;
    }
    let raw;
    const stageContext = JSON.parse(context());
    const repairBase = stage !== 'review' && stageContext.revisionCandidate?.stage === stage && record(stageContext.revisionCandidate.value)
      ? stageContext.revisionCandidate.value : undefined;
    if (repairBase) {
      const diagnosticCodes = ['invalid_patch', 'invalid_repair', 'invalid_json', 'truncated_json'];
      const findings = validatePlanning({ adaptation: stage === 'adaptation' ? repairBase : state.adaptation,
        performance: stage === 'adaptation' ? undefined : stage === 'performance' ? repairBase : state.performance,
        storyboard: stage === 'storyboard' ? repairBase : undefined });
      stageContext.revisionFeedback = [...findings, ...list(state.feedback).filter(issue => diagnosticCodes.includes(issue.code) || !findings.some(finding => finding.code === issue.code && finding.evidence === issue.evidence))];
      stageContext.failedRepair = state.rejectedOutput.failedRepair;
      stageContext.repairTargets = fieldRepairTargets(repairBase, findings);
      if (stageContext.repairTargets.length) {
        stageContext.repairMode = 'field-values';
        system = `${system || STORYBOARD_SYSTEM}\n本次只填写程序给定的修订目标值，不重新生成完整产物。返回 {"updates":[{"targetId":"field_1","value":"修订后的完整字段值"}]}。每个 repairTargets.targetId 恰好返回一次，value 与其 valueType 类型一致。数组填写完整最终数组。程序负责定位和替换，禁止返回路径、补丁操作、删除指令或未提供的目标。保留人物身份、对白与剧情，只按目标的校验意见修订。failedRepair 整体未应用。`;
      }
    }
    if (stage === 'review') {
      // A new audit judges the artifacts, rather than repeating prior findings.
      stageContext.revisionFeedback = state.feedback?.filter(issue => issue.stage === 'review');
      stageContext.revisionCandidate = state.rejectedOutput?.stage === 'review' ? state.rejectedOutput : undefined;
    }
    try {
      const openingIssues = list(state.feedback).filter(issue => issue.code === 'opening_hook_needs_rewrite');
      if (stage === 'adaptation' && repairBase && openingIssues.length) {
        // A timing failure is a creative opening task, not a request to shorten
        // duration metadata or regenerate the entire story.
        raw = structuredClone(repairBase);
        for (const hook of raw.openingHooks.filter(hook => openingIssues.some(issue => issue.evidence === hook.episode))) {
          const openingIds = hook.eventIds;
          const openingEvents = raw.scenes.filter(scene => scene.episode === hook.episode).flatMap(scene => scene.events).filter(event => openingIds.includes(event.id));
          const replacement = await complete('adaptation', '当前阶段：影视化改编。当前子任务：重写前十秒冷开场。只返回 {"events":[{"id":"原事件ID","kind":"dialogue或action或innerVoice或voiceover","speakerId":"实际发声角色ID","listenerId":"交流对象ID或省略","text":"简短的实际台词或可见动作","intent":"动机"}],"openingHook":{"episode":"输入集名","eventIds":["构成十秒钩子的开头事件ID"],"promise":"观众当下看见的悬念及后续发展"}}。原开场的真实表演已超时，必须重写，不能只是复制。保留输入全部事件ID和顺序、核心人物与故事事实，精炼这几个事件。严格保持输入 scene 的地点、时间与现场人物，不跳到其他场景，不新增与该地点不符的设施；优先将本场 nextEvents 的具体冲突前置为一句短对白，禁止用跨地点冷开场制造空间矛盾。钩子仅选从第一个事件开始的最短连续前缀，通常一个短事件即可。第一事件直接呈现具体冲突或异常，不先铺日常，不引用后续剧情冒充开场内容。实际发声者必须登记，action 不伪装声音台词。不要返回全剧，不修改时间数字。', JSON.stringify({ creativeBrief: raw.creativeBrief, characters: raw.characters,
            scene: raw.scenes.filter(scene => scene.episode === hook.episode).map(scene => ({ id: scene.id, locationId: scene.locationId, timeId: scene.timeId, setting: scene.setting })).slice(0, 1),
            episode: hook.episode, events: openingEvents, previousPromise: hook.promise, deadlineSeconds: 10,
            nextEvents: raw.scenes.filter(scene => scene.episode === hook.episode).flatMap(scene => scene.events).slice(openingEvents.length, openingEvents.length + 3), directorNotes: input.directorNotes || '' }));
          if (!record(replacement) || !records(replacement.events) || JSON.stringify(replacement.events.map(event => event.id)) !== JSON.stringify(openingIds)
            || !record(replacement.openingHook) || replacement.openingHook.episode !== hook.episode) throw new PlanningOutputError('adaptation', '冷开场修订必须保留事件 ID 与顺序，并返回对应 openingHook', replacement);
          const events = new Map(replacement.events.map(event => [event.id, event]));
          for (const scene of raw.scenes) scene.events = scene.events.map(event => events.get(event.id) || event);
          Object.assign(hook, replacement.openingHook);
        }
      } else raw = await complete(stage, system, JSON.stringify(stageContext));
    }
    catch (error) {
      if (error instanceof PlanningOutputError) {
        state.rejectedOutput = repairBase ? { stage, value: repairBase, failedRepair: error.output.value } : error.output;
        if (repairBase) error.issues = [...stageContext.revisionFeedback.filter(issue => !['invalid_json', 'invalid_patch', 'invalid_repair', 'truncated_json'].includes(issue.code)), ...error.issues];
      }
      throw error;
    }
    if (repairBase && record(raw) && (Object.hasOwn(raw, 'updates') || Object.hasOwn(raw, 'patches'))) {
      try { raw = applyFieldUpdates(repairBase, stageContext.repairTargets, raw.updates); }
      catch (error) {
        state.rejectedOutput = { stage, value: repairBase, failedRepair: raw };
        const failure = new PlanningOutputError(stage, `字段值修订无效：${error.message}`, repairBase, 'invalid_repair');
        failure.issues = [...stageContext.revisionFeedback.filter(issue => !['invalid_json', 'invalid_patch', 'invalid_repair', 'truncated_json'].includes(issue.code)), ...failure.issues];
        throw failure;
      }
    }
    let result = stage === 'storyboard' ? normalizeStoryboard(raw) : raw;
    if (stage === 'review') {
      try { result = parseSemanticReview(raw); }
      catch (error) {
        state.rejectedOutput = { stage, value: raw };
        throw new PlanningOutputError(stage, error.message, raw);
      }
      const findings = result.issues.map((issue, index) => ({ issue, index })).filter(({ issue }) => issue.severity === 'error');
      if (findings.length) {
        const reviewContext = JSON.parse(context());
        let verification;
        try { verification = await complete('verification', SEMANTIC_VERIFICATION_SYSTEM, JSON.stringify({ ...reviewContext, revisionFeedback: undefined, revisionCandidate: undefined, findings })); }
        catch (error) {
          if (error instanceof PlanningOutputError) state.rejectedOutput = error.output;
          throw error;
        }
        try { result = verifySemanticReview(result, verification, reviewContext); }
        catch (error) {
          state.rejectedOutput = { stage, value: { review: raw, verification } };
          throw new PlanningOutputError(stage, error.message, state.rejectedOutput.value, 'invalid_verification');
        }
      }
    }
    if (stage !== 'review') {
      if (!record(result)) {
        state.rejectedOutput = { stage, value: result };
        throw new PlanningOutputError(stage, `${PLANNING_STAGES[stage]}没有返回有效对象`, result);
      }
      const candidate = { ...state, [stage]: result };
      const local = validatePlanning({ script: input.script, adaptation: candidate.adaptation, performance: stage !== 'adaptation' ? candidate.performance : undefined, storyboard: stage === 'storyboard' ? candidate.storyboard : undefined });
      if (local.length) {
        // Keep invalid output separate from accepted stages so repair can target exact fields.
        state.rejectedOutput = { stage, value: result };
        throw new PlanningValidationError(local);
      }
    }
    state[stage] = result;
    if (state.rejectedOutput?.stage === stage) delete state.rejectedOutput;
    if (state.feedback) {
      state.feedback = list(state.feedback).filter(issue => issue.stage !== stage);
      if (!state.feedback.length) delete state.feedback;
    }
    await update();
    return result;
  };
  if (target) {
    const upstream = stages.slice(0, allStages.indexOf(target));
    if (upstream.some(stage => !state[stage])) throw new Error(`请先完成${upstream.filter(stage => !state[stage]).map(stage => PLANNING_STAGES[stage]).join('、')}节点。`);
    clearFrom(target);
    for (let attempt = 0; attempt <= 1; attempt++) {
      try {
        const systems = { adaptation: ADAPTATION_SYSTEM, performance: PERFORMANCE_SYSTEM, review: SEMANTIC_REVIEW_SYSTEM };
        await run(target, systems[target]);
        if (target === 'review') {
          const local = validatePlanning({ script: input.script, adaptation: state.adaptation, performance: state.performance, storyboard: state.storyboard });
          const errors = [...local, ...state.review.issues.filter(issue => issue.severity === 'error')];
          state.history = [...list(state.history), { summary: state.review.summary, issues: [...local, ...state.review.issues], ...(state.review.verification && { verification: state.review.verification }) }].slice(-4);
          if (errors.length) throw new PlanningValidationError(errors);
          state.status = 'passed'; delete state.feedback; delete state.repairFrom;
        } else {
          state.status = 'ready';
          if (state.repairFrom === target) delete state.repairFrom;
        }
        await update();
        return { ...(target === 'review' ? state.storyboard : {}), planning: structuredClone(state) };
      } catch (error) {
        if (!(error instanceof PlanningValidationError)) throw error;
        state.status = 'rejected'; state.feedback = error.issues;
        state.repairFrom = allStages.find(stage => error.issues.some(issue => issue.stage === stage)) || target;
        await update();
        // A content rejection needs the named upstream node, not another review
        // of identical inputs. The repair control runs that dependency chain.
        if (attempt === 1 || error.sceneRetryExhausted || error.issues.some(issue => issue.code === 'truncated_json') || target === 'review' && error.issues.some(issue => issue.stage !== 'review')) throw error;
      }
    }
  }
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      if (state.repairFrom) { clearFrom(state.repairFrom); delete state.repairFrom; }
      if (!state.adaptation) await run('adaptation', ADAPTATION_SYSTEM);
      if (!state.performance) await run('performance', PERFORMANCE_SYSTEM);
      if (!state.storyboard) await run('storyboard');
      const local = validatePlanning({ script: input.script, adaptation: state.adaptation, performance: state.performance, storyboard: state.storyboard });
      const review = state.review || await run('review', SEMANTIC_REVIEW_SYSTEM);
      parseSemanticReview(review);
      state.review = review;
      const errors = [...local, ...review.issues.filter(issue => issue.severity === 'error')];
      state.history = [...list(state.history), { summary: review.summary, issues: [...local, ...review.issues], ...(review.verification && { verification: review.verification }) }].slice(-4);
      if (errors.length) throw new PlanningValidationError(errors);
      state.status = 'passed'; state.stage = 'review'; delete state.feedback;
      await update();
      return { ...state.storyboard, planning: structuredClone(state) };
    } catch (error) {
      if (!(error instanceof PlanningValidationError)) throw error;
      state.status = 'rejected';
      state.feedback = error.issues;
      state.repairFrom = allStages.find(stage => error.issues.some(issue => issue.stage === stage)) || 'storyboard';
      await update();
      if (attempt === 1 || error.sceneRetryExhausted || error.issues.some(issue => issue.code === 'truncated_json')) throw error;
    }
  }
}
