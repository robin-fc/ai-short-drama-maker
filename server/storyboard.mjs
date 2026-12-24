export const DEFAULT_STYLE = '写实影视质感，真实摄影机拍摄观感，自然光影与生活化场景，统一色调与镜头语言；不要卡通、插画、3D 渲染或游戏 CG 感。';

export const STORYBOARD_SYSTEM = [
  '当前阶段：分镜拆解。你是资深短剧分镜导演兼摄影指导。基于已完成的 adaptation 影视化改编和 performance 表演节拍设计可拍摄镜头，保留其集次、场次、对白、动作、叙事顺序与信息揭示时机。不得回退为直接拆解口述原文，不擅自恢复已外化的旁白或增加闪回。',
  '原文仅为创作素材，改编已完成合理扩写与重组，以 adaptation 为拍摄依据，不重新要求逐行对应原文。执行 openingHooks，尽早呈现具体冲突或悬念；十秒仅为节奏建议，不为卡时间删戏、压缩自然表演或阻断规划。后续镜头发展或回应开场 promise。',
  '只输出一个 JSON 对象，包含 style、visualAssets 和 episodes 三个字段。先按表演关注点安排机位和镜头，再汇总实际需要的静态视觉素材。本阶段仅规划素材，语义校验通过后才生成素材图片。',
  '每镜 shot 额外必须包含 dramaticSceneId（改编场景 ID）、locationId、timeId、beatIds（本镜承接的节拍 ID 数组）、visibleCharacterIds（实际入镜人物 ID 数组，空镜为 []）、pov、speech、reveals。按事件顺序完整覆盖节拍；长节拍可拆镜，多个相连节拍可共镜，不机械规定镜头数。每集 title 使用对应改编场景的 episode。',
  'pov:{type:"objective"或"subjective",characterId,reason}。客观镜头可不填 characterId；主观镜头必须填写观察者和叙事理由，相机位于其眼睛位置，观察者本人默认不入镜。如确需看见自身手脚，增加 observerVisible:true 和 visibilityReason。被观察者可以看向代表交流对象的镜头，不能把这种交流误判为直视观众。',
  'speech:[{eventId,speakerId,listenerId,text,delivery,start,end}] 按声音发生顺序排列。eventId 对应改编声音事件；speakerId/listenerId 使用改编人物 ID；text 逐字沿用改编事件，跨镜可拆成连续片段但不得重复或遗漏。delivery 为 onscreen（口播且入镜）、offscreen（画外现场对白，说话人不入镜）、innerVoice（内心独白）或 voiceover（叙述旁白）；start/end 是镜内起止秒数。无对白填 []。说话者可以在画外，画面拍听者的感知和回应，不要把画外现场对白改成内心独白。',
  'reveals 为本镜向观众揭示的 information ID 数组，没有填 []。首帧、动作和道具均不得早于对应 revealEventId 所属节拍泄露信息。visualAssets 的人物 id 必须与改编人物 ID 一致；只有本镜实际可见人物才进入 visibleCharacterIds 和 visualAssetIds。画外说话者和主观观察者无需为该镜生成角色参考图。',
  'style：一句全剧统一的视觉风格说明，写清年代与地域、类型质感、色调、光线来源和镜头质感，例如“写实生活喜剧，当代中国大学校园，自然光与宿舍顶灯，轻手持纪实感，低饱和暖调，不要 3D 动画或偶像剧滤镜”。所有素材设定图和分镜都必须服从 style，不得出现风格漂移。',
  'visualAssets 每项包含 id、kind（character、location 或 prop）、name、description。为需要统一的角色、场景和关键道具分配跨集稳定且唯一的 ID，同一素材重复出现时始终用同一 ID。',
  '素材 description 只写静态、可见、可复现的基准设定，不写情绪变化、剧情动作或镜头信息。人物写年龄、性别、体型、脸型、五官辨识点、发型、固定服装（颜色、材质、款式）与标志特征，服装全剧锁定；场景写地域与年代、空间类型、尺度、出入口、固定设施与材质、光线来源；道具写数量、尺寸比例、轮廓、材质、颜色与字样。',
  '场景与道具设定必须符合现实生活常识和该空间的功能：只写剧本明确出现或该场景必然存在的固定设施，禁止臆造与场景功能不符的物件。例如宿舍厕所隔间只应有蹲便器或马桶、隔间门与门锁、瓷砖墙地、纸篓、挂衣钩、纸巾盒等，不得出现不锈钢柜、不锈钢置物架、书桌、沙发、冰箱等不合常理的物件。禁止添加剧本没有的装饰、家具或设备。',
  'episodes 每项包含 title、actionGroups 和 scenes。actionGroups 每项包含 id、name、setting、positive、negative，集中记录场次与同组镜头的共用锚定。actionGroups 只写组内所有镜头都成立的共用状态，不得与单镜画面冲突；单镜有特殊站位或状态时写在 shot.positive 或 shot.negative。scenes 按镜头顺序排列，每项包含 title、description（一句专业分镜文本：主体＋动作＋情绪＋景别或运镜意图）、duration（整数秒）、visualAssetIds、imagePrompt、videoPrompt 和 shot。',
  'visualAssetIds 只列本镜画面内实际可见的素材，按“人物→场景→道具”的顺序排列，最多 24 项。不要列画外音人物、本镜结尾才揭示的道具或其他场次的物件。若道具在镜内揭示，在 imagePrompt 明确第 0 秒仍处于隐藏状态。',
  'shot 包含：number（镜号，如 1-1、1-2；未给出时按场次-镜序编号）、group（本集动作组 ID）、purpose（本镜叙事功能，如建立关系、试探、反转、笑点、反应）、framing（起幅景别→落幅景别，如“中景→近景”）、lens（焦段与视角，如“50mm 平视”）、camera（完整运镜：起幅景别、运动方式与速度、落幅位置，如“起幅中景，缓慢前推至近景，匀速，停在 A 面部”）、cameraPath（镜头相对主体的运动轨迹与构图变化）、transition（与上一镜的衔接方式：承接、硬切、反打、主观、闪回、换景等）、startState（第 0 秒首帧状态）、endState（镜尾落幅状态：人物位置、朝向、视线、表情、道具位置与光线状态，必须能被下一镜首帧直接承接）、sound（环境声与音效）、dialogue（原话、说话人、语气及口播、OS 或画外音）、positive、negative、setting。没有音效或对白填“无”。setting、positive、negative 只写本镜需要补充或覆盖动作组的部分。',
  '对白必须逐字保留已改编场景中的声音事件，以 speech 为准并提供一致的 shot.dialogue 可读摘要。原文的转述与动作已经过影视化转换，不得再把原文叙述强塞为现场口播；保留改编明确安排的独白和旁白。',
  '运镜必须专业、克制、有动机：固定、缓慢推近、缓慢拉远、横摇、纵摇、跟移、横移、升降、环绕、轻手持等，写清速度与起止位置；单镜安排一种主要运镜。按关注点选择景别，不强迫相邻镜头变焦或推近。遵守 180 度轴线、视线匹配和 30 度法则；同机位连续动作保持屏幕方向，切换主观或反打机位时保持真实空间关系。不要写没有画面依据的快速跟移或剧烈晃动。',
  '对白表演必须服从交流关系：两人或多人面对面说话时，逐一写明“谁在画面哪一侧、身体朝向谁、视线落在谁的眼睛或身体上、对方如何回应”，明确交流对象，默认采用过肩、侧面双人或反打构图；说话人不得无故正面直视镜头或观众，不得把镜头当成对话对象。只有剧本明确要求独白、采访、直播、旁白、主观视角或打破第四墙时，才允许看向镜头，并在 shot.positive 中写明“直视镜头的叙事理由”。反应镜头也必须保持视线匹配，角色看向画外对手时要写明对手所在方向。',
  '普通客观面对面对白默认使用对话轴线侧边的固定机位，人物面对彼此，以侧脸或四分之三侧脸交流；camera、cameraPath、framing、imagePrompt、videoPrompt 和首尾状态均保持同一固定构图，不自动推近、环绕或转为正脸口播。主观镜头及剧本明确要求的特殊调度按叙事理由安排。过肩人物的肩背与其本体是同一人；背面看不见嘴时不必展示口型，不得为交代说话另造一张脸或第二个身体。',
  '人物唯一性：visibleCharacterIds 不得重复，每个 ID 在同一时刻仅对应一个身体；素材四格是同一人的不同参考视角，不是四个人。对白、反应、前景肩背不得使同一人物重复入镜。动作组只记录世界空间关系，不锁定所有机位下的屏幕左右；单镜 startState、imagePrompt 与 positive 的屏幕方位必须一致，禁止同时要求同一人出现在左右两处。',
  '每个涉及人物的镜头显式记录空间位置与朝向：该机位下的屏幕左右、前后景、站坐、身体朝向与视线目标。禁止只写“自然交流”等泛化描述。多人同框先建立真实位置和 180 度轴线，再安排对白与反应；同机位连续拍摄禁止凭空交换位置。主观观察者、画外交流对象的位置也要明确，反打后按新的机位投影，不能强行复制上一镜屏幕左右。',
  '正向锚定写本镜必须保持的造型、空间方位、道具数量与状态，并明确剧情安排的变化；负向锚定写具体禁止项：串脸、换人、换装、服饰漂移、人物数量变化、分屏、拼图、多视图、设定图排版、白底人像、提前出现、道具消失或复原、时代错误、不合常理的场景物件及越过当前剧情。',
  'imagePrompt 只描述第 0 秒的一张可拍摄画面：景别、机位、光线、人物位置与朝向、姿态、表情、服装、视线目标、道具状态和环境细节。必须与 shot.startState 一致；同场连续镜头首帧必须承接上一镜 shot.endState，保持真实空间关系、朝向、服装与道具状态；同机位保持屏幕左右，反打或主观镜头按新视角投影。换景或闪回用 locationId/timeId 和 transition 明确区分。不要写“参考图”“图 1”等字样。',
  'imagePrompt 不写时间轴、阶段列表、起落幅对照或四格布局，只写一个瞬间。多个动作阶段只在 videoPrompt 中按时间依次描述，表示同一完整画面的演化，不能同时展示为多个画面。',
  'videoPrompt 写从首帧开始的连续画面变化：按时间顺序写 0 秒起幅、动作与表情变化、镜头运动轨迹、镜尾落幅状态（与 shot.endState 一致）。每镜只拍一个连贯动作或表演节拍，有多个节拍时标明镜内时间段（如 0–2 秒、2–4 秒），从 0 秒计时。对白发生时嘴型只服务于当前说话人，听者保持看向说话人并做自然反应；不得让任何角色在无叙事理由时看向镜头。只写本镜发生的事，不写后续剧情，不切镜。内心独白保持嘴唇自然，不对口型；画外音人物保持在画外。',
  '同场连续动作共用一个动作组，每个镜头单独生成视频。按表演节拍、对白与停顿计算时长，每镜 1–30 秒；超过时长拆镜，禁止统一默认四秒或靠加速台词塞入动作。镜内发起新动作时首帧保留发起前的状态，在视频中完成发起、过程与反应；接续上一镜正在进行的动作时，首帧可处于动作中，但必须承接姿态、方向及物件状态，不能无故重置动作。保留文字道具及确切字样。分镜图和视频不添加字幕、标题、标号、水印或边框。输出前自检：对白对象、人物朝向、视线目标、180 度轴线、首尾状态、素材与信息揭示必须一致。',
  '按世界空间而非屏幕坐标承接连续动作：startState 明确人物或物件在原场景中的起点与姿态，videoPrompt 交代本镜内必要的转身、移动、接触或交接，endState 记录落点与结果；机位或景别变化无需让人物额外搬位。不要把“开始某动作”当作已到达另一个地点，不凭空增加助跑区或中间位置。仅当已给出的状态确实无法由镜内过程连接时才调整调度；允许正常省略和动作衔接，不强制每次改变动作都加全景或过渡镜头。',
  '动作组只锁定空间位置和物件状态，不一律禁止背对、回避、接触、看向主观机位或情绪变化。反打和主观镜头沿用场景 locationId/timeId，机位变化不等于换地点；屏幕左右根据机位投影变化，不能强行锁成同一个左右构图。',
  '严格遵守以下 JSON 层级示意（示意 ID 不是剧情内容，实际必须引用输入 adaptation/performance 的原始 ID）：{"style":"全剧风格","visualAssets":[{"id":"改编人物ID","kind":"character","name":"人物名","description":"静态设定"}],"episodes":[{"title":"改编场景episode原值","actionGroups":[],"scenes":[{"title":"镜头标题","description":"镜头描述","duration":6,"visualAssetIds":["改编人物ID"],"imagePrompt":"第0秒画面","videoPrompt":"镜内动作变化","shot":{"number":"1-1","group":"","dramaticSceneId":"改编场景ID","locationId":"改编地点ID","timeId":"改编时间ID","beatIds":["表演节拍ID"],"visibleCharacterIds":["改编人物ID"],"pov":{"type":"objective"},"speech":[{"eventId":"改编声音事件ID","speakerId":"改编人物ID","listenerId":"有效听者ID，没有则省略","text":"改编事件原话","delivery":"onscreen","start":0,"end":4}],"reveals":[],"startState":"起始状态","endState":"结束状态","framing":"景别","lens":"焦段","camera":"运镜","cameraPath":"轨迹","transition":"衔接","sound":"环境声","dialogue":"声音摘要","positive":"正向锚定","negative":"负向锚定","setting":"场景"}}]}]}。dramaticSceneId、locationId、timeId、beatIds、visibleCharacterIds、pov、speech、reveals 全部位于 scenes[].shot 内，禁止放在 scenes[] 外层。人物素材 ID 不另编 V001 等编号；声音不可只写 dialogue 而遗漏 speech；无声音、无揭示时分别写 shot.speech:[]、shot.reveals:[]。',
].join('\n');

