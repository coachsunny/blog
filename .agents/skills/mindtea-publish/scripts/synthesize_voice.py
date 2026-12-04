import sys
import asyncio
import os
import edge_tts

# Ensure stdout and stderr support UTF-8 on Windows
if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass

async def _stream_once(text, voice, rate, pitch, out_media, out_sub):
    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    submaker = edge_tts.SubMaker()

    with open(out_media, "wb") as audio_file:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio_file.write(chunk["data"])
            elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                submaker.feed(chunk)

    with open(out_sub, "w", encoding="utf-8") as sub_file:
        sub_file.write(submaker.get_srt())

async def synthesize(text_path, out_media, out_sub):
    with open(text_path, 'r', encoding='utf-8') as f:
        text = f.read().strip()

    # 依《心茶記》規範：嚴格限定男性沉穩教練音，語速 -15%、音調 -5Hz
    configs_to_try = [
        ('zh-TW-YunJheNeural', '-15%', '-5Hz'),
        ('zh-TW-YunJheNeural', '-15%', '+0Hz'),
        ('zh-CN-YunyangNeural', '-15%', '-5Hz'),
        ('zh-CN-YunyangNeural', '-15%', '+0Hz'),
    ]

    for voice, rate, pitch in configs_to_try:
        for attempt in range(2):
            try:
                print(f"[TTS] Synthesizing with {voice} (rate={rate}, pitch={pitch}, Attempt {attempt + 1}/2)...")
                await asyncio.wait_for(_stream_once(text, voice, rate, pitch, out_media, out_sub), timeout=25.0)

                if os.path.exists(out_media) and os.path.getsize(out_media) > 1000:
                    print(f"[TTS] Success with {voice} (rate={rate}, pitch={pitch})! Size: {os.path.getsize(out_media)} bytes")
                    return True
            except asyncio.TimeoutError:
                print(f"[TTS] Timeout (25s) with {voice} ({rate}, {pitch}), moving on...")
                if os.path.exists(out_media):
                    try:
                        os.remove(out_media)
                    except Exception:
                        pass
            except Exception as e:
                print(f"[TTS] Warning with {voice} ({rate}, {pitch}): {e}, retrying...")
                await asyncio.sleep(1)

    raise RuntimeError("TTS failed on all attempted male coach voices")

if __name__ == '__main__':
    if len(sys.argv) < 4:
        print("Usage: python synthesize_voice.py <text_path> <out_media> <out_sub>")
        sys.exit(1)

    text_file = sys.argv[1]
    out_media = sys.argv[2]
    out_sub = sys.argv[3]

    asyncio.run(synthesize(text_file, out_media, out_sub))
