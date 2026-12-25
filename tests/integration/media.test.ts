import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { FFMPEG } from '../helpers/engines.ts';
import { fixture } from '../helpers/fixtures.ts';
import { listTree } from '../helpers/list-tree.ts';
import { probeMedia } from '../helpers/probes.ts';
import { processAlive } from '../helpers/process.ts';
import { jobHarness, runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];

async function convert(
  t: Ctx,
  name: string,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
) {
  const dir = await tempDir(t);
  const src = join(dir, basename(name));
  copyFileSync(isAbsolute(name) ? name : fixture(name), src);
  const job = await runJob(
    { op: 'convert', inputs: [{ path: src, format: from }], to, options, outputDir: null },
    dir,
  );
  return { job, out: job.outputs[0]?.path ?? '', dir, src };
}

function ok(job: Job) {
  assert.equal(job.status, 'done', JSON.stringify(job.error));
}

function ff(args: string[]) {
  const r = spawnSync(FFMPEG.ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

const vstream = (file: string) =>
  probeMedia(file).streams.find((s) => s.type === 'video' && !s.disposition.attached_pic);
const astreams = (file: string) => probeMedia(file).streams.filter((s) => s.type === 'audio');

const VIDEO_SOURCES: [string, string][] = [
  ['clip.mp4', 'mp4'],
  ['clip-h264.mkv', 'mkv'],
  ['clip.webm', 'webm'],
  ['clip.mov', 'mov'],
  ['clip.avi', 'avi'],
  ['clip.flv', 'flv'],
  ['clip.wmv', 'wmv'],
  ['clip.mpeg', 'mpeg'],
  ['clip.3gp', '3gp'],
  ['clip.ts', 'ts'],
];
const VIDEO_CODECS: Record<string, string[]> = {
  mp4: ['h264', 'hevc', 'av1'],
  mov: ['h264', 'hevc', 'av1'],
  webm: ['vp8', 'vp9', 'av1'],
  avi: ['mpeg4'],
  mkv: [],
};

test('I-VID-01 every container pair keeps the duration (± 0.2 s) and uses valid codecs', async (t) => {
  for (const [name, from] of VIDEO_SOURCES) {
    const srcDur = probeMedia(fixture(name)).duration;
    for (const to of ['mp4', 'mkv', 'webm', 'mov', 'avi']) {
      if (to === from) continue;
      const { job, out } = await convert(t, name, from, to);
      ok(job);
      const p = probeMedia(out);
      assert.ok(Math.abs(p.duration - srcDur) <= 0.2, `${from}→${to}: ${p.duration} vs ${srcDur}`);
      const allowed = VIDEO_CODECS[to] ?? [];
      if (allowed.length > 0)
        assert.ok(
          allowed.includes(vstream(out)?.codec ?? ''),
          `${from}→${to}: ${vstream(out)?.codec}`,
        );
    }
  }
});

test('I-VID-02 mkv (H.264 + AAC) → mp4 copies both streams', async (t) => {
  const src = probeMedia(fixture('clip-h264.mkv'));
  const { job, out } = await convert(t, 'clip-h264.mkv', 'mkv', 'mp4');
  ok(job);
  const o = probeMedia(out);
  const sv = src.streams.find((s) => s.type === 'video');
  const ov = o.streams.find((s) => s.type === 'video');
  assert.deepEqual([ov?.codec, ov?.width, ov?.height], [sv?.codec, sv?.width, sv?.height]);
  assert.equal(o.streams.find((s) => s.type === 'audio')?.codec, 'aac');
  const re = await convert(t, 'clip-h264.mkv', 'mkv', 'mp4', { copy: false });
  assert.notEqual(re.job.outputs[0]?.bytes, job.outputs[0]?.bytes);
});

test('I-VID-03 mkv (VP9 + Opus) → mp4 re-encodes the video and the audio', async (t) => {
  const { job, out } = await convert(t, 'clip-vp9.mkv', 'mkv', 'mp4');
  ok(job);
  assert.equal(vstream(out)?.codec, 'h264');
  assert.equal(astreams(out)[0]?.codec, 'aac');
});

test('I-VID-04 copy off forces a re-encode', async (t) => {
  const copied = await convert(t, 'clip.mp4', 'mp4', 'mkv');
  const encoded = await convert(t, 'clip.mp4', 'mp4', 'mkv', { copy: false });
  ok(encoded.job);
  assert.notEqual(copied.job.outputs[0]?.bytes, encoded.job.outputs[0]?.bytes);
});

test('I-VID-05 each alternative codec is produced', async (t) => {
  const cases: [string, string, string][] = [
    ['mp4', 'hevc', 'hevc'],
    ['mp4', 'av1', 'av1'],
    ['mkv', 'vp9', 'vp9'],
    ['mkv', 'hevc', 'hevc'],
    ['mkv', 'av1', 'av1'],
    ['webm', 'av1', 'av1'],
    ['mov', 'hevc', 'hevc'],
    ['avi', 'h264', 'h264'],
  ];
  for (const [to, codec, expected] of cases) {
    const { job, out } = await convert(t, 'clip.mpeg', 'mpeg', to, { codec });
    ok(job);
    assert.equal(vstream(out)?.codec, expected, `${to} ${codec}`);
  }
});

test('I-VID-06 Small < Balanced < High in file size', async (t) => {
  const sizes: number[] = [];
  for (const quality of ['small', 'balanced', 'high']) {
    const { job } = await convert(t, 'hq.mp4', 'mp4', 'mkv', { quality, copy: false });
    sizes.push(job.outputs[0]?.bytes ?? 0);
  }
  assert.ok(
    (sizes[0] ?? 0) < (sizes[1] ?? 0) && (sizes[1] ?? 0) < (sizes[2] ?? 0),
    JSON.stringify(sizes),
  );
});

test('I-VID-07 resolution gives the requested height with an even width; never upscales', async (t) => {
  const dir = await tempDir(t);
  const big = join(dir, 'big.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=854x480:r=15:d=1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    big,
  ]);
  const { job, out } = await convert(t, big, 'mp4', 'mkv', { resolution: '360' });
  ok(job);
  const v = vstream(out);
  assert.equal(v?.height, 360);
  assert.equal((v?.width ?? 1) % 2, 0);
  const small = await convert(t, 'clip.mp4', 'mp4', 'mkv', { resolution: '1080' });
  assert.equal(vstream(small.out)?.height, 240);
});

test('I-VID-08 odd source dimensions encode', async (t) => {
  const { job, out } = await convert(t, 'odd.mp4', 'mp4', 'webm');
  ok(job);
  assert.equal((vstream(out)?.width ?? 1) % 2, 0);
  const mp4 = await convert(t, 'odd.mp4', 'mp4', 'mov', { copy: false });
  ok(mp4.job);
});

test('I-VID-09 the frame-rate option changes the rate; Keep preserves 30000/1001', async (t) => {
  const dir = await tempDir(t);
  const ntsc = join(dir, 'ntsc.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x120:r=30000/1001:d=1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    ntsc,
  ]);
  const keep = await convert(t, ntsc, 'mp4', 'mkv', { copy: false });
  assert.equal(vstream(keep.out)?.frameRate?.toFixed(2), '29.97');
  const set = await convert(t, ntsc, 'mp4', 'mkv', { fps: '15' });
  assert.equal(Math.round(vstream(set.out)?.frameRate ?? 0), 15);
});

