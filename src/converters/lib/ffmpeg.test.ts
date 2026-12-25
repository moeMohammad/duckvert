import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FFMPEG_PREFIX, ffmpegInputFor, nullDevice } from './ffmpeg-args.ts';
import {
  buildAudioArgs,
  buildGifArgs,
  buildVideoArgs,
  CONTAINERS,
  CRF,
  canCopyVideo,
  type VideoCodec,
  type VideoOptions,
} from './ffmpeg-plan.ts';
import { type MediaInfo, parseProbe, parseRate } from './probe.ts';
import { progressParser } from './progress.ts';
import { mapEngineError } from './spawn.ts';

function info(
  extra: Partial<MediaInfo> = {},
  video: Partial<NonNullable<MediaInfo['video']>> = {},
): MediaInfo {
  return {
    formatName: 'matroska,webm',
    duration: 10,
    bitRate: 1_000_000,
    video: {
      index: 0,
      codec: 'h264',
      width: 1920,
      height: 1080,
      displayWidth: 1920,
      displayHeight: 1080,
      rotation: 0,
      fps: 30,
      pixFmt: 'yuv420p',
      colorTransfer: '',
      attachedPic: false,
      ...video,
    },
    audio: [{ index: 1, codec: 'aac', channels: 2, sampleRate: 48000, bitRate: 160000 }],
    subtitles: [],
    attachedPic: null,
    hasChapters: false,
    ...extra,
  };
}

function opts(to: string, extra: Partial<VideoOptions> = {}): VideoOptions {
  const c = CONTAINERS[to];
  return {
    codec: c?.defaultCodec ?? 'h264',
    quality: 'balanced',
    crf: 23,
    resolution: 'keep',
    fps: 'keep',
    speed: 'balanced',
    audioKbps: c?.audioKbps ?? 160,
    removeAudio: false,
    copy: true,
    ...extra,
  };
}

const OUT = '/out/x.mp4';
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test('U-FFM-01 every argument list starts with the fixed safe prefix', () => {
  for (const f of ['mp4', 'mkv', 'mp3', 'ts', 'png', 'unknown']) {
    const a = ffmpegInputFor('/in/a', f);
    assert.deepEqual(a.slice(0, FFMPEG_PREFIX.length), [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-protocol_whitelist',
      'file,pipe',
      '-progress',
      'pipe:1',
      '-nostats',
    ]);
  }
  assert.deepEqual(ffmpegInputFor('/in/a.ts', 'ts').slice(-4), ['-f', 'mpegts', '-i', '/in/a.ts']);
  assert.deepEqual(ffmpegInputFor('/in/a.bmp', 'bmp').slice(-6), [
    '-f',
    'image2',
    '-pattern_type',
    'none',
    '-i',
    '/in/a.bmp',
  ]);
});

test('U-FFM-02 input and output paths are single absolute elements for every awkward name', () => {
  const names = [
    'with spaces.mp4',
    `quote's "name".mp4`,
    'ünïcødé 文件 🦆.mp4',
    '-leading-dash.mp4',
    'semi;colon&amp.mp4',
    'new\nline.mp4',
    '%d pattern.mp4',
  ];
  for (const n of names) {
    const input = `/home/u/${n}`;
    const output = `/home/u/out/${n}`;
    const args = [
      ...ffmpegInputFor(input, 'mp4'),
      ...buildVideoArgs(info(), 'mkv', opts('mkv'), output).args,
    ];
    assert.equal(args.filter((a) => a === input).length, 1);
    assert.equal(args.at(-1), output);
    assert.equal(args[args.indexOf(input) - 1], '-i');
  }
});

test('U-FFM-03 full argument lists for each container default', () => {
  const src = info({}, { codec: 'mpeg2video' });
  const expected: Record<string, string[]> = {
    mp4: [
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '0',
      '-map_chapters',
      '0',
      '-c:v',
      'libx264',
      '-crf',
      '23',
      '-preset',
      'medium',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      OUT,
    ],
    mkv: [
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-map_metadata',
      '0',
      '-map_chapters',
      '0',
      '-c:v',
      'copy',
      '-c:a',
      'copy',
      '-f',
      'matroska',
      OUT,
    ],
    webm: [
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '0',
      '-map_chapters',
      '0',
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '32',
      '-b:v',
      '0',
      '-deadline',
      'good',
      '-cpu-used',
      '3',
      '-row-mt',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-af',
      'aformat=channel_layouts=7.1|6.1|5.1|5.0|quad|3.0|stereo|mono',
      '-f',
      'webm',
      OUT,
    ],
    mov: [
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '0',
      '-map_chapters',
      '0',
      '-c:v',
      'libx264',
      '-crf',
      '23',
      '-preset',
      'medium',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      '-f',
      'mov',
      OUT,
    ],
    avi: [
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '0',
      '-map_chapters',
      '0',
      '-c:v',
      'mpeg4',
      '-q:v',
      '5',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-f',
      'avi',
      OUT,
    ],
  };
  for (const [to, list] of Object.entries(expected)) {
    assert.deepEqual(buildVideoArgs(src, to, opts(to), OUT).args, list, to);
  }
});

