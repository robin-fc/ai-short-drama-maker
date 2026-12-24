import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validatePlanning, normalizeStoryboard, PlanningOutputError, PlanningValidationError } from './planning.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const shotFields = ['beatIds', 'visibleCharacterIds', 'pov', 'speech', 'reveals', 'startState', 'endState', 'purpose', 'framing', 'lens', 'camera', 'cameraPath', 'transition', 'sound', 'dialogue', 'positive', 'negative', 'setting'];
const SCENE_SYSTEM = [
  '当前阶段：分镜拆解。你是影视分镜导演。本次输入只含一个场景的一批事件与表演节拍，只生成这些节拍，完整保留对白、动作顺序、人物关系和信息揭示。只返回紧凑 JSON，无解释、示例或代码围栏。',
  '镜头以表演和叙事关注点为依据，可拍听者的感知反应。保持真实空间、眼线与轴线；主观镜头的观察者默认不入镜。普通面对面对白采用侧边固定机位，不无故面向观众对嘴。每个 ID 对应一个人，不能复制身体。',
  'imagePrompt 描述第0秒单幅画面，与 startState 一致；videoPrompt 写镜内起幅、动作、表演、运镜和落幅，与 endState 一致。同场承接 previousEndState，换景不强行沿用前场位置。禁止首帧提前完成动作、添加后续剧情、分屏或拼图。',
  'imagePrompt 不写时间轴、阶段列表、起落幅对照或四格布局，只写一个瞬间。多个动作阶段只在 videoPrompt 中按时间依次描述，表示同一完整画面的演化，不能同时展示为多个画面。',
  '每镜 duration 为1–30整数秒，按真实对白、停顿和动作估时，长对白拆镜为连续文本片段，不得遗漏或重复。不把所有镜头默认四秒。开场尽量简洁抓人，十秒仅为节奏建议，超时不阻断或强制重写，保持自然表演。',
  'shots 每项是扁平镜头对象，禁止嵌套 shot。必填：title,description,duration,imagePrompt,videoPrompt,beatIds,visibleCharacterIds,assetIds,pov,speech,reveals,startState,endState。可补充 purpose,framing,lens,camera,cameraPath,transition,sound,positive,negative,setting。集次、镜号、动作组和场景归属由程序生成。',
  'beatIds 只引用本批 beats。visibleCharacterIds 为实际入镜人物 ID 数组，不得重复。assetIds 为本镜实际可见场景及道具 ID，人物由程序汇总。pov 为 {type:"objective"} 或 {type:"subjective",characterId,reason}；观察者本人不入镜，确需自身局部时须 observerVisible:true 和 visibilityReason。',
  'speech 为声音片段数组，项只包含 speechId,delivery,start,end。speechId 必须引用给定 speechUnits，每个片段按顺序恰好使用一次，禁止重新抄写台词；eventId、text、speakerId/listenerId 由程序绑定。delivery 为 onscreen/offscreen/innerVoice/voiceover：现场说话者是否入镜决定 onscreen/offscreen，真正独白和旁白沿用事件 kind。无声音填 []。start/end 为镜内秒数，在 duration 范围内；按 speechUnits 文本长度留足正常语速。',
  'reveals 为本镜实际揭示的 information ID 数组，不得在对应事件发生前透露信息，无则 []。素材描述只写静态可见设定，不写剧情动作和情绪。跨场同素材沿用同一 ID 和设定，人物 id 沿用 characters，地点 id 沿用 locationId。',
].join('\n');

export function storyboardUnits(adaptation, performance) {
  return adaptation.scenes.flatMap(scene => {
    const beats = performance.scenes.find(item => item.sceneId === scene.id).beats;
    const parts = [];
    let batch = [], size = 0;
    for (const beat of beats) {
      const length = scene.events.filter(event => beat.eventIds.includes(event.id)).reduce((sum, event) => sum + event.text.length, 0);
      if (batch.length && (batch.length >= 4 || size + length > 1800)) { parts.push(batch); batch = []; size = 0; }
      batch.push(beat); size += length;
    }
    if (batch.length) parts.push(batch);
    return parts.map((beats, index) => ({ id: `${scene.id}:${index}`, scene, beats, part: index + 1, parts: parts.length }));
  });
}