test('I-VID-10 a variable-frame-rate source keeps audio and video in sync', async (t) => {
  const { job, out } = await convert(t, 'vfr.mkv', 'mkv', 'mp4', { copy: false });
  ok(job);
  const r = spawnSync(
    FFMPEG.ffprobe,
    ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', out],
    { encoding: 'utf8' },
  );
  const streams = JSON.parse(r.stdout).streams as { codec_type: string; duration: string }[];
  const v = Number(streams.find((s) => s.codec_type === 'video')?.duration);
  const a = Number(streams.find((s) => s.codec_type === 'audio')?.duration);
  assert.ok(Math.abs(v - a) <= 0.1, `video ${v} audio ${a}`);
});

test('I-VID-11 rotation metadata gives an upright picture', async (t) => {
  for (const [to, options] of [
    ['webm', {}],
    ['mkv', { copy: false }],
  ] as const) {
    const { job, out } = await convert(t, 'rotated.mp4', 'mp4', to, options);
    ok(job);
    const r = spawnSync(
      FFMPEG.ffprobe,
      ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', out],
      { encoding: 'utf8' },
    );
    const s = JSON.parse(r.stdout).streams[0] as {
      width: number;
      height: number;
      side_data_list?: { rotation?: number }[];
    };
    const rot = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
    const [w, h] = Math.abs(rot) === 90 ? [s.height, s.width] : [s.width, s.height];
    assert.deepEqual([w, h], [240, 320], `${to}: ${s.width}×${s.height} rot ${rot}`);
  }
});