test('U-FFM-04 CRF follows the table for each codec and preset', () => {
  const src = info({}, { codec: 'mpeg2video' });
  for (const [codec, presets] of Object.entries(CRF) as [VideoCodec, Record<string, number>][]) {
    const to = codec === 'vp9' ? 'webm' : codec === 'mpeg4' ? 'avi' : 'mkv';
    for (const [q, value] of Object.entries(presets)) {
      const a = buildVideoArgs(
        src,
        to,
        opts(to, { codec, quality: q as VideoOptions['quality'], copy: false }),
        OUT,
      ).args;
      assert.equal(after(a, codec === 'mpeg4' ? '-q:v' : '-crf'), String(value), `${codec} ${q}`);
    }
  }
  assert.deepEqual(CRF.h264, { high: 19, balanced: 23, small: 28 });
  assert.deepEqual(CRF.hevc, { high: 22, balanced: 26, small: 31 });
  assert.deepEqual(CRF.vp9, { high: 26, balanced: 32, small: 38 });
  assert.deepEqual(CRF.av1, { high: 26, balanced: 32, small: 40 });
});

test('U-FFM-05 resolution scales only when the source is taller', () => {
  const big = buildVideoArgs(info(), 'mp4', opts('mp4', { resolution: '720' }), OUT).args;
  assert.equal(after(big, '-vf'), 'scale=-2:720');
  const small = buildVideoArgs(
    info({}, { height: 480, displayHeight: 480, width: 640, displayWidth: 640 }),
    'mp4',
    opts('mp4', { resolution: '720' }),
    OUT,
  ).args;
  assert.ok(!small.includes('-vf'));
});

test('U-FFM-06 frame rate adds -r; Keep adds nothing', () => {
  assert.equal(
    after(buildVideoArgs(info(), 'mp4', opts('mp4', { fps: '24' }), OUT).args, '-r'),
    '24',
  );
  assert.ok(!buildVideoArgs(info(), 'mp4', opts('mp4', { copy: false }), OUT).args.includes('-r'));
});

test('U-FFM-07 mp4 and mov get faststart; H.264 gets yuv420p', () => {
  for (const to of ['mp4', 'mov'])
    assert.equal(
      after(buildVideoArgs(info(), to, opts(to, { copy: false }), OUT).args, '-movflags'),
      '+faststart',
    );
  assert.ok(
    !buildVideoArgs(info(), 'mkv', opts('mkv', { copy: false }), OUT).args.includes('-movflags'),
  );
  assert.equal(
    after(buildVideoArgs(info(), 'mkv', opts('mkv', { copy: false }), OUT).args, '-pix_fmt'),
    'yuv420p',
  );
});

test('U-FFM-08 remove audio adds -an and no audio codec', () => {
  const a = buildVideoArgs(info(), 'mp4', opts('mp4', { removeAudio: true }), OUT).args;
  assert.ok(a.includes('-an'));
  assert.ok(!a.includes('-c:a'));
  assert.ok(!a.includes('0:a:0?'));
});

test('U-FFM-09 stream copy per container; video and audio decided independently', () => {
  const cases: [string, string, string, boolean, boolean][] = [
    ['mp4', 'h264', 'aac', true, true],
    ['mp4', 'vp9', 'opus', false, false],
    ['mp4', 'hevc', 'opus', true, false],
    ['mov', 'h264', 'alac', true, true],
    ['webm', 'vp9', 'opus', true, true],
    ['webm', 'h264', 'vorbis', false, true],
    ['mkv', 'wmv2', 'wmav2', true, true],
    ['avi', 'mpeg4', 'mp3', false, false],
  ];
  for (const [to, v, a, cv, ca] of cases) {
    const src = info(
      { audio: [{ index: 1, codec: a, channels: 2, sampleRate: 48000, bitRate: null }] },
      { codec: v },
    );
    const p = buildVideoArgs(src, to, opts(to, to === 'webm' && v === 'vp9' ? {} : {}), OUT);
    assert.equal(p.copiesVideo, cv, `${to} video ${v}`);
    assert.equal(p.copiesAudio, ca, `${to} audio ${a}`);
  }
});