export const ASSET_VIEWS = Object.freeze({
  character: '左上正面全身，右上人物右侧面全身，左下背面全身，右下面部正面近景。四格必须是同一人物、同一套服装、同一站姿基准和同一身高比例；相机只改变观察方向，不改变人物体型、发型、发色、服装层次或五官。纯色中性摄影棚背景，柔和均匀布光；不添加任何道具、文字或额外人物。',
  location: '左上从入口向内的广角全景，右上从入口左侧 90 度的侧向广角，左下垂直俯视空间布局（平面布局），右下从空间内部朝入口的反向全景。四格必须共享同一张空间平面图：入口、门、洁具、固定设施的相对位置、朝向、数量和尺寸比例完全一致，只改变相机位置；保持空置，无人物、无新增家具。',
  prop: '左上正面，右上从道具右侧观察的侧面，左下垂直俯视，右下三分之四右前方视角。四格必须是同一件道具、同一数量和同一朝向基准，只改变相机位置；统一比例、材质、颜色与可识别标记，完整展现轮廓；纯色中性背景，无其他物品。',
});

export function assetSheetPrompt({ name, kind, description }, { style = DEFAULT_STYLE } = {}) {
  const background = kind === 'character'
    ? '人物背景为纯色中性摄影棚背景，柔和均匀布光；不添加任何道具、文字或额外人物。'
    : kind === 'location'
      ? '场景保持空置，无人物；严格按固定设施清单绘制，不添加清单外的家具、设备或装饰。'
      : '使用纯色中性背景，只表现这一件道具，不添加其他物品。';
  return [
    `为「${name}」制作可在全剧重复引用的四格设定图。`,
    `全剧统一视觉风格：${style}`,
    `固定视觉设定：${description}`,
    ASSET_VIEWS[kind],
    `设定图规范：以 2×2 网格输出四个清晰、互不遮挡、大小一致的视图，各格表现同一素材，造型、比例、材质与颜色完全一致；${background}`,
    '先在内部建立唯一的空间/物体几何基准，再从四个视角渲染；四格之间只允许改变相机视角，不允许改变布局、透视关系、数量、比例、门窗位置、洁具位置、道具朝向或人物服装细节。只画固定视觉设定中列出的内容，禁止添加设定之外的家具、设备、装饰、人物、文字、标签、色卡或水印；场景与道具必须符合真实生活空间的功能与常识。设定图只用于统一外观，不是成片画面。',
  ].join('\n');
}