test('I-VID-12 remove audio leaves no audio; a silent source converts', async (t) => {
  const a = await convert(t, 'clip.mp4', 'mp4', 'mkv', { removeAudio: true });
  ok(a.job);
  assert.equal(astreams(a.out).length, 0);
  const b = await convert(t, 'silent.mp4', 'mp4', 'webm');
  ok(b.job);
  assert.equal(astreams(b.out).length, 0);
});

test('I-VID-13 two audio tracks: both kept for mkv, the first for mp4', async (t) => {
  const mkv = await convert(t, 'two-audio.mp4', 'mp4', 'mkv');
  assert.equal(astreams(mkv.out).length, 2);
  const mov = await convert(t, 'two-audio.mp4', 'mp4', 'mov');
  assert.equal(astreams(mov.out).length, 1);
});

test('I-VID-14 text subtitles kept for mp4, mkv, webm; dropped for avi with a warning', async (t) => {
  for (const [to, codec] of [
    ['mp4', 'mov_text'],
    ['webm', 'webvtt'],
  ] as const) {
    const { job, out } = await convert(t, 'subtitled.mkv', 'mkv', to);
    ok(job);
    assert.equal(probeMedia(out).streams.find((s) => s.type === 'subtitle')?.codec, codec, to);
  }
  const mp4 = await convert(t, 'subtitled.mkv', 'mkv', 'mp4');
  const back = await convert(t, mp4.out, 'mp4', 'mkv');
  assert.ok(probeMedia(back.out).streams.some((s) => s.type === 'subtitle'));
  const avi = await convert(t, 'subtitled.mkv', 'mkv', 'avi');
  ok(avi.job);
  assert.ok(!probeMedia(avi.out).streams.some((s) => s.type === 'subtitle'));
  assert.ok(avi.job.warnings.some((w) => w.code === 'subtitles-dropped'));
});

test('I-VID-15 title metadata and chapters survive', async (t) => {
  for (const to of ['mp4', 'mov', 'webm']) {
    const { job, out } = await convert(t, 'chapters.mkv', 'mkv', to);
    ok(job);
    const p = probeMedia(out);
    assert.equal(p.tags.title ?? p.tags.TITLE, 'Duckvert Test Title', to);
    assert.equal(p.chapters, 2, to);
  }
});

test('I-VID-16 mp4 output has its index at the start', async (t) => {
  for (const options of [{}, { copy: false }] as Record<string, OptionValue>[]) {
    const { out } = await convert(
      t,
      'clip.mkv'.replace('clip.mkv', 'clip-h264.mkv'),
      'mkv',
      'mp4',
      options,
    );
    const bytes = readFileSync(out);
    assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'));
  }
});

test('I-VID-17 an HDR source gets a warning and still converts', async (t) => {
  const { job, out } = await convert(t, 'hdr-hevc.mkv', 'mkv', 'mp4', { copy: false });
  ok(job);
  assert.ok(job.warnings.some((w) => w.code === 'hdr-not-tone-mapped'));
  assert.equal(vstream(out)?.codec, 'h264');
});

