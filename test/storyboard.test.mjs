import assert from 'node:assert/strict';
import test from 'node:test';
import { ASSET_VIEWS, DEFAULT_STYLE, STORYBOARD_SYSTEM, assetSheetPrompt, shotPrompts, castConstraint, performanceConstraint } from '../server/storyboard.mjs';

test('剧本拆解系统提示词覆盖专业分镜、场景合理性与首尾帧衔接', () => {
  for (const keyword of ['style', '共用锚定', 'purpose', 'endState', 'cameraPath', '180 度轴线', '视线匹配', '逐字保留', '不锈钢置物架', '分屏', '交流对象', '直视镜头', '屏幕左右']) {
    assert.ok(STORYBOARD_SYSTEM.includes(keyword), `缺少要求：${keyword}`);
  }
  assert.match(STORYBOARD_SYSTEM, /场景与道具设定必须符合现实生活常识/);
  assert.match(STORYBOARD_SYSTEM, /连续镜头首帧必须承接上一镜 shot\.endState/);
});

test('素材设定图提示词统一全剧风格并禁止臆造场景物件', () => {
  const style = '写实生活喜剧，当代中国大学校园，自然光与宿舍顶灯';
  const prompt = assetSheetPrompt({ name: '宿舍厕所隔间', kind: 'location', description: '狭小隔间，蹲便器，木门，瓷砖墙地' }, { style });
  assert.ok(prompt.startsWith('为「宿舍厕所隔间」制作可在全剧重复引用的四格设定图。'));
  assert.match(prompt, new RegExp(style));
  assert.match(prompt, new RegExp(ASSET_VIEWS.location));
  assert.match(prompt, /禁止添加设定之外的家具、设备、装饰/);
  assert.match(prompt, /符合真实生活空间的功能与常识/);
  assert.match(prompt, /保持空置，无人物/);
  assert.match(prompt, /几何基准/);
  assert.match(prompt, /只允许改变相机视角/);
  const character = assetSheetPrompt({ name: '室友A', kind: 'character', description: '寸头，白色 T 恤' });
  assert.match(character, /纯色中性摄影棚背景/);
  assert.match(character, new RegExp(DEFAULT_STYLE.slice(0, 10)));
});

test('分镜首帧提示词强制单幅画面、注入风格与上一镜落幅衔接', () => {
  const previous = {
    title: '试探',
    shot: { number: '1-1', endState: '室友A凑近室友B，手指停在半空；室友B停笔抬头看向A' },
  };
  const next = {
    title: '反击',
    shot: { startState: '室友B已经从书桌前站起，身体前倾' },
  };
  const scene = {
    title: '懵逼',
    duration: 4,
    imagePrompt: '中景，室友B坐在书桌前，笔尖悬停，转头看向左侧的室友A。',
    videoPrompt: '0–2 秒：室友B缓慢转头；2–4 秒：眉头紧锁，开口询问。',
    shot: {
      number: '1-2', setting: '宿舍，夜晚', group: '质问', purpose: '反应镜头，制造疑惑',
      framing: '中景→近景', lens: '50mm 平视', camera: '起幅中景，缓慢前推至近景，匀速，停在B面部',
      cameraPath: '镜头从B右前方缓慢前推约 0.5 米', transition: '承接', startState: '室友B坐在书桌前，笔尖悬停',
      endState: '室友B眉头紧锁，身体微微前倾看向左侧的室友A',
      sound: '环境：风扇声', dialogue: '室友B：“你为啥这么说？”',
      groupPositive: '两人都在宿舍内', groupNegative: '禁止出现第三个人', positive: '室友B穿灰色卫衣', negative: '禁止换装',
    },
  };
  const prompts = shotPrompts(scene, { style: '写实生活喜剧', previous, next, assets: [{ name: '室友B', kind: 'character' }, { name: '宿舍', kind: 'location' }] });
  assert.match(prompts.imagePrompt, /单幅分镜首帧/);
  assert.match(prompts.imagePrompt, /严禁分屏、上下分格/);
  assert.match(prompts.imagePrompt, /全剧视觉风格：写实生活喜剧/);
  assert.match(prompts.imagePrompt, /入镜素材：室友B（人物）、宿舍（场景）/);
  assert.match(prompts.imagePrompt, /上一镜《试探》.*镜尾状态：室友A凑近室友B/);
  assert.match(prompts.imagePrompt, /必须从该状态自然承接/);
  assert.match(prompts.imagePrompt, /禁止无理由直视镜头/);
  assert.match(prompts.imagePrompt, /首帧画面（0 秒）：中景，室友B坐在书桌前/);
  assert.doesNotMatch(prompts.imagePrompt, /包含对话|包含音效|风扇声/);

  assert.match(prompts.videoPrompt, /镜号 1-2 · 宿舍，夜晚 · 动作组 质问/);
  assert.match(prompts.videoPrompt, /画面提示词（0–4 秒）：0–2 秒：室友B缓慢转头/);
  assert.match(prompts.videoPrompt, /景别：中景→近景\n运镜：起幅中景，缓慢前推至近景/);
  assert.match(prompts.videoPrompt, /镜头轨迹：镜头从B右前方缓慢前推约 0\.5 米/);
  assert.match(prompts.videoPrompt, /包含对话：室友B：“你为啥这么说？”\n包含音效：环境：风扇声/);
  assert.match(prompts.videoPrompt, /正向锚定：两人都在宿舍内\n本镜：室友B穿灰色卫衣/);
  assert.match(prompts.videoPrompt, /负向锚定：禁止出现第三个人\n本镜：禁止换装/);
  assert.match(prompts.videoPrompt, /镜尾落幅（必须停在）：室友B眉头紧锁/);
  assert.match(prompts.videoPrompt, /下一镜《反击》首帧将从此状态承接：室友B已经从书桌前站起/);
  assert.match(prompts.videoPrompt, /单镜头连续拍摄，不切镜、不分屏/);
  assert.match(prompts.videoPrompt, /同机位连续拍摄不得交换站位/);
  assert.match(prompts.videoPrompt, /屏幕方位按新机位投影/);
});