const SCENE_CHANGE = /闪回|回忆|换景|切至|切换|切回|回到|返回|转场|梦|想象/;

export function changesSpaceTime(scene, previous) {
  if (!previous) return false;
  const current = scene.shot || {}, before = previous.shot || {};
  const identified = current.locationId && before.locationId && current.timeId && before.timeId;
  return identified ? current.locationId !== before.locationId || current.timeId !== before.timeId
    : SCENE_CHANGE.test(current.transition || '') || SCENE_CHANGE.test(scene.title || '');
}

export function performanceConstraint(shot, characters = [], { firstFrame = false } = {}) {
  if (shot?.pov?.type === 'subjective') return `主观机位：观察者为 ${shot.pov.characterId}，相机位于其眼睛位置。理由：${shot.pov.reason}。${shot.pov.observerVisible ? `只允许按明确理由显示自身局部：${shot.pov.visibilityReason}。` : '观察者本人不入镜。'}被观察者面向此交流对象时允许看向镜头方向，这不是直视观众；保持真实空间位置、眼线高度与视线匹配。`;
  const names = new Map(characters.map(item => [item.id, item.name]));
  const label = id => names.has(id) ? `${names.get(id)}（${id}）` : id;
  const dialogue = (shot?.speech || []).filter(item => ['onscreen', 'offscreen'].includes(item.delivery) && item.listenerId && item.listenerId !== item.speakerId);
  return [
    '表演与视线约束：人物只朝向已写明的交流对象或动作目标；面对面对白可采用侧面、过肩或反打视角，禁止无理由直视镜头/观众；保持空间位置和 180 度轴线，同机位连续拍摄不得交换站位，切换机位后的屏幕方位按新机位投影。剧本安排的背对、回避与肢体互动按具体节拍执行。',
    dialogue.length && '普通客观对白机位约束（优先于提示词中的推近、环绕和正脸口播要求）：摄影机固定在对话轴线侧边，全程保持首帧机位、景别与构图，不推拉、不摇移、不绕到人物正面；人物身体和视线朝向交流对象，以侧脸或四分之三侧脸面对彼此。画外对象继续留在原画外方向，不为对白补入镜。',
    ...dialogue.map(item => firstFrame
      ? `交流关系：${label(item.speakerId)}向${label(item.listenerId)}说话的对象关系仅用于确定首帧朝向和视线；保持第 0 秒姿态，不绘制说话过程或后续反应。${item.delivery === 'offscreen' ? '说话人保持画外。' : '嘴部被遮挡或背对机位，保留遮挡和朝向。'}`
      : `${item.start}–${item.end} 秒：${label(item.speakerId)}向${label(item.listenerId)}说话；${item.delivery === 'offscreen' ? '说话人保持画外，入镜者不代说、不对口型' : '仅说话人按台词自然动嘴，听者不代说、不同步对口型；若说话人嘴部被遮挡或背对机位，保留遮挡和朝向，不转向观众展示嘴型'}。`),
  ].filter(Boolean).join('\n');
}