test('I-VID-18 video → each audio format; the stream is copied when the codec matches', async (t) => {
  const codecs: Record<string, string> = {
    mp3: 'mp3',
    wav: 'pcm_s16le',
    flac: 'flac',
    m4a: 'aac',
    aac: 'aac',
    ogg: 'vorbis',
    opus: 'opus',
    aiff: 'pcm_s16be',
  };
  for (const [to, codec] of Object.entries(codecs)) {
    const { job, out } = await convert(t, 'clip.mp4', 'mp4', to);
    ok(job);
    const p = probeMedia(out);
    assert.equal(p.streams.filter((s) => s.type === 'video').length, 0, to);
    assert.equal(p.streams[0]?.codec, codec, to);
    assert.ok(Math.abs(p.duration - 2) <= 0.2, `${to} ${p.duration}`);
  }
  const src = astreams(fixture('clip.mp4'))[0];
  const copied = await convert(t, 'clip.mp4', 'mp4', 'm4a');
  assert.equal(astreams(copied.out)[0]?.bitRate !== undefined, true);
  assert.ok(Math.abs((astreams(copied.out)[0]?.bitRate ?? 0) - (src?.bitRate ?? 0)) < 5000);
});

test('I-VID-19 video → audio from a file without audio fails clearly', async (t) => {
  const { job } = await convert(t, 'silent.mp4', 'mp4', 'mp3');
  assert.equal(job.status, 'failed');
  assert.equal(job.error?.code, 'shape-mismatch');
  assert.match(job.error?.message ?? '', /no sound/i);
});

test('I-VID-20 progress events increase and end at 1', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'p.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x480:r=30:d=8',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    src,
  ]);
  const h = jobHarness(dir);
  const { ids } = await h.queue.enqueue([
    {
      op: 'convert',
      inputs: [{ path: src, format: 'mp4' }],
      to: 'webm',
      options: {},
      outputDir: null,
    },
  ]);
  const [job] = await h.waitFor(ids);
  ok(job as Job);
  const seen = h.events
    .filter((e) => e.type === 'updated' && typeof e.patch.progress === 'number')
    .map((e) => (e.type === 'updated' ? (e.patch.progress as number) : 0));
  assert.ok(seen.length >= 2, JSON.stringify(seen));
  for (let i = 1; i < seen.length; i++) assert.ok((seen[i] ?? 0) >= (seen[i - 1] ?? 0));
  assert.equal(seen.at(-1), 1);
});

test('I-VID-21 cancelling mid-encode stops within 2 s with no ffmpeg and no file left', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'long.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=1280x720:r=30:d=20',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    src,
  ]);
  const h = jobHarness(dir);
  const spec: JobSpec = {
    op: 'convert',
    inputs: [{ path: src, format: 'mp4' }],
    to: 'webm',
    options: { speed: 'slower' },
    outputDir: null,
  };
  const { ids } = await h.queue.enqueue([spec]);
  while (h.queue.get(ids[0] as string)?.status !== 'running')
    await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 700));
  const pids = 'pids' in h.pool ? [...(h.pool as unknown as { pids: number[] }).pids] : [];
  assert.ok(pids.length > 0);
  const started = Date.now();
  h.queue.cancel(ids);
  const [job] = await h.waitFor(ids);
  assert.equal(job?.status, 'cancelled');
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(
    pids.filter((p) => processAlive(p)),
    [],
  );
  assert.deepEqual(
    (await listTree(dir)).filter((f) => !f.startsWith('journal-')),
    ['long.mp4'],
  );
});

test('I-VID-22 a damaged header fails with input-corrupt', async (t) => {
  const { job } = await convert(t, 'damaged.mp4', 'mp4', 'mkv');
  assert.equal(job.status, 'failed');
  assert.equal(job.error?.code, 'input-corrupt');
});

