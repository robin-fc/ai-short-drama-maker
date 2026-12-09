import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { exportDraft } from '../server/jianying.mjs';

function box(type, content) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(content.length + header.length);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, content]);
}

function videoMetadata(seconds) {
  const movie = Buffer.alloc(32);
  movie.writeUInt32BE(1000, 12);
  movie.writeUInt32BE(seconds * 1000, 16);
  const track = Buffer.alloc(84);
  track.writeUInt16BE(1280, 76);
  track.writeUInt16BE(720, 80);
  const handler = Buffer.alloc(12);
  handler.write('vide', 8, 'ascii');
  return box('moov', Buffer.concat([
    box('mvhd', movie),
    box('trak', Buffer.concat([box('tkhd', track), box('mdia', box('hdlr', handler))])),
  ]));
}

function archiveFiles(bytes) {
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  const result = new Map();
  for (let index = 0, position = bytes.readUInt32LE(end + 16); index < count; index++) {
    assert.equal(bytes.readUInt32LE(position), 0x02014b50);
    const size = bytes.readUInt32LE(position + 24);
    const nameLength = bytes.readUInt16LE(position + 28);
    const extraLength = bytes.readUInt16LE(position + 30);
    const commentLength = bytes.readUInt16LE(position + 32);
    const offset = bytes.readUInt32LE(position + 42);
    const name = bytes.toString('utf8', position + 46, position + 46 + nameLength);
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const contents = bytes.subarray(start, start + size);
    assert.equal(crc32(contents), bytes.readUInt32LE(position + 16));
    result.set(name, contents);
    position += 46 + nameLength + extraLength + commentLength;
  }
  return result;
}

test('按集和整剧归档镜头，向剪映索引添加草稿并保留既有条目', async t => {
  const root = await mkdtemp(join(tmpdir(), 'short-drama-jianying-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const draftRoot = join(root, 'drafts');
  const exportRoot = join(root, 'exports');
  const mediaRoot = join(root, 'media');
  await mkdir(mediaRoot);
  await mkdir(draftRoot);
  const alpha = videoMetadata(3);
  const beta = videoMetadata(7);
  await writeFile(join(mediaRoot, 'first.mp4'), alpha);
  await writeFile(join(mediaRoot, 'second.mp4'), beta);
  const oldEntry = { draft_id: 'OLD', draft_name: '原有草稿' };
  const originalIndex = {
    keep: true, draft_ids: 8, id64: JSON.rawJSON('9223372036854775807'), all_draft_store: [oldEntry],
  };
  await writeFile(join(draftRoot, 'root_meta_info.json'), JSON.stringify(originalIndex));
  const project = {
    title: '测试：短剧', aspect: '9:16',
    episodes: [
      { id: 'e1', title: '第一集', scenes: [{ id: 's1', title: '开场' }, { id: 's2', title: '未完成的分镜' }] },
      { id: 'e2', title: '第二集', scenes: [{ id: 's3', title: '结尾' }] },
    ],
    nodes: [
      { episodeId: 'e2', sceneId: 's3', type: 'video', status: 'done', asset: { url: '/media/second.mp4', duration: 4 } },
      { episodeId: 'e1', sceneId: 's1', type: 'video', status: 'done', asset: { url: '/media/first.mp4', duration: 4 } },
      { episodeId: 'e1', sceneId: 's2', type: 'video', status: 'stale', asset: { url: '/media/first.mp4', duration: 4 } },
    ],
  };
  const options = { project, draftRoot, exportRoot, mediaRoot };
  const [series, episode] = await Promise.all([exportDraft(options), exportDraft({ ...options, episodeId: 'e2' })]);
  assert.equal(series.clipCount, 2);
  assert.equal(series.skippedCount, 1);
  assert.equal(series.indexRegistered, true);
  assert.equal(episode.clipCount, 1);
  assert.equal(episode.indexRegistered, true);
  const archive = archiveFiles(await readFile(join(exportRoot, series.downloadPath.split('/').at(-1))));
  const manifest = JSON.parse(archive.get('manifest.json'));
  assert.deepEqual(manifest.clips.map(clip => clip.scene), ['开场', '结尾']);
  assert.deepEqual(manifest.clips.map(clip => [clip.startSeconds, clip.durationSeconds]), [[0, 3], [3, 7]]);
  assert.deepEqual(archive.get(manifest.clips[0].file), alpha);
  assert.deepEqual(archive.get(manifest.clips[1].file), beta);
  const timeline = JSON.parse(await readFile(join(series.path, 'draft_info.json')));
  assert.deepEqual(timeline.canvas_config, { width: 1080, height: 1920, ratio: '9:16' });
  assert.deepEqual(timeline.tracks[0].segments.map(segment => segment.target_timerange), [
    { start: 0, duration: 3_000_000 },
    { start: 3_000_000, duration: 7_000_000 },
  ]);
  for (const video of timeline.materials.videos) {
    assert.equal(video.width, 1280);
    assert.equal(video.height, 720);
    assert.ok((await readFile(video.path)).length > 0);
  }
  const indexText = await readFile(join(draftRoot, 'root_meta_info.json'), 'utf8');
  assert.match(indexText, /"id64":9223372036854775807/);
  const index = JSON.parse(indexText);
  assert.equal(index.keep, true);
  assert.equal(index.draft_ids, 10);
  assert.equal(index.all_draft_store.length, 3);
  assert.deepEqual(index.all_draft_store.at(-1), oldEntry);
});

test('剪映索引无法读取时保留原始索引和便携素材包', async t => {
  const root = await mkdtemp(join(tmpdir(), 'short-drama-jianying-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const draftRoot = join(root, 'drafts');
  const exportRoot = join(root, 'exports');
  const mediaRoot = join(root, 'media');
  await mkdir(draftRoot);
  await mkdir(mediaRoot);
  const index = join(draftRoot, 'root_meta_info.json');
  await writeFile(index, 'opaque editor index');
  await writeFile(join(mediaRoot, 'shot.mp4'), videoMetadata(5));
  const project = {
    title: '短剧',
    episodes: [{ id: 'ep', title: '第一集', scenes: [{ id: 'shot', title: '镜头' }] }],
    nodes: [{ type: 'video', episodeId: 'ep', sceneId: 'shot', status: 'done', asset: { url: '/media/shot.mp4' } }],
  };
  const result = await exportDraft({ project, draftRoot, exportRoot, mediaRoot });
  assert.equal(result.indexRegistered, false);
  assert.equal(await readFile(index, 'utf8'), 'opaque editor index');
  const archive = archiveFiles(await readFile(join(exportRoot, result.downloadPath.split('/').at(-1))));
  assert.ok(archive.has('timeline.csv'));
});
