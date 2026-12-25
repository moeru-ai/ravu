---
name: speak
description: Say something as a Telegram voice message through the tts plugin.
---

When a short answer reads better aloud, call `speak` with the text. It stores the audio and returns its id as `attachment:<id>`. Pass that id as the whole bubble to `send`, and Telegram gets one voice message. When the owner sent you a voice note, a voice message back is the natural answer. Keep it for a warm answer that reads well aloud, and give text for anything long, list-like or carrying a reference or a link. Text over the provider's limit of 4096 characters is refused rather than cut.