export function sceneSpeechUnits(events) {
  return events.filter(event => event.kind !== 'action').flatMap(event => {
    const chunks = event.text.match(/[\s\S]{1,40}/gu) || [];
    return chunks.map((text, index) => ({ speechId: `${event.id}:speech:${index + 1}`, eventId: event.id, text, speakerId: event.speakerId, listenerId: event.listenerId, kind: event.kind }));
  });
}

export function assembleStoryboard(registry, units, accepted) {
  const episodes = [];
  for (const unit of units) {
    const value = accepted[unit.id];
    if (!value) continue;
    let episode = episodes.find(item => item.title === unit.scene.episode);
    if (!episode) { episode = { title: unit.scene.episode, actionGroups: [], scenes: [] }; episodes.push(episode); }
    const groupId = `group_${unit.scene.id}`;
    if (!episode.actionGroups.some(group => group.id === groupId)) episode.actionGroups.push({ id: groupId, name: unit.scene.title || unit.scene.id, setting: unit.scene.setting || '' });
    for (const scene of value.shots) episode.scenes.push({ ...structuredClone(scene), shot: { ...structuredClone(scene.shot),
      number: `${episodes.indexOf(episode) + 1}-${episode.scenes.length + 1}`, group: groupId,
      dramaticSceneId: unit.scene.id, locationId: unit.scene.locationId, timeId: unit.scene.timeId } });
  }
  return { style: registry.style, visualAssets: structuredClone(registry.visualAssets), episodes };
}

export function invalidateReviewedStoryboard(state) {
  if (!state.storyboardProgress || !state.review?.issues?.some(issue => issue.severity === 'error' && issue.stage === 'storyboard')) return false;
  const affected = new Set();
  let global = false;
  const decisions = list(state.review.verification?.decisions).filter(decision => decision.verdict === 'confirmed');
  for (const decision of decisions) for (const reference of list(decision.references)) {
    const keys = reference.path;
    if (keys?.[0] === 'storyboard' && ['visualAssets', 'style'].includes(keys[1])) global = true;
    if (keys?.[0] === 'storyboard' && keys[1] === 'episodes' && keys[3] === 'scenes') {
      const id = state.storyboard?.episodes?.[keys[2]]?.scenes?.[keys[4]]?.shot?.dramaticSceneId;
      if (id) affected.add(id);
    }
    if (keys?.[0] === 'adaptation' && keys[1] === 'scenes') {
      const id = state.adaptation?.scenes?.[keys[2]]?.id;
      if (id) affected.add(id);
    }
  }
  if (global || !affected.size) { delete state.storyboardProgress; return true; }
  for (const scene of state.adaptation.scenes) {
    const previous = state.adaptation.scenes[state.adaptation.scenes.indexOf(scene) - 1];
    if (previous && affected.has(previous.id) && previous.locationId === scene.locationId && previous.timeId === scene.timeId) affected.add(scene.id);
  }
  for (const id of Object.keys(state.storyboardProgress.accepted)) if ([...affected].some(sceneId => id.startsWith(`${sceneId}:`))) delete state.storyboardProgress.accepted[id];
  state.storyboardProgress.completed = Object.keys(state.storyboardProgress.accepted).length;
  delete state.storyboardProgress.failedUnit; delete state.storyboardProgress.feedback;
  return true;
}

function prefixInputs(adaptation, performance, units) {
  const included = new Set(units.flatMap(unit => unit.beats.flatMap(beat => beat.eventIds)));
  const scenes = adaptation.scenes.map(scene => ({ ...scene, events: scene.events.filter(event => included.has(event.id)) })).filter(scene => scene.events.length);
  return { adaptation: { ...adaptation, scenes, information: adaptation.information.filter(info => included.has(info.revealEventId)) },
    performance: { scenes: performance.scenes.map(scene => ({ ...scene, beats: scene.beats.filter(beat => beat.eventIds.every(id => included.has(id))) })).filter(scene => scene.beats.length) } };
}