export function castConstraint(shot, assets = [], characters = []) {
  const names = new Map([...characters, ...assets].map(item => [item.id, item.name]));
  const ids = Array.isArray(shot?.visibleCharacterIds) ? [...new Set(shot.visibleCharacterIds)]
    : [...new Set(assets.filter(item => item.kind === 'character' && item.id).map(item => item.id))];
  const roster = ids.map(id => `${names.get(id) || id}（${id}）仅一个身体`).join('、');
  return [
    '人物唯一性约束：每个角色 ID 只对应一个真实人物，同一时刻只能出现一次；前景肩背、侧脸、手部与该角色本体属于同一身体，禁止另造正脸、替身、分身或重复身体。参考设定图的多个视角均属于同一人，不能复制进画面。',
    (Array.isArray(shot?.visibleCharacterIds) || ids.length > 0) && `本镜入镜人物清单：${roster || '空镜，无人物'}。清单是本镜可见人物范围，随景别自然遮挡，不为展示口型而新增人物；画外声音与其他镜头描述不增加入镜者。`,
    '空间冲突处理：动作组只提供世界空间关系，不作为本机位屏幕左右的硬约束；本镜屏幕方位以首帧构图为准，视频承接输入首帧，不同时执行互相冲突的左右站位，不复制人物来满足两个位置。',
  ].filter(Boolean).join('\n');
}

