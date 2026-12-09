import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { crc32 } from 'node:zlib';

const microseconds = 1_000_000;
const formats = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const mediaExtensions = new Set(['.mp4', '.mov', '.m4v']);
const canvasSizes = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:3': [1440, 1080], '3:4': [1080, 1440] };
const directoryUpdates = new Map();
const zip32Limit = 0xffffffff;
const zip16Limit = 0xffff;

function draftId() {
  return randomUUID().toUpperCase();
}

function httpError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode, status: statusCode });
}

function safeTitle(title, fallback = '短剧', length = 34) {
  const cleaned = String(title ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim();
  return [...cleaned].slice(0, length).join('').replace(/[. ]+$/g, '') || fallback;
}

async function readMedia(url, options) {
  if (typeof url !== 'string') return null;
  const parsed = new URL(url, options.publicOrigin || 'http://localhost');
  if (parsed.origin !== new URL(options.publicOrigin || 'http://localhost').origin) return null;
  const parts = decodeURIComponent(parsed.pathname).split('/');
  const root = parts[1] === 'media' ? options.mediaRoot : parts[1] === 'assets' ? options.demoRoot : null;
  const fileName = parts[2] ?? '';
  const extension = extname(fileName).toLowerCase();
  if (!root || parts.length !== 3 || /[\\:\0]/.test(fileName) || !formats.has(extension)) return null;
  const actualRoot = await realpath(root);
  const source = await realpath(join(actualRoot, fileName));
  const child = relative(actualRoot, source);
  if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) return null;
  const file = await stat(source);
  if (!file.isFile() || file.size < 8) return null;
  return { source, extension, size: file.size };
}

async function readBytes(file, size, start) {
  const bytes = Buffer.alloc(size);
  const { bytesRead } = await file.read(bytes, 0, size, start);
  return bytesRead === size ? bytes : null;
}