test('闪回镜头明确切换时空，旧项目无 shot 时保持原提示词', () => {
  const previous = { title: '逻辑漏洞', shot: { number: '1-3', endState: '室友A抱胸站在床边' } };
  const scene = {
    title: '闪回：厕所喊话', duration: 3, imagePrompt: '厕所隔间内，室友B拍门。', videoPrompt: '室友B拍门大喊。',
    shot: { number: '1-4', framing: '中景', camera: '手持轻晃', transition: '闪回', endState: '室友B回头张望', dialogue: '无', sound: '拍门声' },
  };
  const prompts = shotPrompts(scene, { style: '写实', previous });
  assert.match(prompts.imagePrompt, /本镜为「闪回」/);
  assert.match(prompts.imagePrompt, /明确切换到新的时空/);
  assert.doesNotMatch(prompts.imagePrompt, /必须从该状态自然承接/);
  assert.deepEqual(shotPrompts({ imagePrompt: '旧首帧', videoPrompt: '旧视频' }), { imagePrompt: '旧首帧', videoPrompt: '旧视频' });
});

test('面对面对白绑定角色身份，侧边固定机位且不为过肩说话人补造正脸', () => {
  const shot = { pov: { type: 'objective' }, visibleCharacterIds: ['c1', 'c2'],
    speech: [{ speakerId: 'c2', listenerId: 'c1', delivery: 'onscreen', start: 0, end: 2.5 }] };
  const assets = [{ id: 'c1', name: '老大', kind: 'character' }, { id: 'c2', name: '室友', kind: 'character' }];
  const prompts = shotPrompts({ duration: 3, shot, imagePrompt: '室友肩后拍老大', videoPrompt: '室友发问，老大停下手机动作' }, { assets });
  for (const prompt of Object.values(prompts)) {
    assert.match(prompt, /摄影机固定在对话轴线侧边/);
    assert.match(prompt, /室友（c2）向老大（c1）说话/);
    assert.match(prompt, /嘴部被遮挡或背对机位，保留遮挡和朝向/);
    assert.match(prompt, /老大（c1）仅一个身体、室友（c2）仅一个身体/);
    assert.match(prompt, /不复制人物来满足两个位置/);
  }
});

test('空镜不因旁白添加人物，主观交流保留视角，非对白镜头不强制固定', () => {
  assert.match(castConstraint({ visibleCharacterIds: [] }, [{ id: 'c1', name: '叙述者', kind: 'character' }]), /清单：空镜，无人物/);
  assert.doesNotMatch(castConstraint({ visibleCharacterIds: [] }), /undefined/);
  const subjective = performanceConstraint({ pov: { type: 'subjective', characterId: 'c1', reason: '面对交流对象' },
    speech: [{ speakerId: 'c2', listenerId: 'c1', delivery: 'onscreen' }] });
  assert.match(subjective, /允许看向镜头方向/);
  assert.doesNotMatch(subjective, /摄影机固定在对话轴线侧边/);
  assert.doesNotMatch(performanceConstraint({ speech: [{ delivery: 'innerVoice', speakerId: 'c1' }] }), /摄影机固定在对话轴线侧边/);
  assert.match(performanceConstraint({ speech: [{ delivery: 'offscreen', speakerId: 'c2', listenerId: 'c1', start: 0, end: 2 }] }), /说话人保持画外，入镜者不代说、不对口型/);
});

test('多阶段表演只进入视频，分镜图只包含起幅瞬间和静态交流关系', () => {
  const prompts = shotPrompts({ title: '逻辑悖论', duration: 7,
    imagePrompt: '病房中景，病人平躺，两名警察站在床边。',
    videoPrompt: '0–4 秒警察询问；4–6 秒病人报出车牌；6–7 秒警察笔尖停顿。',
    shot: { framing: '中景→近景', startState: '病人平躺，警察持记录板。', endState: '警察笔尖停顿。',
      speech: [{ speakerId: 'police', listenerId: 'patient', delivery: 'onscreen', start: 0.5, end: 4 }] },
  });
  assert.match(prompts.imagePrompt, /本镜首帧状态：病人平躺，警察持记录板/);
  assert.match(prompts.imagePrompt, /起幅景别：中景\n/);
  assert.match(prompts.imagePrompt, /交流关系：police向patient说话/);
  assert.match(prompts.imagePrompt, /参考素材的网格仅用于识别外观/);
  assert.match(prompts.imagePrompt, /直接作为视频首帧/);
  assert.match(prompts.imagePrompt, /分层展示、上下两层/);
  assert.match(prompts.imagePrompt, /统一机位、透视、光照与遮挡关系/);
  assert.doesNotMatch(prompts.imagePrompt, /0\.5–4 秒|4–6 秒|笔尖停顿|中景→近景/);
  assert.match(prompts.videoPrompt, /4–6 秒病人报出车牌/);
  assert.match(prompts.videoPrompt, /镜尾落幅（必须停在）：警察笔尖停顿/);
  assert.match(prompts.videoPrompt, /同一画面随时间依次变化/);
});
