# Voice

Two plugins handle sound, and both are on by default. `stt` turns what it hears into text. `tts` turns what it says into a voice message. `ravu setup stt` and `ravu setup tts` connect a provider for each.

## What it hears

When a chat platform delivers a voice message, RAVU transcribes it before it reads it. What reaches it is one line: how long the recording is, and its words. This example shows the line:

```
[voice 0:12] Are you free on Friday?
```

If no transcription provider is set, or the provider fails, it sees `[non-text message]` instead.

```toml
[plugins.stt]
provider = "openai"
model = "whisper-1"
```

| Key | Meaning |
| --- | --- |
| `provider` | `openai` by default. `deepseek` also works. |
| `model` | `whisper-1` by default. |
| `apiKey` | The key. Without it, the key of the provider is read from the environment. |
| `baseURL` | Another server that speaks the same API, such as a local Whisper. |
| `language` | A language code, to help the model. |

For a server of your own, `ravu setup stt` offers "another OpenAI-compatible server" and asks for its address and model.

## What it says

The `tts` plugin gives it a `speak` tool, and a `speak` Skill that tells the agent when to use it. The tool takes text and returns an audio attachment, which it can send as a whole message. The chat platform then shows it as a voice message.

A provider has a limit on how much text it speaks at once. OpenAI refuses text over 4096 characters, and the refusal reaches it instead of a cut message.

```toml
[plugins.tts]
provider = "openai"
voice = "alloy"
```

| Key | Meaning |
| --- | --- |
| `provider` | `edge` by default. `openai` and `deepseek` also work. |
| `voice` | The voice's name, from the provider's list. |
| `model` | The provider's speech model. OpenAI uses `gpt-4o-mini-tts` by default. |
| `apiKey` | The key, when the provider needs one. |
| `baseURL` | Another server that speaks the same API. |

`edge` needs no key. It uses Microsoft Edge's online voices, so the text it speaks goes to Microsoft.

Platforms want a voice message in one format, and not every provider returns it. RAVU converts the audio with `ffmpeg`. Install `ffmpeg` unless the provider already returns Ogg Opus. `ravu doctor` and `ravu setup tts` warn you when `ffmpeg` is missing.

## Turn one off

```sh
ravu plugin disable tts
ravu plugin disable stt
```

With `tts` off it has no `speak` tool, so it writes text. With `stt` off it reads `[non-text message]` where a voice message arrived, and the platform still has the recording.