// ISO BMFF stores timing and track dimensions in metadata boxes. Reading the
// headers by offset keeps exports independent of FFmpeg and video file size.
async function readBoxes(file, start, end) {
  const boxes = [];
  for (let offset = start; offset + 8 <= end && boxes.length < 4096;) {
    const header = await readBytes(file, 8, offset);
    if (!header) break;
    let size = header.readUInt32BE(0);
    let headerSize = 8;
    if (size === 1) {
      const extended = await readBytes(file, 8, offset + 8);
      if (!extended) break;
      size = Number(extended.readBigUInt64BE());
      headerSize = 16;
    }
    if (size === 0) size = end - offset;
    if (!Number.isSafeInteger(size) || size < headerSize || size > end - offset) break;
    boxes.push({ type: header.toString('ascii', 4), start: offset + headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

async function inspectVideo(source, size) {
  const file = await open(source, 'r');
  try {
    const movie = (await readBoxes(file, 0, size)).find(box => box.type === 'moov');
    if (!movie) return null;
    const children = await readBoxes(file, movie.start, movie.end);
    const movieHeader = children.find(box => box.type === 'mvhd');
    const timing = movieHeader && await readBytes(file, Math.min(32, movieHeader.end - movieHeader.start), movieHeader.start);
    let duration;
    if (timing?.length >= 20) {
      const long = timing[0] === 1;
      if (!long || timing.length >= 32) {
        const ticksPerSecond = timing.readUInt32BE(long ? 20 : 12);
        const ticks = long ? Number(timing.readBigUInt64BE(24)) : timing.readUInt32BE(16);
        if (ticksPerSecond && ticks !== zip32Limit && Number.isSafeInteger(ticks)) duration = ticks / ticksPerSecond;
      }
    }
    for (const track of children.filter(box => box.type === 'trak')) {
      const fields = await readBoxes(file, track.start, track.end);
      const media = fields.find(box => box.type === 'mdia');
      const trackHeader = fields.find(box => box.type === 'tkhd');
      if (!media || !trackHeader || trackHeader.end - trackHeader.start < 84) continue;
      const handler = (await readBoxes(file, media.start, media.end)).find(box => box.type === 'hdlr');
      if (!handler || handler.end - handler.start < 12) continue;
      const type = await readBytes(file, 4, handler.start + 8);
      if (type?.toString('ascii') !== 'vide') continue;
      const dimensions = await readBytes(file, 8, trackHeader.end - 8);
      if (!dimensions) continue;
      return { duration, width: dimensions.readUInt16BE(0), height: dimensions.readUInt16BE(4) };
    }
    return null;
  } finally {
    await file.close();
  }
}

function durationOf(...values) {
  return values.map(Number).find(value => Number.isFinite(value) && value >= 0.001 && value < 86400) ?? 5;
}

async function collectClips(project, episodes, options) {
  const completed = new Map((project.nodes ?? [])
    .filter(node => node.type === 'video' && node.status === 'done' && node.asset?.url)
    .map(node => [JSON.stringify([node.episodeId, node.sceneId]), node.asset]));
  const clips = [];
  let skippedCount = 0;
  let missingCount = 0;
  let time = 0;
  for (const episode of episodes) {
    for (const [index, scene] of episode.scenes.entries()) {
      const asset = completed.get(JSON.stringify([episode.id, scene.id]));
      if (!asset) {
        skippedCount++;
        continue;
      }
      const media = await readMedia(asset.url, options).catch(() => null);
      if (!media) {
        skippedCount++;
        missingCount++;
        continue;
      }
      const metadata = mediaExtensions.has(media.extension) ? await inspectVideo(media.source, media.size) : null;
      if (mediaExtensions.has(media.extension) && !metadata) {
        skippedCount++;
        missingCount++;
        continue;
      }
      const duration = Math.round(durationOf(metadata?.duration, asset.duration, scene.duration) * microseconds);
      const number = String(clips.length + 1).padStart(4, '0');
      clips.push({
        ...media,
        name: number + '-' + safeTitle(scene.title, '分镜', 28) + media.extension,
        episodeId: episode.id, episodeTitle: episode.title, sceneId: scene.id,
        sceneTitle: scene.title, description: scene.description, sceneIndex: index + 1,
        id: draftId(), duration, start: time, width: metadata?.width, height: metadata?.height,
        demo: asset.demo === true,
      });
      time += duration;
    }
  }
  return { clips, skippedCount, missingCount, duration: time };
}

function csvColumn(value) {
  const text = String(value ?? '');
  const safe = /^\s*[=+\-@]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function portableEntries(name, scope, clips, duration) {
  const rows = clips.map(clip => ({
    episodeId: clip.episodeId, episode: clip.episodeTitle, sceneId: clip.sceneId,
    scene: clip.sceneTitle, sceneIndex: clip.sceneIndex, description: clip.description,
    file: 'clips/' + clip.name, startSeconds: clip.start / microseconds,
    durationSeconds: clip.duration / microseconds, demo: clip.demo,
  }));
  const manifest = { title: name, scope, durationSeconds: duration / microseconds, clips: rows };
  const csv = [
    '集名,镜号,分镜,素材,时间线起点（秒）,时长（秒）,说明',
    ...rows.map(row => [row.episode, row.sceneIndex, row.scene, row.file, row.startSeconds, row.durationSeconds, row.description].map(csvColumn).join(',')),
  ].join('\r\n');
  return [
    { name: 'README.txt', data: Buffer.from(
      '解压后，在剪映专业版导入 clips 文件夹里的视频。按文件名前四位序号将视频拖入主轨，即可恢复分镜顺序。\r\n'
      + 'timeline.csv 记录每个镜头的位置和时长，manifest.json 提供同样的结构化信息。\r\n',
    ) },
    { name: 'timeline.csv', data: Buffer.from('\ufeff' + csv + '\r\n') },
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') },
    ...clips.map(clip => ({ name: 'clips/' + clip.name, source: clip.source, size: clip.size })),
  ];
}

function zip64Extra(values) {
  const buffer = Buffer.alloc(4 + values.length * 8);
  buffer.writeUInt16LE(1, 0);
  buffer.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => buffer.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  return buffer;
}

// Stored ZIP entries avoid recompressing video. Data descriptors allow checksums
// to be calculated during streaming, and ZIP64 handles long series exports.
async function writeArchive(path, entries) {
  const staging = path + '.partial';
  const output = await open(staging, 'wx');
  let position = 0;
  async function append(bytes) {
    for (let offset = 0; offset < bytes.length;) {
      const { bytesWritten } = await output.write(bytes, offset, bytes.length - offset, position);
      if (!bytesWritten) throw new Error('素材包写入不完整');
      offset += bytesWritten;
      position += bytesWritten;
    }
  }
  const central = [];
  try {
    for (const entry of entries) {
      const size = entry.data?.length ?? entry.size;
      const offset = position;
      const largeFile = size >= zip32Limit;
      const largeOffset = offset >= zip32Limit;
      const version = largeFile || largeOffset ? 45 : 20;
      const name = Buffer.from(entry.name);
      const localExtra = largeFile ? zip64Extra([0, 0]) : Buffer.alloc(0);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50);
      local.writeUInt16LE(version, 4);
      local.writeUInt16LE(0x0808, 6); // UTF-8 names and data descriptors
      local.writeUInt16LE(0x0021, 12); // 1980-01-01
      if (largeFile) {
        local.writeUInt32LE(zip32Limit, 18);
        local.writeUInt32LE(zip32Limit, 22);
      }
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(localExtra.length, 28);
      await append(Buffer.concat([local, name, localExtra]));
      let crc = 0;
      let written = 0;
      const chunks = entry.data ? [entry.data] : createReadStream(entry.source);
      for await (const chunk of chunks) {
        crc = crc32(chunk, crc);
        written += chunk.length;
        await append(chunk);
      }
      if (written !== size) throw new Error('打包期间素材发生变化，请重新导出');
      const descriptor = Buffer.alloc(largeFile ? 24 : 16);
      descriptor.writeUInt32LE(0x08074b50);
      descriptor.writeUInt32LE(crc, 4);
      if (largeFile) {
        descriptor.writeBigUInt64LE(BigInt(size), 8);
        descriptor.writeBigUInt64LE(BigInt(size), 16);
      } else {
        descriptor.writeUInt32LE(size, 8);
        descriptor.writeUInt32LE(size, 12);
      }
      await append(descriptor);

      const extended = [];
      if (largeFile) extended.push(size, size);
      if (largeOffset) extended.push(offset);
      const extra = extended.length ? zip64Extra(extended) : Buffer.alloc(0);
      const directory = Buffer.alloc(46);
      directory.writeUInt32LE(0x02014b50);
      directory.writeUInt16LE(version, 4);
      directory.writeUInt16LE(version, 6);
      directory.writeUInt16LE(0x0808, 8);
      directory.writeUInt16LE(0x0021, 14);
      directory.writeUInt32LE(crc, 16);
      directory.writeUInt32LE(largeFile ? zip32Limit : size, 20);
      directory.writeUInt32LE(largeFile ? zip32Limit : size, 24);
      directory.writeUInt16LE(name.length, 28);
      directory.writeUInt16LE(extra.length, 30);
      directory.writeUInt32LE(largeOffset ? zip32Limit : offset, 42);
      central.push(Buffer.concat([directory, name, extra]));
    }
    const centralStart = position;
    for (const entry of central) await append(entry);
    const centralSize = position - centralStart;
    const longArchive = centralStart >= zip32Limit || centralSize >= zip32Limit || central.length >= zip16Limit;
    if (longArchive) {
      const extendedStart = position;
      const extendedEnd = Buffer.alloc(56);
      extendedEnd.writeUInt32LE(0x06064b50);
      extendedEnd.writeBigUInt64LE(44n, 4);
      extendedEnd.writeUInt16LE(45, 12);
      extendedEnd.writeUInt16LE(45, 14);
      extendedEnd.writeBigUInt64LE(BigInt(central.length), 24);
      extendedEnd.writeBigUInt64LE(BigInt(central.length), 32);
      extendedEnd.writeBigUInt64LE(BigInt(centralSize), 40);
      extendedEnd.writeBigUInt64LE(BigInt(centralStart), 48);
      await append(extendedEnd);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50);
      locator.writeBigUInt64LE(BigInt(extendedStart), 8);
      locator.writeUInt32LE(1, 16);
      await append(locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(Math.min(central.length, zip16Limit), 8);
    end.writeUInt16LE(Math.min(central.length, zip16Limit), 10);
    end.writeUInt32LE(Math.min(centralSize, zip32Limit), 12);
    end.writeUInt32LE(Math.min(centralStart, zip32Limit), 16);
    await append(end);
    await output.close();
    await rename(staging, path);
  } catch (error) {
    await output.close().catch(() => {});
    await rm(staging, { force: true }).catch(() => {});
    throw error;
  }
}

const unitCrop = {
  upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0,
  lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1,
};

function buildDraft(project, id, name, location, clips, duration, now) {
  const ratio = Object.hasOwn(canvasSizes, project.aspect) ? project.aspect : '16:9';
  const [width, height] = canvasSizes[ratio];
  const platform = { app_id: 3704, app_source: 'lv', app_version: '5.9.0', os: process.platform === 'darwin' ? 'mac' : 'windows' };
  const materials = {
    audios: [], texts: [], canvases: [], effects: [], speeds: [], sound_channel_mappings: [],
    transitions: [], video_effects: [], videos: [],
  };
  const bin = [];
  const segments = [];
  for (const clip of clips) {
    const path = join(location, 'Resources', clip.name);
    const speedId = draftId();
    const canvasId = draftId();
    const soundId = draftId();
    const clipWidth = clip.width || width;
    const clipHeight = clip.height || height;
    materials.videos.push({
      id: clip.id, material_id: clip.id, local_material_id: clip.id, material_name: clip.name,
      type: 'video', path, duration: clip.duration, width: clipWidth, height: clipHeight,
      category_name: 'local', category_id: '', check_flag: 63487, crop: unitCrop,
      crop_ratio: 'free', crop_scale: 1, media_path: '',
    });
    materials.speeds.push({ id: speedId, type: 'speed', mode: 0, speed: 1, curve_speed: null });
    materials.canvases.push({ id: canvasId, type: 'canvas_color', color: '', blur: 0, image: '', image_id: '', source_platform: 0 });
    materials.sound_channel_mappings.push({ id: soundId, type: 'none', audio_channel_mapping: 0, is_config_open: false });
    segments.push({
      id: draftId(), material_id: clip.id, extra_material_refs: [speedId, canvasId, soundId],
      source_timerange: { start: 0, duration: clip.duration },
      target_timerange: { start: clip.start, duration: clip.duration },
      speed: 1, volume: 1, last_nonzero_volume: 1, visible: true, reverse: false,
      clip: { alpha: 1, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 }, flip: { horizontal: false, vertical: false } },
      uniform_scale: { on: true, value: 1 }, render_index: 0, track_render_index: 0,
      track_attribute: 0, enable_adjust: true, enable_lut: true, common_keyframes: [], keyframe_refs: [], render_timerange: null,
    });
    bin.push({
      id: clip.id, type: 0, metetype: 'video', file_Path: path, extra_info: clip.name,
      duration: clip.duration, width: clipWidth, height: clipHeight,
      create_time: Math.floor(now / microseconds), import_time: Math.floor(now / microseconds), import_time_ms: now,
      roughcut_time_range: { start: 0, duration: clip.duration }, sub_time_range: { start: -1, duration: -1 },
    });
  }
  const timeline = {
    id: draftId(), name, version: 360000, new_version: '110.0.0', source: 'default',
    duration, fps: 30, create_time: now, update_time: now, platform, last_modified_platform: platform,
    canvas_config: { width, height, ratio }, config: { maintrack_adsorb: true, video_mute: false },
    materials, tracks: [{ id: draftId(), type: 'video', name: '', attribute: 0, flag: 0, is_default_name: true, segments }],
    cover: null, color_space: 0, keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    keyframe_graph_list: [], relationships: [],
    render_index_track_mode_on: false, free_render_index_mode_on: false,
  };
  const metadata = {
    draft_id: id, draft_name: name, draft_fold_path: location, draft_root_path: resolve(location, '..'),
    draft_new_version: timeline.new_version, draft_type: '', draft_cover: '',
    draft_is_invisible: false, draft_is_from_deeplink: 'false', draft_is_cloud_temp_draft: false,
    draft_is_ai_shorts: false, draft_is_infinite_canvas_draft: false,
    draft_materials: [0, 1, 2, 3, 6, 7, 8].map(type => ({ type, value: type === 0 ? bin : [] })),
    draft_materials_copied_info: [], draft_segment_extra_info: [],
    draft_timeline_materials_size_: clips.reduce((sum, clip) => sum + clip.size, 0),
    tm_draft_create: now, tm_draft_modified: now, tm_draft_removed: 0, tm_duration: duration,
  };
  return { timeline, metadata };
}

function writeJson(path, value, flag = 'wx') {
  return writeFile(path, JSON.stringify(value) + '\n', { encoding: 'utf8', flag });
}

async function readIndex(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function registerDraft(root, id, metadata) {
  // Multiple exports in this process share the same editor index. Retain every
  // existing entry and verify the snapshot before replacing the index.
  const previous = directoryUpdates.get(root) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const path = join(root, 'root_meta_info.json');
    const original = await readIndex(path);
    let index;
    try {
      index = original === null ? { all_draft_store: [], draft_ids: 0, root_path: root } :
        JSON.parse(original.replace(/^\ufeff/, ''), (_key, value, context) => {
          // Some native account and entry identifiers are serialized as 64-bit integers.
          const largeInteger = typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context.source);
          return largeInteger ? JSON.rawJSON(context.source) : value;
        });
    } catch {
      throw new Error('剪映草稿索引无法解析');
    }
    if (!Array.isArray(index?.all_draft_store)) throw new Error('剪映草稿索引使用了其他格式');
    const { draft_materials, draft_materials_copied_info, draft_segment_extra_info, ...entry } = metadata;
    entry.draft_json_file = join(metadata.draft_fold_path, 'draft_content.json');
    entry.draft_timeline_materials_size = metadata.draft_timeline_materials_size_;
    entry.cloud_draft_cover = false;
    entry.cloud_draft_sync = false;
    entry.streaming_edit_draft_ready = true;
    index.all_draft_store.unshift(entry);
    if (Number.isSafeInteger(index.draft_ids)) index.draft_ids++;
    const temporary = join(root, '.short-drama-index-' + id + '.tmp');
    try {
      await writeJson(temporary, index);
      if (original !== null) await writeFile(join(metadata.draft_fold_path, 'root_meta_info.original.json'), original, { flag: 'wx' });
      if (await readIndex(path) !== original) throw new Error('剪映草稿索引正在更新，请退出剪映后重试');
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  });
  directoryUpdates.set(root, operation);
  try {
    await operation;
  } finally {
    if (directoryUpdates.get(root) === operation) directoryUpdates.delete(root);
  }
}

async function installDraft(project, root, id, name, clips, duration) {
  if (!isAbsolute(root)) throw new Error('草稿位置需要绝对路径');
  const draftRoot = await realpath(root);
  const folder = safeTitle(name, '短剧', 42) + '-' + id.slice(0, 8);
  const location = join(draftRoot, folder);
  const staging = await mkdtemp(join(draftRoot, '.short-drama-'));
  const now = Date.now() * 1000;
  const { timeline, metadata } = buildDraft(project, id, name, location, clips, duration, now);
  try {
    const resources = join(staging, 'Resources');
    const timelines = join(staging, 'Timelines');
    const mainTimeline = join(timelines, timeline.id);
    await mkdir(resources);
    await mkdir(mainTimeline, { recursive: true });
    for (const clip of clips) await copyFile(clip.source, join(resources, clip.name));
    await Promise.all([
      writeJson(join(staging, 'draft_info.json'), timeline),
      writeJson(join(staging, 'draft_content.json'), timeline),
      writeJson(join(staging, 'template-2.tmp'), timeline),
      writeJson(join(staging, 'draft_meta_info.json'), metadata),
      writeJson(join(staging, 'draft_virtual_store.json'), {
        draft_virtual_store: [{ type: 0, value: [] }, { type: 1, value: clips.map(clip => ({ child_id: clip.id, parent_id: '' })) }],
      }),
      writeJson(join(timelines, 'project.json'), {
        id: draftId(), main_timeline_id: timeline.id, version: 0,
        timelines: [{ id: timeline.id, name: '主时间线', create_time: now, is_marked_delete: false }],
      }),
      writeJson(join(mainTimeline, 'draft_info.json'), timeline),
      writeJson(join(mainTimeline, 'draft_content.json'), timeline),
    ]);
    await rename(staging, location);
  } catch (error) {
    // Staging is the unique child created by mkdtemp in the configured root.
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  try {
    await registerDraft(draftRoot, id, metadata);
    return { path: location, indexRegistered: true };
  } catch (error) {
    return { path: location, indexRegistered: false, warning: '草稿文件已生成，剪映索引登记失败。' + error.message };
  }
}

export async function exportDraft(options) {
  const { project, episodeId, draftRoot, exportRoot } = options;
  const scope = episodeId == null ? 'series' : 'episode';
  const episodes = scope === 'series' ? project.episodes : project.episodes.filter(episode => episode.id === episodeId);
  if (!episodes.length) throw httpError('找不到要导出的剧集', 404);
  const { clips, skippedCount, missingCount, duration } = await collectClips(project, episodes, options);
  if (!clips.length) throw httpError('没有可导出的本地分镜视频，请先生成视频', 409);
  const name = project.title + ' · ' + (scope === 'series' ? '全剧' : episodes[0].title);
  const id = draftId();
  const zipName = 'short-drama-' + id.toLowerCase() + '.zip';
  await mkdir(exportRoot, { recursive: true });
  await writeArchive(join(exportRoot, zipName), portableEntries(name, scope, clips, duration));
  const warnings = [];
  if (skippedCount) warnings.push('已跳过 ' + skippedCount + ' 个未完成或不可读取的分镜。');
  if (missingCount) warnings.push(missingCount + ' 个已完成分镜的本地视频不可读取。');
  let installed = { path: null, indexRegistered: false };
  if (draftRoot) {
    try {
      installed = await installDraft(project, draftRoot, id, name, clips, duration);
      if (installed.warning) warnings.push(installed.warning);
    } catch (error) {
      warnings.push('无法写入剪映草稿目录，仍可下载分镜素材包。' + error.message);
    }
  }
  return {
    name, path: installed.path, scope, clipCount: clips.length, skippedCount, duration: duration / microseconds,
    downloadPath: '/exports/' + zipName, draftCreated: installed.path !== null,
    indexRegistered: installed.indexRegistered, warnings,
  };
}

function launch(executable, args) {
  return new Promise((resolveLaunch, reject) => {
    const process = spawn(executable, args, { detached: true, stdio: 'ignore', shell: false });
    process.once('error', reject);
    process.once('spawn', () => {
      process.unref();
      resolveLaunch();
    });
  });
}

// Callers resolve paths from server-side settings or from a successful export.
export async function openDraftFolder(location) {
  const folder = await realpath(location);
  if (!(await stat(folder)).isDirectory()) throw new Error('草稿目录不存在');
  if (process.platform === 'win32') return launch(join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [folder]);
  if (process.platform === 'darwin') return launch('/usr/bin/open', [folder]);
  return launch('xdg-open', [folder]);
}

export async function findJianyingDraftRoot() {
  const localAppData = process.env.LOCALAPPDATA;
  const windows = process.platform === 'win32' && localAppData ? [join(localAppData, 'JianyingPro')] : [];
  const mac = process.platform === 'darwin' ? [
    join(homedir(), 'Movies', 'JianyingPro'),
    join(homedir(), 'Library', 'Containers', 'com.lemon.lvpro', 'Data', 'Movies', 'JianyingPro'),
  ] : [];
  for (const directory of [...windows, ...mac]) {
    const candidate = join(directory, 'User Data', 'Projects', 'com.lveditor.draft');
    if ((await stat(candidate).catch(() => null))?.isDirectory()) return candidate;
  }
  return null;
}

export async function openJianying(executable) {
  if (!executable && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = join(process.env.LOCALAPPDATA, 'JianyingPro', 'Apps', 'JianyingPro.exe');
    if ((await stat(candidate).catch(() => null))?.isFile()) executable = candidate;
  }
  if (!executable && process.platform === 'darwin') {
    for (const candidate of ['/Applications/剪映专业版.app', '/Applications/JianyingPro.app']) {
      if ((await stat(candidate).catch(() => null))?.isDirectory()) {
        executable = candidate;
        break;
      }
    }
  }
  if (!executable || !isAbsolute(executable)) throw new Error('请配置剪映程序的绝对路径');
  const path = await realpath(executable);
  if (process.platform === 'darwin' && extname(path) === '.app') return launch('/usr/bin/open', ['-a', path]);
  if (!(await stat(path)).isFile()) throw new Error('找不到剪映应用程序');
  if (process.platform === 'win32' && extname(path).toLowerCase() !== '.exe') throw new Error('剪映程序应为 .exe 文件');
  return launch(path, []);
}