export function speechText(shot, characters = []) {
  if (!Array.isArray(shot?.speech)) return shot?.dialogue || '无';
  const names = new Map((Array.isArray(characters) ? characters : []).filter(item => item && typeof item === 'object').map(item => [item.id, item.name]));
  const modes = { onscreen: '口播', offscreen: '画外现场对白', innerVoice: '内心独白，不对口型', voiceover: '叙述旁白，不对口型' };
  return shot.speech.filter(item => item && typeof item === 'object').map(item => `${names.get(item.speakerId) || item.speakerId}（${modes[item.delivery]}，${item.start}–${item.end} 秒${item.listenerId ? `，对${names.get(item.listenerId) || item.listenerId}` : ''}）：${item.text}`).join('\n') || '无';
}

function continuityText(scene, previous) {
  const shot = scene.shot;
  const transition = shot.transition || '';
  if (previous) {
    const previousShot = previous.shot || {};
    const previousEnd = previousShot.endState || previous.description || '';
    if (changesSpaceTime(scene, previous)) {
      return `衔接（上一镜 → 本镜）：本镜为「${transition || '换景/闪回'}」，从上一镜《${previous.title}》的镜尾状态（${previousEnd}）明确切换到新的时空；不沿用上一镜的空间布局，但保持全剧视觉风格、人物造型与光线逻辑一致。`;
    }
    return `衔接（上一镜 → 本镜）：上一镜《${previous.title}》${previousShot.number ? `（镜号 ${previousShot.number}）` : ''}的镜尾状态：${previousEnd}。本镜第 0 秒首帧必须从该状态自然承接，保持真实空间位置、人物朝向、服装和道具状态；反打或主观机位按新视角重构构图和视线，不复制上一镜屏幕左右${transition ? `；衔接方式：${transition}` : ''}。`;
  }
  return `衔接：本集开场镜头，建立空间、人物关系与光线基调${transition ? `；入镜方式：${transition}` : ''}。`;
}

