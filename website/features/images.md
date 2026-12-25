# Images

It can make pictures, and it can look at them. Making them is off by default.

## Enable image generation

```sh
ravu plugin enable image
ravu setup image
```

The `image` plugin adds a `draw` tool, and a `draw` Skill that tells the agent when to use it. The tool takes one thing: what the picture shows. The picture comes back as an attachment, and it can send it as a whole message.

```toml
[plugins.image]
provider = "openai"
model = "gpt-image-1"
```

| Key | Meaning |
| --- | --- |
| `provider` | `openai` by default, the one provider RAVU lists with image generation. |
| `model` | `gpt-image-1` by default. |
| `apiKey` | The key. Without it, the provider's key is read from the environment. |
| `baseURL` | Another server that speaks the same API. |

`ravu setup image` offers OpenAI and "another OpenAI-compatible server", which asks for an address and a model.

Images cost money at your provider, and the price depends on its model. The plugin is off by default.

## Looking at pictures

It looks at a picture with the shell's `view_image` tool, which needs no plugin of its own. It returns a file from the workspace, the attachments or the temporary directory. An image reaches it as an image, and it can see what is in it.

A picture that arrives in a chat is stored as an attachment and reaches it the same way. [Shell and guard](/features/shell) describes the shell tools.

## Turn it off

```sh
ravu plugin disable image
```

With the plugin off it cannot draw. It still looks at pictures.