test('U-FFM-10 resolution, frame rate, custom quality or a size target disable video copy', () => {
  const src = info();
  assert.ok(canCopyVideo(src, 'mp4', opts('mp4'), false));
  assert.ok(!canCopyVideo(src, 'mp4', opts('mp4', { resolution: '720' }), false));
  assert.ok(!canCopyVideo(src, 'mp4', opts('mp4', { fps: '30' }), false));
  assert.ok(!canCopyVideo(src, 'mp4', opts('mp4', { quality: 'custom' }), false));
  assert.ok(!canCopyVideo(src, 'mp4', opts('mp4'), true));
  assert.ok(!canCopyVideo(src, 'mp4', opts('mp4', { copy: false }), false));
});

test('U-FFM-11 subtitles: mov_text for mp4/mov, copy for mkv, WebVTT for webm, dropped for avi', () => {
  const subs = info({
    subtitles: [
      { index: 2, codec: 'subrip', text: true },
      { index: 3, codec: 'hdmv_pgs_subtitle', text: false },
    ],
  });
  const mp4 = buildVideoArgs(subs, 'mp4', opts('mp4'), OUT);
  assert.equal(after(mp4.args, '-c:s'), 'mov_text');
  assert.ok(mp4.args.includes('0:2') && !mp4.args.includes('0:3'));
  assert.ok(mp4.warnings.some((w) => w.code === 'subtitles-dropped'));
  const mkv = buildVideoArgs(subs, 'mkv', opts('mkv'), OUT).args;
  assert.equal(after(mkv, '-c:s:0'), 'copy');
  assert.equal(after(mkv, '-c:s:1'), 'copy');
  const fromMp4 = info({ subtitles: [{ index: 2, codec: 'mov_text', text: true }] });
  assert.equal(after(buildVideoArgs(fromMp4, 'mkv', opts('mkv'), OUT).args, '-c:s:0'), 'srt');
  assert.equal(after(buildVideoArgs(subs, 'webm', opts('webm'), OUT).args, '-c:s'), 'webvtt');
  const avi = buildVideoArgs(subs, 'avi', opts('avi'), OUT);
  assert.ok(!avi.args.includes('-c:s'));
  assert.ok(avi.warnings.some((w) => w.code === 'subtitles-dropped'));
});

test('U-FFM-12 the first video; all audio for mkv, the first otherwise', () => {
  const mkv = buildVideoArgs(info(), 'mkv', opts('mkv'), OUT).args;
  assert.equal(after(mkv, '-map'), '0:v:0');
  assert.ok(mkv.includes('0:a?'));
  assert.ok(buildVideoArgs(info(), 'mp4', opts('mp4'), OUT).args.includes('0:a:0?'));
});

test('U-FFM-13 metadata and chapters are mapped', () => {
  const a = buildVideoArgs(info(), 'mp4', opts('mp4'), OUT).args;
  assert.equal(after(a, '-map_metadata'), '0');
  assert.equal(after(a, '-map_chapters'), '0');
});

