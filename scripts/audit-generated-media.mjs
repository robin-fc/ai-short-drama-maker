import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const folder = path.resolve(process.argv[2] || '');
if (!folder.includes(`${path.sep}.data${path.sep}evaluations${path.sep}`)) throw new Error('仅验收 .data/evaluations 中的独立生成目录');
const data = JSON.parse(await readFile(path.join(folder, 'projects.json'), 'utf8'));
const project = data.projects.find(project => project.mode !== 'demo');
if (!project || project.job.status !== 'done') throw new Error('端到端工作流尚未完成');

function boxes(buffer, start = 0, end = buffer.length) {
  const result = [];
  for (let offset = start; offset + 8 <= end;) {
    let length = buffer.readUInt32BE(offset), header = 8;
    if (length === 1) { if (offset + 16 > end) break; length = Number(buffer.readBigUInt64BE(offset + 8)); header = 16; }
    if (length === 0) length = end - offset;
    if (!Number.isSafeInteger(length) || length < header || offset + length > end) break;
    result.push({ type: buffer.toString('ascii', offset + 4, offset + 8), data: offset + header, end: offset + length });
    offset += length;
  }
  return result;
}

function movie(buffer) {
  const root = boxes(buffer);
  if (!root.some(box => box.type === 'ftyp') || !root.some(box => box.type === 'mdat')) throw new Error('视频缺少 MP4 ftyp 或媒体数据');
  const moov = root.find(box => box.type === 'moov');
  if (!moov) throw new Error('视频缺少 moov');
  const mvhd = boxes(buffer, moov.data, moov.end).find(box => box.type === 'mvhd');
  if (!mvhd) throw new Error('视频缺少时长信息');
  const version = buffer[mvhd.data];
  const scale = buffer.readUInt32BE(mvhd.data + (version === 1 ? 20 : 12));
  const ticks = version === 1 ? Number(buffer.readBigUInt64BE(mvhd.data + 24)) : buffer.readUInt32BE(mvhd.data + 16);
  const duration = ticks / scale;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('视频时长无效');
  return { format: 'mp4', duration };
}

function picture(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { format: 'png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    for (let offset = 2; offset + 9 < buffer.length;) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1], length = buffer.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) return { format: 'jpeg', height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      if (length < 2) break;
      offset += length + 2;
    }
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { format: 'webp' };
  throw new Error('图片没有可识别的 PNG/JPEG/WebP 头');
}

const files = [];
for (const node of project.nodes.filter(node => ['asset', 'image', 'video'].includes(node.type))) {
  if (node.status !== 'done' || !node.asset?.url?.startsWith('/media/')) throw new Error(`媒体节点未实际落盘：${node.title}`);
  const filename = path.basename(node.asset.url);
  const buffer = await readFile(path.join(folder, 'media', filename));
  if (buffer.length < 24) throw new Error(`媒体文件为空或过小：${node.title}`);
  files.push({ nodeId: node.id, title: node.title, type: node.type, filename, bytes: buffer.length,
    ...(node.type === 'video' ? movie(buffer) : picture(buffer)) });
}
const report = { title: project.title, projectId: project.id, status: 'passed',
  counts: Object.fromEntries(['asset', 'image', 'video'].map(type => [type, files.filter(file => file.type === type).length])), files };
await writeFile(path.join(folder, 'media-audit.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, counts: report.counts, report: path.join(folder, 'media-audit.json') }));