export const FIRST_FRAME_CONSTRAINT = '输出契约：这是一张第 0 秒的电影截图，直接作为视频首帧，整个画布只有一个取景窗口、一个瞬间。人物、道具和背景处于同一个连续空间，遵守统一机位、透视、光照与遮挡关系，完整铺满画幅。禁止把人物与背景拆成不同区域、分层展示、上下两层或前后景独立面板；前后景只表示同一场景内的自然空间纵深。参考素材的网格仅用于识别外观；提取各视图共有特征后重新构图，不继承分格布局。其他文本中的动作阶段、对白时间段、前后状态和景别变化仅供理解，不能展开为多幅画面；只画本镜首帧状态，所有后续变化留给视频按时间先后发生。禁止故事板排版、连续动作图、上下堆叠画面、分屏和拼图。';

export const VIDEO_FRAME_CONSTRAINT = '画面演化约束：全程只有一个铺满画幅的画面，承接输入首帧的统一机位、透视和空间关系，人物与背景不分层展示。动作阶段和时间段表示同一画面随时间依次变化，不能同时并列、上下分格或复制成多个画面。';

export function shotPrompts(scene, context = {}) {
  const { shot, duration, imagePrompt, videoPrompt } = scene;
  if (!shot) return { imagePrompt, videoPrompt };
  const { style, previous, next, assets = [], characters = [] } = context;
  const heading = [shot.number && `镜号 ${shot.number}`, shot.setting, shot.group && `动作组 ${shot.group}`].filter(Boolean).join(' · ');
  const anchors = [
    (shot.groupPositive || shot.positive) && `正向锚定：${[shot.groupPositive, shot.positive && `本镜：${shot.positive}`].filter(Boolean).join('\n')}`,
    (shot.groupNegative || shot.negative) && `负向锚定：${[shot.groupNegative, shot.negative && `本镜：${shot.negative}`].filter(Boolean).join('\n')}`,
  ];
  const assetLine = assets.length
    ? `入镜素材：${assets.map(({ name, kind }) => `${name}（${{ character: '人物', location: '场景', prop: '道具' }[kind] || '素材'}）`).join('、')}`
    : '';
  const continuity = continuityText(scene, previous, next);
  const singleFrame = '只生成一张完整的单幅画面，铺满整个画幅；严禁分屏、上下分格、左右分栏、拼贴、四格/多格、设定图排版、多视图、白底人物全身像、重复主体、边框、字幕、文字或水印。';
  const performanceRule = [performanceConstraint(shot, [...characters, ...assets]), castConstraint(shot, assets, characters)].join('\n');
  const tail = [
    shot.endState && `镜尾落幅（必须停在）：${shot.endState}`,
    next?.shot?.startState && !changesSpaceTime(next, scene) && `下一镜《${next.title}》首帧将从此状态承接：${next.shot.startState}`,
  ];
  return {
    imagePrompt: [
      `【单幅分镜首帧】${singleFrame}`,
      heading,
      shot.purpose && `叙事功能：${shot.purpose}`,
      `首帧画面（0 秒）：${imagePrompt}`,
      shot.startState && `本镜首帧状态：${shot.startState}`,
      shot.framing && `起幅景别：${shot.framing.split(/→|->|至/)[0].trim()}`,
      shot.lens && `焦段与视角：${shot.lens}`,
      style && `全剧视觉风格：${style}`,
      assetLine,
      continuity,
      ...anchors,
      performanceConstraint(shot, [...characters, ...assets], { firstFrame: true }),
      castConstraint(shot, assets, characters),
      FIRST_FRAME_CONSTRAINT,
      '只输出当前镜头第 0 秒的一张画面。本镜锚定优先；动作和道具保持首帧状态，留到视频中再发生变化。无字幕、镜号或水印。',
    ].filter(Boolean).join('\n'),
    videoPrompt: [
      VIDEO_FRAME_CONSTRAINT,
      heading,
      shot.purpose && `叙事功能：${shot.purpose}`,
      `画面提示词（0–${duration} 秒）：${videoPrompt}`,
      shot.framing && `景别：${shot.framing}`,
      shot.camera && `运镜：${shot.camera}`,
      shot.lens && `焦段与视角：${shot.lens}`,
      shot.cameraPath && `镜头轨迹：${shot.cameraPath}`,
      shot.transition && `衔接方式：${shot.transition}`,
      `包含对话：${speechText(shot, characters)}`,
      `包含音效：${shot.sound || '无'}`,
      ...anchors,
      ...tail,
      style && `全剧视觉风格：${style}`,
      performanceRule,
      '从输入首帧的构图、造型、站位和道具状态开始，单镜头连续拍摄，不切镜、不分屏、不出现设定图/多视图/拼图；按本镜动作自然过渡，本镜锚定优先。按每段声音的类型安排口型：内心独白与叙述旁白不对口型，画外现场对白的说话人保持在画外。无字幕、镜号或水印。',
    ].filter(Boolean).join('\n'),
  };
}