test('U-FFM-14 two-pass: pass 1 writes to the null device with a pass log in staging', () => {
  const log = '/stage/.duckvert-partial-1/.pass';
  const one = buildVideoArgs(info(), 'mp4', opts('mp4', { copy: false }), nullDevice('linux'), {
    videoKbps: 800,
    pass: { index: 1, logFile: log },
  }).args;
  assert.deepEqual(one.slice(-3), ['-f', 'null', '/dev/null']);
  assert.equal(after(one, '-passlogfile'), log);
  assert.equal(after(one, '-pass'), '1');
  assert.ok(one.includes('-an'));
  assert.equal(nullDevice('win32'), 'NUL');
  const two = buildVideoArgs(info(), 'mp4', opts('mp4', { copy: false }), OUT, {
    videoKbps: 800,
    pass: { index: 2, logFile: log },
  }).args;
  assert.equal(after(two, '-pass'), '2');
  assert.equal(after(two, '-b:v'), '800k');
  assert.equal(after(two, '-maxrate'), '1200k');
  assert.equal(after(two, '-bufsize'), '1600k');
  const hevc = buildVideoArgs(info(), 'mkv', opts('mkv', { codec: 'hevc', copy: false }), OUT, {
    videoKbps: 800,
    pass: { index: 1, logFile: log },
  }).args;
  assert.equal(after(hevc, '-x265-params'), `pass=1:stats=${log}`);
  // x265 options are split at colons, and quotes and backslashes are special.
  const odd = buildVideoArgs(info(), 'mkv', opts('mkv', { codec: 'hevc', copy: false }), OUT, {
    videoKbps: 800,
    pass: { index: 1, logFile: "C:\\Bob's\\.pass" },
  }).args;
  assert.equal(after(odd, '-x265-params'), "pass=1:stats=C\\:\\\\Bob\\'s\\\\.pass");
});

test('U-FFM-15 progress: out_time_us maps to fractions; N/A and missing duration are indeterminate; overruns clamp', () => {
  const seen: (number | null)[] = [];
  const p = progressParser(10, (f) => seen.push(f));
  p.push('frame=1\nout_time_us=5000000\nout_time_us=N/A\nout_time_us=20000000\nprogress=end\n');
  assert.deepEqual(seen, [0.5, null, 1, 1]);
  const none: (number | null)[] = [];
  progressParser(null, (f) => none.push(f)).push('out_time_us=1000\n');
  progressParser(0, (f) => none.push(f)).push('out_time_us=1000\n');
  assert.deepEqual(none, [null, null]);
});

test('U-FFM-16 a line split across chunks is parsed once', () => {
  const seen: (number | null)[] = [];
  const p = progressParser(4, (f) => seen.push(f));
  p.push('out_ti');
  p.push('me_us=10000');
  p.push('00\r\n');
  assert.deepEqual(seen, [0.25]);
});

test('U-FFM-17 two-pass progress: pass 1 covers 0–0.5, pass 2 covers 0.5–1, with notes', () => {
  const seen: [number | null, string | undefined][] = [];
  progressParser(10, (f, n) => seen.push([f, n]), { index: 1, of: 2 }).push(
    'out_time_us=10000000\n',
  );
  progressParser(10, (f, n) => seen.push([f, n]), { index: 2, of: 2 }).push(
    'out_time_us=5000000\n',
  );
  assert.deepEqual(seen, [
    [0.5, 'pass 1 of 2'],
    [0.75, 'pass 2 of 2'],
  ]);
});

test('U-FFM-18 probe parsing: duration, codecs, sizes, rotation, rates, missing fields', () => {
  assert.equal(parseRate('30000/1001')?.toFixed(3), '29.970');
  assert.equal(parseRate('0/0'), null);
  assert.equal(parseRate(undefined), null);
  const v = parseProbe({
    format: { format_name: 'mov,mp4', duration: '2.5', bit_rate: '100' },
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'h264',
        width: 1920,
        height: 1080,
        avg_frame_rate: '30000/1001',
        side_data_list: [{ rotation: -90 }],
      },
      { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
      { index: 2, codec_type: 'subtitle', codec_name: 'mov_text' },
      { index: 3, codec_type: 'video', codec_name: 'png', disposition: { attached_pic: 1 } },
    ],
    chapters: [{}],
  });
  assert.equal(v.duration, 2.5);
  assert.equal(v.video?.rotation, 270);
  assert.deepEqual([v.video?.displayWidth, v.video?.displayHeight], [1080, 1920]);
  assert.equal(v.audio[0]?.sampleRate, 48000);
  assert.equal(v.subtitles[0]?.text, true);
  assert.equal(v.attachedPic?.index, 3);
  assert.equal(v.hasChapters, true);
  const audioOnly = parseProbe({
    format: {},
    streams: [{ index: 0, codec_type: 'audio', codec_name: 'mp3' }],
  });
  assert.equal(audioOnly.video, null);
  assert.equal(audioOnly.duration, null);
  const videoOnly = parseProbe({
    format: { duration: '1' },
    streams: [{ index: 0, codec_type: 'video', codec_name: 'vp9', r_frame_rate: '25/1' }],
  });
  assert.equal(videoOnly.audio.length, 0);
  assert.equal(videoOnly.video?.fps, 25);
});