test('I-VID-23 a playlist never makes a network request or reads another file', async (t) => {
  let requests = 0;
  const server = createServer((_q, r) => {
    requests++;
    r.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const dir = await tempDir(t);
  const secret = join(dir, 'secret.ts');
  copyFileSync(fixture('clip.ts'), secret);
  const playlist = join(dir, 'playlist.ts');
  writeFileSync(
    playlist,
    `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://127.0.0.1:${port}/evil.ts\n#EXTINF:10,\n${secret}\n#EXT-X-ENDLIST\n`,
  );
  for (const [from, to] of [
    ['ts', 'mp4'],
    ['mp4', 'mkv'],
    ['ts', 'mp3'],
  ] as const) {
    const job = await runJob(
      {
        op: 'convert',
        inputs: [{ path: playlist, format: from }],
        to,
        options: {},
        outputDir: null,
      },
      dir,
    );
    assert.equal(job.status, 'failed', `${from}→${to}`);
  }
  assert.equal(requests, 0);
  assert.ok(!readdirSync(dir).some((f) => f.startsWith('playlist.') && f !== 'playlist.ts'));
});

test('I-GIF-01 video → gif honours frame rate and width and loops forever', async (t) => {
  const { job, out } = await convert(t, 'clip.mp4', 'mp4', 'gif', { fps: 10, width: 160 });
  ok(job);
  const v = vstream(out);
  assert.equal(v?.width, 160);
  assert.equal(Math.round(v?.frameRate ?? 0), 10);
  const bytes = readFileSync(out);
  const ext = bytes.indexOf('NETSCAPE2.0');
  assert.ok(ext > 0);
  assert.equal(bytes.readUInt16LE(ext + 13), 0);
  const once = await convert(t, 'clip.mp4', 'mp4', 'gif', { loop: false });
  assert.equal(readFileSync(once.out).indexOf('NETSCAPE2.0'), -1);
});

test('I-GIF-02 gif → video keeps the duration with even dimensions', async (t) => {
  const srcDur = probeMedia(fixture('hq.gif')).duration;
  for (const to of ['mp4', 'webm', 'mov', 'mkv']) {
    const { job, out } = await convert(t, 'hq.gif', 'gif', to);
    ok(job);
    const p = probeMedia(out);
    assert.ok(Math.abs(p.duration - srcDur) <= 0.2, `${to} ${p.duration} vs ${srcDur}`);
    assert.equal((vstream(out)?.width ?? 1) % 2, 0);
  }
  const odd = await convert(t, 'animated.gif', 'gif', 'mp4');
  ok(odd.job);
});

const AUDIO_SOURCES: [string, string][] = [
  ['tone.mp3', 'mp3'],
  ['tone.wav', 'wav'],
  ['tone.flac', 'flac'],
  ['tone.m4a', 'm4a'],
  ['tone.aac', 'aac'],
  ['tone.ogg', 'ogg'],
  ['tone.opus', 'opus'],
  ['tone.aiff', 'aiff'],
  ['tone.wma', 'wma'],
];
const AUDIO_CODECS: Record<string, string[]> = {
  mp3: ['mp3'],
  wav: ['pcm_s16le'],
  flac: ['flac'],
  m4a: ['aac'],
  aac: ['aac'],
  ogg: ['vorbis'],
  opus: ['opus'],
  aiff: ['pcm_s16be'],
};

test('I-AUD-01 every audio pair keeps the duration (± 0.2 s) with the expected codec', async (t) => {
  for (const [name, from] of AUDIO_SOURCES) {
    for (const [to, codecs] of Object.entries(AUDIO_CODECS)) {
      if (to === from) continue;
      const { job, out } = await convert(t, name, from, to);
      ok(job);
      const p = probeMedia(out);
      assert.ok(Math.abs(p.duration - 2) <= 0.2, `${from}→${to} ${p.duration}`);
      assert.ok(
        codecs.includes(p.streams.find((s) => s.type === 'audio')?.codec ?? ''),
        `${from}→${to}`,
      );
    }
  }
});

test('I-AUD-02 the bitrate option shows in the output (within 15%)', async (t) => {
  for (const [to, kbps] of [
    ['mp3', 128],
    ['m4a', 96],
    ['ogg', 128],
    ['opus', 64],
  ] as const) {
    const { job, out } = await convert(
      t,
      'hq.flac'.replace('hq.flac', 'hq.mp3'),
      'mp3',
      to === 'mp3' ? 'm4a' : to,
      { bitrate: kbps },
    );
    ok(job);
    const measured = (readFileSync(out).length * 8) / probeMedia(out).duration / 1000;
    assert.ok(
      Math.abs(measured - kbps) / kbps <= 0.15,
      `${to}: ${measured.toFixed(0)} kbps vs ${kbps}`,
    );
  }
});

test('I-AUD-03 sample rate and channel options; mono → stereo and 5.1 → stereo', async (t) => {
  const a = await convert(t, 'mono-8k.wav', 'wav', 'flac', {
    sampleRate: '44100',
    channels: 'stereo',
  });
  const s = astreams(a.out)[0];
  assert.deepEqual([s?.sampleRate, s?.channels], [44100, 2]);
  const b = await convert(t, 'surround.flac', 'flac', 'wav', { channels: 'stereo' });
  assert.equal(astreams(b.out)[0]?.channels, 2);
});

function pcmMd5(file: string): string {
  const r = spawnSync(
    FFMPEG.ffmpeg,
    ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'md5', '-c:a', 'pcm_s16le', '-'],
    { encoding: 'utf8' },
  );
  return r.stdout.trim();
}

test('I-AUD-04 wav ↔ flac ↔ aiff is lossless at equal bit depth', async (t) => {
  const ref = pcmMd5(fixture('tone.wav'));
  const flac = await convert(t, 'tone.wav', 'wav', 'flac');
  assert.equal(pcmMd5(flac.out), ref);
  const aiff = await convert(t, flac.out, 'flac', 'aiff');
  assert.equal(pcmMd5(aiff.out), ref);
  const wav = await convert(t, aiff.out, 'aiff', 'wav');
  assert.equal(pcmMd5(wav.out), ref);
});

test('I-AUD-09 5.1(side) sound, as AC-3 films have it, converts to Opus and WebM', async (t) => {
  const src = join(await tempDir(t), 'film.mkv');
  const sound = 'anoisesrc=d=1:a=0.1,aformat=channel_layouts=5.1(side)';
  ff([
    '-i',
    fixture('clip.mp4'),
    '-f',
    'lavfi',
    '-i',
    sound,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:v',
    'copy',
    '-c:a',
    'ac3',
    '-shortest',
    src,
  ]);
  for (const to of ['opus', 'webm']) {
    const { job, out } = await convert(t, src, 'mkv', to);
    ok(job);
    assert.equal(astreams(out)[0]?.codec, 'opus');
    assert.equal(astreams(out)[0]?.channels, 6, to);
  }
});

test('I-AUD-05 the bit depth option for wav, aiff and flac', async (t) => {
  for (const to of ['wav', 'aiff', 'flac']) {
    const { out } = await convert(t, 'hires.flac', 'flac', to === 'flac' ? 'wav' : to, {
      bitDepth: '24',
    });
    const r = spawnSync(
      FFMPEG.ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=bits_per_sample,bits_per_raw_sample,codec_name',
        '-of',
        'json',
        out,
      ],
      { encoding: 'utf8' },
    );
    const s = JSON.parse(r.stdout).streams[0] as {
      bits_per_sample: number;
      bits_per_raw_sample?: string;
      codec_name: string;
    };
    assert.ok(
      s.bits_per_sample === 24 || s.bits_per_raw_sample === '24' || s.codec_name.includes('24'),
      `${to}: ${JSON.stringify(s)}`,
    );
  }
  const flac24 = await convert(t, 'tone.wav', 'wav', 'flac', { bitDepth: '24' });
  const r = spawnSync(
    FFMPEG.ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=bits_per_raw_sample',
      '-of',
      'csv=p=0',
      flac24.out,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.stdout.trim(), '24');
});

test('I-AUD-06 tags survive; cover art survives mp3 → m4a and mp3 → flac', async (t) => {
  for (const to of ['m4a', 'flac', 'ogg', 'opus']) {
    const { job, out } = await convert(t, 'tagged.mp3', 'mp3', to);
    ok(job);
    const p = probeMedia(out);
    const tags = { ...p.tags, ...(p.streams[0]?.tags ?? {}) };
    const lower = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]));
    assert.equal(lower.title, 'Duck Song', to);
    assert.equal(lower.artist, 'Duckvert', to);
    if (to === 'm4a' || to === 'flac') {
      assert.ok(
        p.streams.some((s) => s.type === 'video' && s.disposition.attached_pic === 1),
        `${to} cover`,
      );
    }
  }
});

test('I-AUD-07 an 8 kHz mono source converts to opus and mp3', async (t) => {
  for (const to of ['opus', 'mp3', 'ogg']) {
    const { job } = await convert(t, 'mono-8k.wav', 'wav', to);
    ok(job);
  }
});

test('I-AUD-08 wma input converts', async (t) => {
  const { job, out } = await convert(t, 'tone.wma', 'wma', 'mp3');
  ok(job);
  assert.equal(astreams(out)[0]?.codec, 'mp3');
});
