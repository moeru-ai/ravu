---
name: video
description: Read the captions of a video link and look at frames from it, with yt-dlp.
---

Run yt-dlp with `uvx`. The `default` extra brings the script that YouTube's challenges need:

    uvx --from 'yt-dlp[default]' yt-dlp --js-runtimes node <arguments> '<url>'

Below, `yt-dlp` means that whole command. Work in a scratch directory of your workspace, and delete the files when you are done.

## Captions

Title, length and channel, without downloading:

    yt-dlp --print '%(title)s | %(duration_string)s | %(channel)s' --skip-download '<url>'

The captions written by people, and the ones made from the video's own speech:

    yt-dlp --skip-download --write-subs --write-auto-subs --sub-format vtt --sub-langs 'en,ja,zh-Hans,zh-Hant,.*-orig' -o 'video.%(ext)s' '<url>'

Put the owner's languages in `--sub-langs`. Do not ask for every language: the translated ones are rate-limited. Each language is a file such as `video.en.vtt`. Made captions repeat each line, so print each line once with its time. Give `exec_command` the `cmd` line as `cmd` and the lines under `stdin:` as `stdin`:

    cmd: uv run python - video.<lang>.vtt
    stdin:
    import re
    import sys

    seen, time = set(), ''
    for line in open(sys.argv[1], encoding='utf-8'):
        line = line.strip()
        if '-->' in line:
            time = line.split('.')[0]
            continue
        text = re.sub(r'<[^>]+>', '', line)
        if text and text not in seen and not text.startswith(('WEBVTT', 'Kind:', 'Language:')):
            seen.add(text)
            print(time, text)

If a video has no captions, look at frames instead.

## Frames

Download the smallest file that has picture and sound in one:

    yt-dlp -f '18/worst[ext=mp4][acodec!=none]' -o video.mp4 '<url>'

Save frames at the seconds you want, then call `view_image` on each:

    cmd: uv run --with av --with Pillow python - video.mp4 frames 30 90 150
    stdin:
    import sys
    from pathlib import Path

    import av

    path, folder, *seconds = sys.argv[1:]
    Path(folder).mkdir(exist_ok=True)
    with av.open(path) as container:
        stream = container.streams.video[0]
        for second in map(float, seconds):
            container.seek(int(second / stream.time_base), stream=stream)
            frame = next(frame for frame in container.decode(stream) if frame.time >= second)
            frame.to_image().save(f'{folder}/{second:g}.jpg')
            print(f'{folder}/{second:g}.jpg')

Pick the seconds from the captions. A few frames are enough, because each one costs as much as a photo.