test('U-FFM-19 stderr maps to error codes', () => {
  assert.equal(
    mapEngineError(['av_interleaved_write_frame(): No space left on device'], 'engine-failed'),
    'disk-full',
  );
  assert.equal(
    mapEngineError(['/out/x.mp4: Permission denied'], 'engine-failed'),
    'permission-denied',
  );
  assert.equal(
    mapEngineError(['/in/a.mp4: Invalid data found when processing input'], 'engine-failed'),
    'input-corrupt',
  );
  assert.equal(mapEngineError(["Unknown encoder 'libfoo'"], 'input-corrupt'), 'engine-failed');
});

test('U-FFM-20 GIF: palette filter graph, frame rate, width and loop', () => {
  const a = buildGifArgs(info(), { fps: 12, width: 480, loop: true }, '/o.gif').args;
  const vf = after(a, '-vf') ?? '';
  assert.match(vf, /^fps=12,scale=480:-1:flags=lanczos,split\[a\]\[b\];\[a\]palettegen/);
  assert.match(vf, /paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle$/);
  assert.doesNotMatch(vf, /max_colors/);
  const fewer = buildGifArgs(info(), { fps: 12, width: 480, loop: true, colours: 64 }, '/o.gif');
  assert.match(after(fewer.args, '-vf') ?? '', /palettegen=stats_mode=diff:max_colors=64\[p\]/);
  assert.equal(after(a, '-loop'), '0');
  assert.equal(
    after(buildGifArgs(info(), { fps: 12, width: 480, loop: false }, '/o.gif').args, '-loop'),
    '-1',
  );
  const small = buildGifArgs(
    info({}, { displayWidth: 200, fps: 8 }),
    { fps: 12, width: 480, loop: true },
    '/o.gif',
  ).args;
  assert.match(after(small, '-vf') ?? '', /^fps=8,scale=200:/);
});

test('U-FFM-21 audio targets: encoder, default bitrate, rate, channels, bit depth', () => {
  const src = info({
    audio: [{ index: 0, codec: 'pcm_s16le', channels: 2, sampleRate: 44100, bitRate: null }],
  });
  const base = {
    kbps: 192,
    sampleRate: 'keep' as const,
    channels: 'keep' as const,
    bitDepth: 16 as const,
  };
  assert.deepEqual(after(buildAudioArgs(src, 'mp3', base, '/o.mp3').args, '-c:a'), 'libmp3lame');
  assert.equal(after(buildAudioArgs(src, 'mp3', base, '/o.mp3').args, '-b:a'), '192k');
  assert.equal(
    after(buildAudioArgs(src, 'm4a', { ...base, kbps: 160 }, '/o.m4a').args, '-c:a'),
    'aac',
  );
  assert.equal(
    after(buildAudioArgs(src, 'opus', { ...base, kbps: 128 }, '/o.opus').args, '-c:a'),
    'libopus',
  );
  assert.equal(
    after(buildAudioArgs(src, 'ogg', { ...base, kbps: 160 }, '/o.ogg').args, '-c:a'),
    'libvorbis',
  );
  assert.equal(
    after(buildAudioArgs(src, 'wav', { ...base, bitDepth: 24 }, '/o.wav').args, '-c:a'),
    'pcm_s24le',
  );
  assert.equal(after(buildAudioArgs(src, 'aiff', base, '/o.aiff').args, '-c:a'), 'pcm_s16be');
  const flac = buildAudioArgs(src, 'flac', { ...base, bitDepth: 24 }, '/o.flac').args;
  assert.equal(after(flac, '-sample_fmt'), 's32');
  assert.equal(after(flac, '-bits_per_raw_sample'), '24');
  const resampled = buildAudioArgs(
    src,
    'mp3',
    { ...base, sampleRate: '22050', channels: 'mono' },
    '/o.mp3',
  ).args;
  assert.equal(after(resampled, '-ar'), '22050');
  assert.equal(after(resampled, '-ac'), '1');
  const low = info({
    audio: [{ index: 0, codec: 'pcm_s16le', channels: 1, sampleRate: 8000, bitRate: null }],
  });
  assert.equal(
    after(buildAudioArgs(low, 'ogg', { ...base, kbps: 256 }, '/o.ogg').args, '-ar'),
    '44100',
  );
  assert.equal(
    after(buildAudioArgs(low, 'ogg', { ...base, kbps: 256 }, '/o.ogg').args, '-b:a'),
    '192k',
  );
});