export async function generateSceneStoryboard({ state, input, prompt, provider, model, complete, update }) {
  const { adaptation, performance } = state;
  const upstreamIssues = validatePlanning({ adaptation, performance });
  if (upstreamIssues.length) throw new PlanningValidationError(upstreamIssues);
  const fingerprint = createHash('sha256').update(JSON.stringify([1, adaptation, performance, prompt, provider, model, input.revisionInstructions])).digest('hex');
  const progress = state.storyboardProgress?.fingerprint === fingerprint ? state.storyboardProgress
    : { version: 1, fingerprint, accepted: {}, completed: 0 };
  state.storyboardProgress = progress;
  const generationFeedback = progress.failedUnit ? undefined : list(state.feedback).filter(issue => issue.stage === 'storyboard' && !['invalid_json', 'invalid_shape', 'invalid_patch', 'invalid_repair', 'truncated_json'].includes(issue.code));
  const units = storyboardUnits(adaptation, performance);
  progress.total = units.length;
  for (const [index, unit] of units.entries()) {
    if (progress.accepted[unit.id]) continue;
    progress.currentSceneId = unit.scene.id; progress.currentUnitId = unit.id;
    progress.completed = Object.keys(progress.accepted).length;
    await update();
    const events = unit.scene.events.filter(event => unit.beats.some(beat => beat.eventIds.includes(event.id)));
    const speechUnits = sceneSpeechUnits(events);
    const previous = index ? progress.accepted[units[index - 1].id]?.shots.at(-1) : undefined;
    let candidate = progress.failedUnit?.id === unit.id ? progress.failedUnit.candidate : undefined;
    let feedback = progress.failedUnit?.id === unit.id ? progress.feedback : generationFeedback;
    if (!feedback?.length) feedback = undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const first = !progress.registry;
        const system = `${SCENE_SYSTEM}\n当前场景 ID：${JSON.stringify(unit.scene.id)}。本次根对象${first ? '包含 style（全剧风格字符串）、visualAssets（共用素材数组）和 shots' : '只包含 shots，缺少新素材时可补充 newAssets 数组'}，不输出 episodes。素材项为 {id,kind,name,description}，kind 仅 character/location/prop。${first ? '首次建立覆盖全部 storyOutline 的简洁共用素材表。' : '复用 registry，不重写已有素材；只追加确实缺少的素材，不重复登记。'}`;
        const content = JSON.stringify({ title: input.title, aspect: input.aspect, directorNotes: input.directorNotes || '', requirements: prompt,
          storyboardTask: 'scene', sceneId: unit.scene.id, part: unit.part, parts: unit.parts,
          adaptation: { summary: adaptation.summary, characters: adaptation.characters, scenes: [{ ...unit.scene, events }] },
          performance: { scenes: [{ sceneId: unit.scene.id, beats: unit.beats }] },
          creativeBrief: adaptation.creativeBrief, characters: adaptation.characters,
          storyOutline: adaptation.scenes.map(scene => ({ id: scene.id, episode: scene.episode, locationId: scene.locationId, setting: scene.setting, title: scene.title })),
          scene: { ...unit.scene, events }, beats: unit.beats, speechUnits,
          information: adaptation.information, openingHooks: adaptation.openingHooks.filter(hook => hook.episode === unit.scene.episode),
          registry: progress.registry, previousEndState: previous?.shot?.endState,
          revisionInstructions: input.revisionInstructions || '', revisionCandidate: candidate === undefined ? undefined : { stage: 'storyboard', value: candidate }, revisionFeedback: feedback });
        const raw = await complete('storyboard', system, content);
        candidate = raw;
        if (!object(raw)) throw new PlanningOutputError('storyboard', '单场景分镜必须返回对象', raw);
        // Accept bounded legacy single-scene wrappers, never an entire drama.
        let shots = raw.shots;
        if (!shots && Array.isArray(raw.episodes) && raw.episodes.length === 1) {
          const legacy = raw.episodes[0].scenes;
          if (Array.isArray(legacy) && legacy.every(scene => (scene?.shot?.dramaticSceneId || scene?.dramaticSceneId) === unit.scene.id)) shots = legacy;
        }
        if (!Array.isArray(shots) || !shots.length || shots.length > 60) throw new PlanningOutputError('storyboard', '本批 shots 应为 1–60 项镜头对象，不能返回整剧或空列表', raw);
        const requestedAssets = new Set(shots.flatMap(scene => [...list(scene?.visualAssetIds || scene?.assetIds), ...list(scene?.shot?.visibleCharacterIds || scene?.visibleCharacterIds)]));
        const registry = first ? { style: raw.style, visualAssets: raw.visualAssets } : structuredClone(progress.registry);
        if (typeof registry.style !== 'string' || !registry.style.trim() || !Array.isArray(registry.visualAssets) || registry.visualAssets.some(asset => !object(asset))) throw new PlanningOutputError('storyboard', '首批分镜缺少有效 style 或 visualAssets 对象列表', raw);
        if (raw.newAssets !== undefined && (!Array.isArray(raw.newAssets) || raw.newAssets.some(asset => !object(asset)))) throw new PlanningOutputError('storyboard', 'newAssets 必须为素材对象数组', raw);
        for (const asset of list(first ? raw.newAssets : raw.newAssets || raw.visualAssets)) {
          if (!first && !requestedAssets.has(asset?.id) && !registry.visualAssets.some(item => item.id === asset?.id)) continue;
          const known = registry.visualAssets.find(item => item.id === asset?.id);
          if (known && !isDeepStrictEqual(known, asset)) throw new PlanningOutputError('storyboard', `已有素材 ${asset?.id} 的设定冲突，必须复用 registry`, raw);
          if (!known) registry.visualAssets.push(asset);
        }
        const beatIds = new Set(unit.beats.map(beat => beat.id));
        const eventById = new Map(events.map(event => [event.id, event]));
        const structured = shots.map(scene => {
          if (!object(scene) || object(scene.shot)) return scene;
          const result = { ...scene, visualAssetIds: scene.assetIds, shot: {} };
          for (const key of shotFields) { if (Object.hasOwn(scene, key)) result.shot[key] = scene[key]; delete result[key]; }
          delete result.assetIds;
          return result;
        });
        const normalized = normalizeStoryboard({ episodes: [{ scenes: structured }] }).episodes[0].scenes;
        for (const shot of normalized) {
          if (!object(shot) || !object(shot.shot) || !Array.isArray(shot.shot.beatIds) || shot.shot.beatIds.some(id => !beatIds.has(id))) throw new PlanningOutputError('storyboard', '镜头缺少 shot/beatIds 或引用了本批之外的节拍', raw);
          if (Array.isArray(shot.shot.speech)) for (const speech of shot.shot.speech) {
            if (!object(speech)) continue;
            const speechUnit = speechUnits.find(unit => unit.speechId === speech.speechId)
              || (!speech.speechId && speechUnits.filter(unit => unit.eventId === speech.eventId).length === 1 ? speechUnits.find(unit => unit.eventId === speech.eventId) : undefined);
            if (!speechUnit) throw new PlanningOutputError('storyboard', '声音安排必须引用本批 speechUnits 中的有效 speechId，不能自行抄写或拼接长对白', raw);
            speech.eventId = speechUnit.eventId; speech.text = speechUnit.text;
            delete speech.speechId;
            const event = eventById.get(speech.eventId);
            if (event) { speech.speakerId = event.speakerId; if (event.listenerId) speech.listenerId = event.listenerId; else delete speech.listenerId; }
          }
          if (Array.isArray(shot.visualAssetIds) && Array.isArray(shot.shot.visibleCharacterIds)) {
            const characterIds = new Set(adaptation.characters.map(character => character.id));
            shot.visualAssetIds = [...new Set([...shot.shot.visibleCharacterIds, ...shot.visualAssetIds.filter(id => !characterIds.has(id))])];
          }
        }
        const missingIds = [...new Set(normalized.flatMap(shot => list(shot.visualAssetIds)))].filter(id => !registry.visualAssets.some(asset => asset.id === id));
        const provisional = { ...progress.accepted, [unit.id]: { shots: normalized } };
        const registryIssues = validatePlanning({ ...prefixInputs(adaptation, performance, units.slice(0, index + 1)), storyboard: assembleStoryboard(registry, units, provisional), checkOpeningHooks: false })
          .filter(issue => ['invalid_asset', 'unknown_character_asset', 'invalid_id'].includes(issue.code));
        if (registryIssues.length) throw new PlanningValidationError(registryIssues);
        if (missingIds.length) {
          // Resolve explicit dependencies separately; never ask the shot model
          // to regenerate a scene just to fill static asset descriptions.
          const sourceCharacters = new Map(adaptation.characters.map(character => [character.id, character]));
          const sourceLocations = new Map(adaptation.scenes.map(scene => [scene.locationId, scene]));
          const assets = await complete('storyboard', '当前阶段：分镜拆解。当前子任务：补齐共用素材设定。只输出 {"visualAssets":[{"id":"输入ID","kind":"character或location或prop","name":"名称","description":"静态可见设定"}]}。必须为 missingIds 中每个 ID 恰好提供一项。不要输出镜头、episodes 或剧情，不修改已登记素材。人物和地点沿用输入名称及身份；description 只写可重复生成的外观、服装、空间设施或道具形制，避免动作、情绪和剧情。', JSON.stringify({ storyboardTask: 'assets', missingIds,
            characters: adaptation.characters.filter(character => missingIds.includes(character.id)),
            locations: adaptation.scenes.filter(scene => missingIds.includes(scene.locationId)).map(scene => ({ id: scene.locationId, title: scene.title, setting: scene.setting })),
            scene: { title: unit.scene.title, setting: unit.scene.setting, events }, registry }));
          if (!object(assets) || !Array.isArray(assets.visualAssets) || assets.visualAssets.length !== missingIds.length || new Set(assets.visualAssets.map(asset => asset?.id)).size !== missingIds.length) throw new PlanningOutputError('storyboard', '缺失素材设定没有完整对应 missingIds', assets);
          for (const asset of assets.visualAssets) {
            if (!object(asset) || !missingIds.includes(asset.id)) throw new PlanningOutputError('storyboard', '素材设定返回了未知 ID', assets);
            const character = sourceCharacters.get(asset.id), location = sourceLocations.get(asset.id);
            registry.visualAssets.push({ ...asset, ...(character ? { kind: 'character', name: character.name } : location ? { kind: 'location' } : {}) });
          }
        }
        const accepted = { ...progress.accepted, [unit.id]: { shots: normalized } };
        const result = assembleStoryboard(registry, units.slice(0, index + 1), accepted);
        const issues = validatePlanning({ ...prefixInputs(adaptation, performance, units.slice(0, index + 1)), storyboard: result, checkOpeningHooks: false });
        if (issues.length) throw new PlanningValidationError(issues);
        progress.registry = registry; progress.accepted = accepted; progress.completed = index + 1;
        delete progress.failedUnit; delete progress.feedback;
        state.feedback = list(state.feedback).filter(issue => issue.stage !== 'storyboard');
        if (!state.feedback.length) delete state.feedback;
        await update();
        break;
      } catch (error) {
        if (!(error instanceof PlanningValidationError)) throw error;
        if (error instanceof PlanningOutputError && candidate === undefined) candidate = error.output.value;
        feedback = error.issues;
        progress.failedUnit = { id: unit.id, candidate }; progress.feedback = feedback;
        state.rejectedOutput = { stage: 'storyboard', sceneId: unit.scene.id, unitId: unit.id, value: candidate };
        state.feedback = feedback;
        await update();
        if (attempt === 2) { error.sceneRetryExhausted = true; throw error; }
      }
    }
  }
  const result = assembleStoryboard(progress.registry, units, progress.accepted);
  const issues = validatePlanning({ adaptation, performance, storyboard: result });
  if (issues.length) { const error = new PlanningValidationError(issues); error.sceneRetryExhausted = true; throw error; }
  delete progress.currentSceneId; delete progress.currentUnitId;
  return result;
}
